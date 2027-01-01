import test from 'node:test';
import assert from 'node:assert/strict';
import { splitMarkdownMetadata } from '../src/lib/frontmatter.ts';
import { applyAnchor, linkSplitScroll, previewPosition, readAnchor } from '../src/lib/split-scroll.ts';
import { observeSections, registerSection, revealFragment, revealSection } from '../src/lib/preview-window.ts';
import { locateSource, readHeadings, ReadingHistory, sourceBlock } from '../src/lib/reading.ts';

const outline = text => readHeadings(text, splitMarkdownMetadata(text).body);
const a = '/notes/a.md';
const b = '/notes/b.md';

test('outline uses original lines including BOM, YAML and CRLF; excludes code and strips inline markup', () => {
  const text = ['\uFEFF---', 'title: Note', '# comment', '---', '# **标题** `x` [link](u)', '',
    '```md', '# not a heading', '```', '> 次节', '> ----', '', '    # indented', '',
    '~~~', '## fenced', '~~~', '### ![图片](img.png)'].join('\r\n');
  assert.deepEqual(outline(text), [
    { line: 5, depth: 1, text: '标题 x link' },
    { line: 10, depth: 2, text: '次节' },
    { line: 18, depth: 3, text: '图片' },
  ]);
  assert.deepEqual(outline('---\n---\n# x'), [{ line: 3, depth: 1, text: 'x' }]);
  assert.deepEqual(outline('---\n# visible\n---\n# y').map(h => h.line), [2, 4]);
});

function splitFixture() {
  const pane = height => Object.assign(new EventTarget(), { scrollTop: 0, scrollHeight: height, clientHeight: 300 });
  const preview = pane(4000), source = pane(2000);
  preview.getBoundingClientRect = () => ({ top: 90 });
  const block = (line, y, height, end = line) => ({
    dataset: { sourceLine: String(line), sourceEnd: String(end) },
    getBoundingClientRect: () => ({ top: 90 + y - preview.scrollTop, bottom: 90 + y + height - preview.scrollTop }),
  });
  const blocks = [block(1, 20, 30), block(3, 80, 400), block(5, 500, 300, 14), block(16, 820, 20)];
  preview.querySelector = () => null;
  preview.querySelectorAll = () => blocks;
  const mapping = { lines: 100, scrollDOM: source, lineAtTop: () => 1 + source.scrollTop / 20, topForLine: line => (line - 1) * 20 };
  return { preview, source, block, mapping };
}

test('split scroll maps both ways through wrapped paragraphs, blank lines and fenced blocks', () => {
  const { preview } = splitFixture();
  for (const [line, top] of [[3, 80], [3.5, 280], [4, 480], [4.5, 490], [5, 500], [10, 650], [16, 820]]) {
    assert.equal(previewPosition(preview, 100, line), top);
    preview.scrollTop = top;
    assert.equal(previewPosition(preview, 100), line);
  }
});

test('switching views preserves the top source line through reflow and both scroll limits', () => {
  const { preview, source, mapping } = splitFixture();
  preview.scrollTop = 280;
  const fromPreview = readAnchor(preview, null, 100);
  applyAnchor(fromPreview, null, mapping);
  assert.equal(source.scrollTop, 50);
  source.scrollTop = 180;
  const fromSource = readAnchor(null, mapping, 100);
  mapping.topForLine = line => (line - 1) * 30;
  applyAnchor(fromSource, preview, mapping);
  assert.equal(preview.scrollTop, 650);
  assert.equal(source.scrollTop, 270);
  for (const top of [3700, 0]) {
    preview.scrollTop = top;
    applyAnchor(readAnchor(preview, null, 100), null, mapping);
    assert.equal(source.scrollTop, top === 0 ? 0 : 1700);
  }
});

