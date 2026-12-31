import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { absoluteClipboardPath } from '../src/lib/file-paths.ts';
import { documentMode, readOnlyMessage, wrapsByDefault } from '../src/lib/notes.ts';
import { canSaveTab, editTab, observeFile, savedTab, snapshot } from '../src/lib/documents.ts';
import { label } from '../src/lib/ui-labels.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const vite = await createServer({
  root, configFile: false, resolve: { alias: { '@': `${root}src` } },
  server: { middlewareMode: true, watch: null, hmr: false }, optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
const { NoteActions } = await vite.ssrLoadModule('/src/components/NoteActions.tsx');
const { FilePanel } = await vite.ssrLoadModule('/src/components/FilePanel.tsx');
const { EmptyWorkspace } = await vite.ssrLoadModule('/src/components/WorkspaceActions.tsx');
const { Outline } = await vite.ssrLoadModule('/src/components/Outline.tsx');
const { SearchField, SearchPanel } = await vite.ssrLoadModule('/src/components/SearchPanel.tsx');
const file = { name: 'A.md', abs: '/notes/A.md', content: 'A', version: 'a', editable: true, kind: 'markdown' };
const original = { id: 'tab', root: '/notes', abs: file.abs, file, draft: null };
const edited = editTab(original, 'B');
const saving = { ...edited, saving: true };
const result = { version: 'b', size: 1, mtime: 1 };
const saved = savedTab(saving, 'B', result);

