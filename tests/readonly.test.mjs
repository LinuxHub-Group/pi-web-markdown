import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { fromHtml } from 'hast-util-from-html';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

// Exercise the actual TSX and shared lazy Prism registry without a port or build output.
const root = fileURLToPath(new URL('../', import.meta.url));
const vite = await createServer({
  root, configFile: false, resolve: { alias: { '@': `${root}src` } },
  server: { middlewareMode: true, watch: null, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
const { Viewer } = await vite.ssrLoadModule('/src/components/Viewer.tsx');
const { I18nProvider } = await vite.ssrLoadModule('/src/hooks/useI18n.tsx');
const { loadPrismLanguage } = await vite.ssrLoadModule('/src/lib/prism-languages.ts');

function render(content, { name = 'test.ts', kind = 'text', language = 'typescript', mode = 'source', editable = false, wrapLines } = {}) {
  const file = { name, abs: `/root/${name}`, kind, language, content };
  return renderToStaticMarkup(createElement(I18nProvider, null, createElement(Viewer, {
    file, content, mode, editable, wrapLines, documentId: 'test', rootDir: '/root', locale: 'en',
  })));
}

function textOf(node) {
  return node.type === 'text' ? node.value : node.children.map(textOf).join('');
}

test('source has a generated gutter and preserves selectable text before and after Prism loads', async () => {
  const content = '\tconst x = 42;\r\n\r\n/* 中文\r\n  comment */\r\n';
  const pending = render(content);
  assert.doesNotMatch(pending, /data-token/);
  await loadPrismLanguage('typescript');
  const highlighted = render(content);
  assert.match(highlighted, /data-token="token keyword">const</);
  assert.match(highlighted, /data-token="token comment">\/\* 中文\n  comment \*\//);
  for (const html of [pending, highlighted]) {
    const [pre] = fromHtml(html, { fragment: true }).children;
    assert.equal(pre.tagName, 'pre');
    const [gutter, code] = pre.children;
    assert.equal(gutter.properties.ariaHidden, 'true');
    assert.equal(gutter.properties.dataLines, '1\n2\n3\n4\n5');
    assert.equal(gutter.children.length, 0);
    assert.equal(code.tagName, 'code');
    assert.equal(textOf(pre), content.replaceAll('\r\n', '\n'));
    assert.doesNotMatch(html, /textarea|contenteditable|data-drop-id|<button/i);
  }
});

test('wrapped code numbers only original line starts, including blank lines and multiline Prism tokens', async () => {
  await loadPrismLanguage('typescript');
  const content = '\n\tconst name = "' + 'x'.repeat(2000) + '";\r\n/* 一\r\n\r\n二 */\n';
  for (const language of ['typescript', 'text', 'unknown']) {
    const html = render(content, { language, wrapLines: true });
    const [pre] = fromHtml(html, { fragment: true }).children;
    assert.equal(pre.properties.dataWrap, 'true');
    assert.equal(pre.children.length, 1);
    const [code] = pre.children;
    assert.equal(code.tagName, 'code');
    assert.equal(textOf(code), content.replaceAll('\r\n', '\n'));
    assert.doesNotMatch(html, /data-lines|<br|<textarea/);
    assert.equal(html.includes('data-token'), language === 'typescript');
    let line = 1;
    let markers = 0;
    function visit(node) {
      if (node.type === 'text') line += node.value.split('\n').length - 1;
      if (node.properties?.dataLine) {
        assert.equal(node.properties.dataLine, String(++markers));
        assert.equal(line, markers);
        assert.equal(node.properties.ariaHidden, 'true');
        assert.equal(node.children.length, 0);
      }
      node.children?.forEach(visit);
    }
    visit(code);
    assert.equal(markers, 6);
    if (language === 'typescript') {
      const comment = code.children.find(node => node.properties?.dataToken === 'token comment');
      assert.equal(textOf(comment), '/* 一\n\n二 */');
      assert.equal(comment.children.filter(node => node.properties?.dataLine).length, 2);
    }
    const nowrap = render(content, { language, wrapLines: false });
    assert.match(nowrap, /data-wrap="false"/);
    assert.match(nowrap, /data-lines="1\n2\n3\n4\n5\n6"/);
    assert.doesNotMatch(nowrap, /data-line=/);
    assert.equal(textOf(fromHtml(nowrap, { fragment: true })), textOf(code));
  }
});

test('HTML, plain text and unknown languages remain inert even with an editable flag', async () => {
  await loadPrismLanguage('html');
  const content = '<script>alert(1)</script>\n<img src="bad" onerror="alert(1)"> &amp;';
  for (const language of ['html', 'text', 'unknown']) {
    const html = render(content, { language, name: `example.${language}`, editable: true });
    assert.equal(textOf(fromHtml(html, { fragment: true })), content);
    assert.doesNotMatch(html, /<script|<img|<textarea|contenteditable/i);
    assert.equal(html.includes('data-token'), language === 'html');
  }
});

test('large, very tall and minified files keep the entire source in one plain code element', async () => {
  await loadPrismLanguage('typescript');
  for (const content of ['const x = 42;\n'.repeat(200000), '1\n'.repeat(5000), 'const x = ' + '9'.repeat(8192)]) {
    for (const wrapLines of [true, false]) {
      const html = render(content, { wrapLines });
      assert.ok(html.includes(`data-wrap="${wrapLines}"`));
      assert.doesNotMatch(html, /<span|data-lines|data-token|textarea/);
      assert.ok(html.includes(`<code>${content}</code>`));
    }
  }
  const hugeLine = 'x'.repeat(1024 * 1024);
  const safe = render(`header\n${hugeLine}\ntail`, { wrapLines: false });
  assert.ok(safe.includes('data-wrap="true"'));
  assert.ok(safe.includes(`<code>header\n${hugeLine}\ntail</code>`));
});

test('editor changes only soft wrapping in source and split, retaining the native textarea and drop target', () => {
  const content = '# Title\n\n```ts\n' + 'x'.repeat(2000) + '\n```';
  for (const mode of ['source', 'split']) {
    for (const wrapLines of [true, false]) {
      const html = render(content, { name: 'test.md', kind: 'markdown', editable: true, mode, wrapLines });
      assert.ok(html.includes(`wrap="${wrapLines ? 'soft' : 'off'}"`));
      assert.ok(html.includes('data-drop-id="test"'));
      assert.ok(html.includes(`>${content}</textarea>`));
      assert.equal(html.includes('md-split-preview'), mode === 'split');
      assert.equal(html.includes('md-split-source'), mode === 'split');
      assert.doesNotMatch(html, /md-readonly-source/);
    }
  }
});

test('native source keeps auto for small notes and uses the correct direction for longer notes', () => {
  const options = { name: 'test.md', kind: 'markdown', editable: true };
  const body = '\n' + 'x'.repeat(64 * 1024);
  assert.match(render('# 电机', options), /<textarea [^>]*dir="auto"/);
  assert.match(render('# 电机控制实验报告' + body, options), /<textarea [^>]*dir="ltr"/);
  assert.match(render('# العربية' + body, options), /<textarea [^>]*dir="rtl"/);
});

test('large source and split mount a lazy virtual editor instead of embedding the document in a textarea', () => {
  const content = '# 章节\n\n正文\n\n'.repeat(30000) + 'TIM1_CCR4';
  const options = { name: 'mixed.md', kind: 'markdown', editable: true };
  for (const mode of ['source', 'split']) {
    const html = render(content, { ...options, mode });
    assert.match(html, /class="md-virtual-editor"/);
    assert.doesNotMatch(html, /<textarea|contenteditable/);
    assert.equal(html.includes('md-split-preview'), mode === 'split');
    assert.equal(html.match(/TIM1_CCR4/g)?.length ?? 0, mode === 'split' ? 1 : 0);
  }
  const blocked = render(content, { ...options, editable: false, mode: 'source' });
  assert.doesNotMatch(blocked, /md-virtual-editor|<textarea/);
  assert.match(blocked, /data-preview-pending/);
});

test('long preview and split mount only the first group, preserving inert text and the entire draft', () => {
  const block = '## Register\n\n```c\n' + 'read_adc();\n'.repeat(30) + '```\n\n| C | D |\n|---|---|\n| A | B |\n\n';
  const content = '# First\n\n[End](#end)\n\n' + block.repeat(400) + '<a id="end"></a>\n\n<script>bad()</script>\n\nTIM1_CCR4';
  for (const mode of ['preview', 'split']) {
    const html = render(content, { name: 'mixed.md', kind: 'markdown', mode, editable: true });
    assert.match(html, /<h1 data-source-line="1">First<\/h1>/);
    assert.match(html, /href="#user-content-end"/);
    assert.match(html, /data-preview-pending/);
    assert.match(html, /&lt;script&gt;bad\(\)&lt;\/script&gt;/);
    assert.doesNotMatch(html, /<script/);
    const tables = html.match(/<table/g)?.length;
    assert.ok(tables > 0 && tables < 10);
    assert.equal(html.match(/TIM1_CCR4/g).length, mode === 'preview' ? 1 : 2);
    assert.equal(html.includes('<textarea'), mode === 'split');
  }
});

test('compatible Markdown always previews; editable .md retains source, split and preview', () => {
  const markdown = { kind: 'markdown', language: 'markdown' };
  for (const ext of ['markdown', 'mdown', 'mkd', 'mdx']) {
    for (const mode of ['source', 'split', 'preview']) {
      const html = render('# Heading', { ...markdown, mode, name: `note.${ext}` });
      assert.match(html, /<h1 data-source-line="1">Heading<\/h1>/);
      assert.doesNotMatch(html, /textarea|md-split|md-readonly-source/);
    }
  }
  for (const mode of ['source', 'split', 'preview']) {
    const html = render('# Heading', { ...markdown, mode, name: 'note.md', editable: true });
    assert.equal(html.includes('<textarea'), mode !== 'preview');
    assert.equal(html.includes('data-drop-id="test"'), mode !== 'preview');
    assert.equal(html.includes('<h1'), mode !== 'source');
  }
});