test('switching immediately after scrolling split uses the last moved pane, not its delayed follower', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { preview, source, mapping } = splitFixture();
  const link = linkSplitScroll(preview, source, { mapping });
  source.dispatchEvent(new Event('wheel'));
  source.scrollTop = 180;
  source.dispatchEvent(new Event('scroll'));
  assert.equal(link.anchor(100).line, 10);
  assert.equal(preview.scrollTop, 0);
  preview.dispatchEvent(new Event('wheel'));
  preview.scrollTop = 280;
  preview.dispatchEvent(new Event('scroll'));
  assert.equal(link.anchor(100).line, 3.5);
  link.destroy();
  t.mock.timers.tick(800);
  assert.equal(source.scrollTop, 180);
});

test('split scroll estimates pending sections and only probes blocks in the target section', () => {
  const { preview, block } = splitFixture();
  const sections = Array.from({ length: 724 }, (_, i) => block(1 + i * 240, i * 6000, 6000));
  preview.querySelector = () => ({ children: sections });
  preview.querySelectorAll = assert.fail;
  const target = sections[690], start = Number(target.dataset.sourceLine), y = 690 * 6000;
  target.querySelectorAll = () => [];
  assert.equal(previewPosition(preview, 724 * 240, start + 120), y + 3000);
  preview.scrollTop = y + 3000;
  assert.equal(previewPosition(preview, 724 * 240), start + 120);
  target.querySelectorAll = () => [block(start + 120, y + 2500, 40)];
  assert.equal(previewPosition(preview, 724 * 240, start + 120), y + 2500);
});

test('split scroll throttles the latest gesture, avoids feedback and cancels pending work on navigation or teardown', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { preview, source, mapping } = splitFixture();
  const link = linkSplitScroll(preview, source, { mapping });
  function scroll(pane, top) { pane.scrollTop = top; pane.dispatchEvent(new Event('scroll')); }
  scroll(source, 90); // history restore, not a user gesture
  t.mock.timers.tick(500);
  assert.equal(preview.scrollTop, 0);
  preview.dispatchEvent(new Event('wheel'));
  scroll(preview, 80);
  t.mock.timers.tick(90);
  scroll(preview, 500);
  assert.equal(source.scrollTop, 90);
  t.mock.timers.tick(10);
  assert.equal(source.scrollTop, 80);
  scroll(source, 81); // programmatic event and rounding must not bounce back
  t.mock.timers.tick(110);
  assert.equal(preview.scrollTop, 500);
  source.dispatchEvent(new Event('pointerdown'));
  scroll(source, 180);
  t.mock.timers.tick(100);
  assert.equal(preview.scrollTop, 650);
  scroll(source, 1700);
  t.mock.timers.tick(100);
  assert.equal(preview.scrollTop, 3700);
  scroll(source, 0);
  t.mock.timers.tick(100);
  assert.equal(preview.scrollTop, 0);
  scroll(source, 80);
  link.cancel();
  t.mock.timers.tick(500);
  assert.equal(preview.scrollTop, 0);
  preview.dispatchEvent(new Event('wheel'));
  scroll(preview, 820);
  link.destroy();
  t.mock.timers.tick(500);
  assert.equal(source.scrollTop, 80);
});

test('section window skips stale work and protects selections and focus until release', t => {
  const listeners = new Map();
  const frames = new Map();
  let notify, selected, serial = 0;
  const globals = {
    document: { addEventListener: (key, fn) => listeners.set(key, fn), removeEventListener: key => listeners.delete(key) },
    window: { getSelection: () => ({ isCollapsed: !selected, containsNode: node => node === selected }) },
    requestAnimationFrame(fn) { frames.set(++serial, fn); return serial; },
    cancelAnimationFrame(id) { frames.delete(id); },
    IntersectionObserver: class {
      constructor(fn) { notify = fn; }
      observe() {}
      disconnect() {}
    },
  };
  for (const [name, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]);
  }
  const parts = Array.from({ length: 5 }, (_, index) => {
    const part = { rich: !index, contains: node => node === part, hasAttribute: () => !part.rich };
    t.after(registerSection(part, { show() { part.rich = true; }, hide() { part.rich = false; } }));
    return part;
  });
  const close = observeSections({ children: parts, closest: () => null });
  const move = (...near) => notify(parts.map((target, i) => ({ target, isIntersecting: near.includes(i) })));
  const tick = () => { const [[id, fn]] = frames; frames.delete(id); fn(); };
  selected = parts[0];
  move(1, 2);
  move(3, 4);
  tick();
  assert.deepEqual(parts.map(p => p.rich), [true, false, false, true, false]);
  globals.document.activeElement = parts[0];
  selected = null;
  listeners.get('selectionchange')();
  assert.equal(parts[0].rich, true);
  globals.document.activeElement = null;
  listeners.get('focusin')();
  assert.equal(parts[0].rich, false);
  close();
  assert.equal(frames.size, 0);
  assert.equal(listeners.size, 0);
});