function render(tab, preferred = 'split') {
  return renderToStaticMarkup(createElement(NoteActions, {
    tab, mode: documentMode(tab.file, preferred), locale: 'zh-CN', previewLabel: '预览',
    wrapLines: tab.wrapLines ?? wrapsByDefault(tab.file), viewerRef: { current: null }, getHeadings: () => [],
  }));
}
const saveButton = html => html.match(/<button [^>]*class="md-save-button[^>]*>/)?.[0];

test('toolbar: all three modes stay available, save is discoverable without opening the sidebar', () => {
  for (const [mode, title] of [['preview', '预览'], ['source', '源码'], ['split', '分栏']]) {
    const html = render(edited, mode);
    assert.match(html, new RegExp(`aria-label="${title}" aria-pressed="true"[^>]*><svg [^>]*aria-hidden="true".*?<span>${title}</span></button>`));
    assert.equal(html.match(/class="file-viewer-mode-button"/g).length, 3);
    assert.match(saveButton(html), /aria-label="保存"/);
    assert.doesNotMatch(saveButton(html), /disabled/);
    assert.equal(html.includes('md-wrap-toggle'), mode !== 'preview');
  }
  assert.equal(saveButton(render(original, 'preview')), undefined);
  assert.match(saveButton(render(original)), /disabled/);
});

test('toolbar: saving, saved, conflict and new typing have distinct states and never rebase a later draft', () => {
  assert.match(saveButton(render(saving)), /disabled.*保存中/);
  assert.match(saveButton(render(saved)), /disabled.*已保存/);
  assert.equal(canSaveTab(saved), false);
  const more = savedTab(editTab(saving, 'C'), 'B', result);
  assert.equal(more.draft, 'C');
  assert.equal(more.file.version, 'b');
  assert.equal(canSaveTab(more), true);
  assert.doesNotMatch(render(more), /已保存/);
  assert.doesNotMatch(render(editTab(saved, 'again')), /已保存/);
  const conflict = observeFile(edited, { ...file, version: 'other' });
  assert.equal(canSaveTab(conflict), false);
  assert.match(saveButton(render(conflict)), /disabled/);
  assert.match(render(conflict), /处理磁盘版本冲突/);
});

test('toolbar: read-only reasons are localized; code can wrap but cannot change mode or save', () => {
  const keys = new Set();
  for (const reason of ['extension', 'access', 'size', 'encoding', 'lineEndings', 'binary']) {
    const blocked = { ...file, editable: false, readOnlyReason: reason };
    const key = readOnlyMessage(blocked);
    keys.add(key);
    for (const locale of ['en', 'zh-CN', 'zh-TW', 'ko', 'ru']) assert.notEqual(label(locale, key), key);
    const tab = observeFile(edited, { ...blocked, version: 'changed' });
    const html = render(tab);
    assert.ok(html.includes(label('zh-CN', key)));
    assert.equal(html.match(/class="file-viewer-mode-button" disabled/g).length, 3);
    assert.equal(saveButton(html), undefined);
    assert.equal(canSaveTab(tab), false);
    assert.equal(tab.draft, 'B');
  }
  assert.equal(keys.size, 6);
  const code = { ...original, file: { ...file, name: 'code.c', abs: '/notes/code.c', editable: false, kind: 'text' } };
  assert.match(render(code), /md-wrap-toggle[^>]+aria-pressed="false"/);
  assert.match(render({ ...code, wrapLines: true }), /md-wrap-toggle[^>]+aria-pressed="true"/);
  assert.doesNotMatch(render({ ...code, file: { ...code.file, content: 'x'.repeat(512 * 1024 + 1) } }), /md-wrap-toggle/);
});

test('wrap defaults follow file names; manual choices survive a refresh and never enter a draft', () => {
  for (const name of ['A.txt', 'A.TXT', 'A.rst', 'A.adoc']) assert.equal(wrapsByDefault({ kind: 'text', name }), true);
  for (const name of ['A.h', 'A.log', 'A.py', 'A.json', 'A']) assert.equal(wrapsByDefault({ kind: 'text', name }), false);
  assert.equal(wrapsByDefault(file), true);
  const chosen = observeFile({ ...edited, wrapLines: false }, file);
  assert.equal(chosen.wrapLines, false);
  assert.equal('wrapLines' in snapshot(chosen), false);
  assert.equal(savedTab(chosen, 'B', result).wrapLines, false);
});

test('file menu: direct actions on folder and file rows, native absolute paths and portable relative paths', () => {
  const path = '电机 #1/FOC, rev.2.md';
  assert.equal(absoluteClipboardPath('C:/KB', path), 'C:\\KB\\电机 #1\\FOC, rev.2.md');
  assert.equal(absoluteClipboardPath('D:\\', path), 'D:\\电机 #1\\FOC, rev.2.md');
  assert.equal(absoluteClipboardPath('//host/share', path), '\\\\host\\share\\电机 #1\\FOC, rev.2.md');
  assert.equal(absoluteClipboardPath('/notes', path), `/notes/${path}`);
  const html = renderToStaticMarkup(createElement(FilePanel, {
    entries: [{ type: 'dir', name: '电机 #1', path: '电机 #1', children: [{ type: 'file', name: 'FOC, rev.2.md', path }] }],
    locale: 'zh-CN', rootName: 'KB', expanded: new Set(['电机 #1']), filter: '', openFiles: {},
  }));
  assert.equal(html.match(/aria-haspopup="menu"/g).length, 2);
  assert.match(html, /更多操作: FOC, rev.2.md/);
  assert.doesNotMatch(html, /role="button"/);
  assert.match(html, /class="md-tree-link md-file-link"[^>]*>.*?FOC, rev.2.md<\/span><\/button><button [^>]*class="md-row-menu"/);
});

test('file filter offers full-text search only for a library and seeds the current term', () => {
  const input = createElement('input', { type: 'search' });
  const single = renderToStaticMarkup(createElement(SearchField, { locale: 'zh-CN' }, input));
  assert.doesNotMatch(single, /<button/);
  for (const locale of ['zh-CN', 'zh-TW', 'en', 'ko', 'ru']) {
    const filter = renderToStaticMarkup(createElement(SearchField, { locale, onToggle() {} }, input));
    const search = renderToStaticMarkup(createElement(SearchPanel, {
      locale, root: '/notes', revision: 0, initialQuery: 'TIM1_CCR4', onClose() {}, onSelect() {},
    }));
    assert.match(filter, /aria-pressed="false"/);
    assert.match(search, /aria-pressed="true"/);
    assert.match(search, /value="TIM1_CCR4"/);
    for (const html of [filter, search]) {
      assert.ok(html.includes(`aria-label="${label(locale, 'md.fullText')}"`));
      assert.ok(html.includes(label(locale, 'md.fullTextShort')));
    }
  }
});

test('sidebar outline omits the duplicate header, but quick outline keeps its close button', () => {
  const outline = embedded => renderToStaticMarkup(createElement(Outline, {
    locale: 'zh-CN', embedded, headings: [{ line: 1, depth: 1, text: 'FOC' }],
  }));
  assert.doesNotMatch(outline(true), /md-side-section-head/);
  assert.match(outline(true), /FOC/);
  assert.match(outline(false), /md-side-section-head.*aria-label="关闭"/);
});

test('empty workspace only offers available actions, with localized labels even when icons stand alone', () => {
  for (const locale of ['zh-CN', 'zh-TW', 'en', 'ko', 'ru']) {
    const browser = renderToStaticMarkup(createElement(EmptyWorkspace, { locale, desktop: false, onCreate() {}, onBrowse() {} }));
    const desktop = renderToStaticMarkup(createElement(EmptyWorkspace, { locale, desktop: true }));
    for (const key of ['md.menuNewFile', 'md.browseFiles']) {
      assert.notEqual(label(locale, key), key);
      assert.ok(browser.includes(label(locale, key)));
      assert.ok(!desktop.includes(label(locale, key)));
    }
    for (const key of ['md.openFile', 'md.openFolder']) {
      assert.ok(desktop.includes(`aria-label="${label(locale, key)}"`));
      assert.ok(!browser.includes(label(locale, key)));
    }
    const outline = renderToStaticMarkup(createElement(Outline, { locale, headings: [] }));
    assert.notEqual(label(locale, 'md.noHeadings'), 'md.noHeadings');
    assert.ok(outline.includes(label(locale, 'md.noHeadings')));
  }
});