test('direct navigation requests only the distant anchor section and retries after its commit', () => {
  const target = { textContent: '<a id="end"></a>', hasAttribute: () => true };
  let after, scrolled = false;
  const unregister = registerSection(target, { show(callback) { after = callback; } });
  revealFragment({ querySelectorAll: () => [{ textContent: '[go](#end)' }, target] }, 'end', () => { scrolled = true; });
  assert.equal(scrolled, false);
  after();
  assert.equal(scrolled, true);
  unregister();
  assert.equal(revealSection(target, () => {}), false);
});

test('virtual jumps use the line index, including the final line, and recover moved hits', async t => {
  const { EditorState } = await import('@codemirror/state');
  const prefix = '电机测量\n'.repeat(173529);
  const { doc } = EditorState.create({ doc: prefix + '尾：TIM1_CCR4' });
  const flatten = t.mock.method(doc, 'toString', assert.fail);
  const target = { line: 173530, start: prefix.length + 2, end: doc.length };
  assert.deepEqual(locateSource(doc, target.line, 'TIM1_CCR4'), target);
  assert.deepEqual(locateSource(doc, 999999), { line: target.line, start: prefix.length, end: prefix.length });
  flatten.mock.restore();
  assert.deepEqual(locateSource(doc, target.line - 1, 'TIM1_CCR4'), target);
});

test('jump selects the closest literal hit in edited source, with UTF-16 offsets and line fallback', () => {
  const text = 'A+B\r\n中文\r\nxx A+B!\r\nnext';
  assert.deepEqual(locateSource(text, 3, 'A+B'), { line: 3, start: 10, end: 13 });
  assert.deepEqual(locateSource(text, 4, 'A+B'), { line: 3, start: 10, end: 13 });
  assert.deepEqual(locateSource(text, 3, 'a+b'), { line: 3, start: 7, end: 7 });
  assert.deepEqual(locateSource(text, 2, '已删除'), { line: 2, start: 4, end: 4 });
  assert.deepEqual(locateSource(text, 90), { line: 4, start: 15, end: 15 });
  assert.deepEqual(locateSource('', 0), { line: 1, start: 0, end: 0 });
});

test('preview finds exact or preceding source block, including nested blocks and reordered footnotes', () => {
  const blocks = [5, 6, 6, 14, 9].map(line => ({ dataset: { sourceLine: String(line) } }));
  assert.equal(sourceBlock(blocks, 1), undefined);
  assert.equal(sourceBlock(blocks, 6), blocks[2]);
  assert.equal(sourceBlock(blocks, 8), blocks[2]);
  assert.equal(sourceBlock(blocks, 11), blocks[4]);
  assert.equal(sourceBlock(blocks, 20), blocks[3]);
});

test('tab changes restore both panes; same-file jumps and forward navigation retain distinct snapshots', () => {
  const h = new ReadingHistory();
  h.activate('/notes', a);
  Object.assign(h.current, { preview: 121, source: 40 });
  h.activate('/notes', b);
  assert.equal(h.current.preview, 0);
  h.current.preview = 250;
  h.activate('/notes', a);
  assert.equal(h.current.preview, 121);
  assert.equal(h.current.source, 40);
  h.visit(a, { line: 23 });
  Object.assign(h.current, { target: undefined, preview: 540, source: 360 });
  h.move('back');
  assert.equal(h.current.preview, 121);
  assert.equal(h.current.source, 40);
  h.move('back');
  assert.equal(h.current.preview, 250);
  h.move('forward');
  assert.equal(h.current.preview, 121);
  h.move('forward');
  assert.equal(h.current.preview, 540);
  h.move('back');
  h.activate('/notes', '/notes/c.md');
  assert.equal(h.canForward, false);
});

test('loading cannot swallow a search jump, leak a query to storage or overwrite the origin', () => {
  const h = new ReadingHistory();
  h.activate('/notes', a);
  h.current.preview = 123;
  h.visit(b, { line: 45, query: 'STM32G431' });
  h.activate('/notes', b);
  h.activate('/notes', b);
  assert.deepEqual(h.current.target, { line: 45, query: 'STM32G431' });
  assert.ok(!h.serialize().includes('STM32G431'));
  h.move('back');
  assert.equal(h.current.preview, 123);
  assert.equal(h.canBack, false);
  h.activate('/notes', b);
  assert.equal(h.current.target, undefined);
});

test('search → loaded result → back → forward; deleting the result does not duplicate its predecessor', () => {
  const h = new ReadingHistory();
  h.activate('/notes', a);
  h.current.preview = 67;
  h.visit(b, { line: 27, query: 'TIM1_CCR4' });
  h.activate('/notes', b);
  Object.assign(h.current, { target: undefined, preview: 314 });
  h.move('back');
  h.activate('/notes', a);
  assert.equal(h.current.preview, 67);
  h.move('forward');
  h.activate('/notes', b);
  assert.equal(h.current.preview, 314);
  h.forget(b);
  h.activate('/notes', a);
  assert.equal(h.canBack, false);
  assert.equal(h.current.preview, 67);
});

test('root changes clear both stacks and pending jumps, and partition persisted offsets', () => {
  const h = new ReadingHistory();
  h.activate('/notes', a);
  h.current.preview = 90;
  h.activate('/notes', b);
  h.visit(a, { line: 10 });
  h.activate('/', a);
  assert.equal(h.canBack, false);
  assert.equal(h.current.target, undefined);
  assert.equal(h.current.preview, 0);
  h.current.preview = 6;
  h.activate('/', b);
  h.move('back');
  assert.equal(h.canForward, true);
  h.activate('/notes', a);
  assert.equal(h.canForward, false);
  assert.equal(h.current.preview, 90);
  const reload = new ReadingHistory(h.serialize());
  reload.activate('/', a);
  assert.equal(reload.current.preview, 6);
  assert.equal(reload.canBack, false);
});

test('rename and delete update current, history in both directions and storage by directory boundary', () => {
  const h = new ReadingHistory();
  h.activate('D:/Notes', 'D:/Notes/abc/q.md');
  h.activate('D:/Notes', 'D:/Notes/A/n.md');
  h.current.source = 12;
  h.activate('D:/Notes', 'D:/Notes/A/sub/b.md');
  h.move('back');
  h.rename('d:\\notes\\a', 'D:/Notes/B');
  assert.equal(h.current.abs, 'D:/Notes/B/n.md');
  h.move('forward');
  assert.equal(h.current.abs, 'D:/Notes/B/sub/b.md');
  h.move('back');
  h.rename('D:/Notes/B/n.md', 'D:/Notes/B/N.md');
  assert.equal(h.current.abs, 'D:/Notes/B/N.md');
  h.forget('d:/notes/b');
  assert.equal(h.current, undefined);
  assert.equal(h.canForward, false);
  h.move('back');
  assert.equal(h.current.abs, 'D:/Notes/abc/q.md');
  assert.equal(h.canBack, false);
  assert.deepEqual(JSON.parse(h.serialize()).map(p => p.abs), ['D:/Notes/abc/q.md']);
});

test('bounded position cache and history tolerate malformed saved data', () => {
  for (const value of ['not JSON', '[null,{}, {"root":"/notes","abs":"/notes/a.md","preview":-8,"source":0}]']) {
    const h = new ReadingHistory(value);
    h.activate('/notes', a);
    assert.equal(h.current.preview, 0);
    for (let i = 0; i < 110; i++) h.activate('/notes', `/notes/${i}.md`);
    assert.equal(JSON.parse(h.serialize()).length, 100);
    for (let i = 0; i < 100; i++) h.move('back');
    assert.equal(h.canBack, false);
  }
});
