import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { absoluteClipboardPath } from '../src/lib/file-paths.ts';
import { documentMode, editableNote, LARGE_NOTE_THRESHOLD, readOnlyMessage, wrapsByDefault } from '../src/lib/notes.ts';
import { canSaveTab, editTab, observeFile, savedTab, snapshot } from '../src/lib/documents.ts';
import { label } from '../src/lib/ui-labels.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const vite = await createServer({
  root, configFile: false, resolve: { alias: { '@': `${root}src` } },
  server: { middlewareMode: true, watch: null, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
const { NoteActions, NoteTitle } = await vite.ssrLoadModule('/src/components/NoteActions.tsx');
const { FilePanel } = await vite.ssrLoadModule('/src/components/FilePanel.tsx');
const { OpenFiles } = await vite.ssrLoadModule('/src/components/OpenFiles.tsx');
const { FileSwitcher, OpenTabList } = await vite.ssrLoadModule('/src/components/FileSwitcher.tsx');
const { EmptyWorkspace } = await vite.ssrLoadModule('/src/components/WorkspaceActions.tsx');
const { groupVersions, RecoveryRecords } = await vite.ssrLoadModule('/src/components/RecoveryDialog.tsx');
const { Outline } = await vite.ssrLoadModule('/src/components/Outline.tsx');
const { SearchField, SearchPanel } = await vite.ssrLoadModule('/src/components/SearchPanel.tsx');
const file = { name: 'A.md', abs: '/notes/A.md', content: 'A', version: 'a', editable: true, kind: 'markdown' };
const original = { id: 'tab', root: '/notes', abs: file.abs, file, draft: null };
const edited = editTab(original, 'B');
const saving = { ...edited, saving: true };
const result = { version: 'b', size: 1, mtime: 1 };
const saved = savedTab(saving, 'B', result);

function renderTools(tab, preferred = 'split') {
  return renderToStaticMarkup(createElement(NoteActions, {
    tab, mode: documentMode(tab.file, preferred), locale: 'zh-CN', previewLabel: '预览',
    wrapLines: tab.wrapLines ?? wrapsByDefault(tab.file), viewerRef: { current: null }, getHeadings: () => [],
  }));
}
const renderTitle = tab => renderToStaticMarkup(createElement(NoteTitle, { tab, locale: 'zh-CN' }));
const renderList = tab => renderToStaticMarkup(createElement(OpenTabList, {
  id: 'list', tabs: [tab], activeKey: tab.key, locale: 'zh-CN', onSave() {}, onClose() {}, onActivate() {},
}));
const render = (tab, mode) => renderTitle(tab) + renderTools(tab, mode) + renderList(tab);
const saveButton = html => html.match(/<button [^>]*class="md-tab-action md-tab-save"[^>]*>/)?.[0];
const wrapButton = html => html.match(/<button [^>]*md-wrap-toggle[^>]*>/)?.[0];

test('toolbar: outline, wrap and view modes keep their slots with no separate save button', () => {
  for (const tab of [original, edited, saving, saved]) {
    for (const mode of ['preview', 'source', 'split']) {
      const html = renderTools(tab, mode);
      const buttons = html.match(/<button [^>]*>/g);
      assert.equal(buttons.length, 5);
      assert.match(buttons[0], /aria-label="文档大纲".*disabled/);
      assert.equal(buttons[1], wrapButton(html));
      assert.equal(buttons[1].includes('disabled'), mode === 'preview');
      assert.deepEqual(buttons.slice(2, 5).map(button => button.match(/aria-label="([^"]+)"/)[1]), ['预览', '分栏', '源码']);
      assert.doesNotMatch(html, /md-save-slot|md-save-button|md-tab-save/);
    }
  }
});

test('toolbar: all three modes stay available, save is discoverable without opening the sidebar', () => {
  for (const [mode, title] of [['preview', '预览'], ['source', '源码'], ['split', '分栏']]) {
    const html = render(edited, mode);
    assert.match(html, new RegExp(`aria-label="${title}" aria-pressed="true"[^>]*><svg [^>]*aria-hidden="true".*?<span>${title}</span></button>`));
    assert.equal(html.match(/class="file-viewer-mode-button"/g).length, 3);
    assert.match(saveButton(html), /aria-label="保存文件: \/notes\/A.md"/);
    assert.doesNotMatch(saveButton(html), /disabled/);
    assert.match(wrapButton(html), new RegExp(`aria-pressed="${mode !== 'preview'}"`));
  }
});

test('only the switcher and sidebar have a clickable M; the title keeps an accessible status', () => {
  for (const tab of [original, edited, saving, saved]) assert.doesNotMatch(renderTitle(tab), /<button|>M<|md-tab-save/);
  assert.match(renderTitle(edited), /A\.md<\/strong><span class="sr-only" role="status">未保存/);
  assert.equal(saveButton(renderList(editTab(edited, file.content))), undefined);
  assert.match(saveButton(renderList(edited)), /保存文件 \(Ctrl\+S\)/);
  const row = { dirty: true, canSave: true };
  const loose = renderToStaticMarkup(createElement(OpenFiles, { locale: 'zh-CN', files: [{ ...row, key: 'A', ...file }] }));
  const tree = renderToStaticMarkup(createElement(FilePanel, {
    entries: [{ type: 'file', name: file.name, path: file.name }], locale: 'zh-CN', rootName: 'notes',
    expanded: new Set(), filter: '', openFiles: { [file.name]: row }, onCreateRoot() {},
  }));
  for (const html of [loose, tree, renderList(edited)]) {
    assert.match(saveButton(html), /aria-label="保存文件:/);
    assert.match(html, /class="md-tab-m"[^>]*>M<\/span>/);
  }
});

test('the M stays disabled during save or conflict and survives a newer edit', () => {
  assert.match(saveButton(render(saving)), /disabled.*保存中.*aria-busy="true"/);
  assert.equal(saveButton(render(saved)), undefined);
  assert.match(renderTitle(saved), /role="status">已保存/);
  assert.equal(canSaveTab(saved), false);
  const more = savedTab(editTab(saving, 'C'), 'B', result);
  assert.equal(more.draft, 'C');
  assert.equal(more.file.version, 'b');
  assert.equal(canSaveTab(more), true);
  assert.doesNotMatch(saveButton(render(more)), /disabled/);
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
    assert.match(saveButton(html), /disabled/);
    assert.match(wrapButton(html), /disabled/);
    assert.equal(canSaveTab(tab), false);
    assert.equal(tab.draft, 'B');
  }
  assert.equal(keys.size, 6);
  const code = { ...original, file: { ...file, name: 'code.c', abs: '/notes/code.c', editable: false, kind: 'text' } };
  assert.match(render(code), /md-wrap-toggle[^>]+aria-pressed="false"/);
  assert.match(render({ ...code, wrapLines: true }), /md-wrap-toggle[^>]+aria-pressed="true"/);
  assert.doesNotMatch(wrapButton(render(code)), /disabled/);
  assert.equal(saveButton(render(code)), undefined);
  assert.match(wrapButton(render({ ...code, file: { ...code.file, content: 'x'.repeat(512 * 1024 + 1) } })), /disabled/);
});

test('toolbar: large writable notes keep split, wrap and manual save, but server restrictions still win', () => {
  const big = { ...file, content: 'x'.repeat(LARGE_NOTE_THRESHOLD + 1) };
  assert.equal(editableNote(big), true);
  const html = render({ ...edited, file: big }, 'split');
  assert.doesNotMatch(html, /class="file-viewer-mode-button" disabled/);
  assert.doesNotMatch(wrapButton(html), /disabled/);
  assert.doesNotMatch(saveButton(html), /disabled/);
  const blocked = render({ ...original, file: { ...big, editable: false, readOnlyReason: 'size' } });
  assert.ok(blocked.includes(label('zh-CN', 'md.readOnlySize')));
  assert.equal(blocked.match(/class="file-viewer-mode-button" disabled/g).length, 3);
  assert.equal(saveButton(blocked), undefined);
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

test('desktop sidebar starts with one Files toolbar, without an outline or permanent search field', async () => {
  const { App } = await vite.ssrLoadModule('/src/App.tsx');
  const { I18nProvider } = await vite.ssrLoadModule('/src/hooks/useI18n.tsx');
  const previous = globalThis.window;
  try {
    globalThis.window = { __PI_MD_DESKTOP__: true, location: { search: '' }, matchMedia: () => ({ matches: false }) };
    const html = renderToStaticMarkup(createElement(I18nProvider, null, createElement(App)));
    const topbar = html.split('<header class="md-topbar">')[1].split('</header>')[0];
    assert.match(topbar, /aria-label="Switch file" disabled/);
    assert.doesNotMatch(topbar, /aria-label="(?:Back|Forward)"/);
    const sidebar = html.split('</aside>')[0];
    const header = sidebar.split('class="md-sidebar-header">')[1].split('</div>')[0];
    assert.match(header, /class="md-files-title">Files<\/span>/);
    assert.deepEqual(Array.from(header.matchAll(/aria-label="([^"]+)"/g), match => match[1]),
      ['Search files', 'Open file', 'Open folder', 'Refresh files', 'Settings']);
    assert.doesNotMatch(sidebar, /Outline|type="search"|md-panel-tabs/);
    assert.doesNotMatch(sidebar, /md-folder-section[\s\S]*md-side-section-title/);
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
});

test('switcher gives each file a separate close button and keeps order, highlight and draft status', () => {
  const tabs = [
    { ...original, key: 'a' },
    { ...edited, key: 'b', id: 'other', abs: '/external/A.md', file: { ...file, abs: '/external/A.md' } },
    { ...original, key: 'c', id: 'pending', abs: '/notes/pending.md', file: null, loading: true },
  ];
  for (const locale of ['zh-CN', 'zh-TW', 'en', 'ko', 'ru']) {
    const props = { locale, tabs, activeKey: 'b', onActivate() {}, onSave() {}, onClose() {} };
    const trigger = renderToStaticMarkup(createElement(FileSwitcher, props));
    assert.notEqual(label(locale, 'md.switchFile'), 'md.switchFile');
    assert.ok(trigger.includes(`aria-label="${label(locale, 'md.switchFile')}"`));
    assert.doesNotMatch(trigger, /disabled|role="dialog"/);
    const html = renderToStaticMarkup(createElement(OpenTabList, { ...props, id: 'list' }));
    const rows = html.match(/<div class="md-tree-row[^>]*>.*?<\/div>/g);
    assert.equal(rows.length, 3);
    rows.forEach((row, i) => {
      assert.equal(row.match(/<button /g).length, i === 1 ? 3 : 2);
      assert.match(row, /class="md-tab-choice".*<\/button><button [^>]*md-tab-close/);
      assert.ok(row.includes(`aria-label="${label(locale, 'md.closeFile')}: ${tabs[i].abs}"`));
      assert.doesNotMatch(row, /md-dirty-dot/);
      assert.equal(!!saveButton(row), i === 1);
    });
    assert.match(rows[0], />A\.md<.*>\/notes</);
    assert.match(rows[1], /md-tree-row is-active.*aria-current="true".*>A\.md<.*>\/external</);
    assert.doesNotMatch(rows[1].split('</button>')[0], /md-tab-info.*<svg/);
    assert.ok(rows[1].includes(`aria-label="${label(locale, 'md.saveFile')}: /external/A.md"`));
    const background = renderToStaticMarkup(createElement(OpenTabList, { ...props, activeKey: 'a', id: 'list' }));
    assert.doesNotMatch(saveButton(background), /disabled|Ctrl\+S|aria-keyshortcuts/);
    assert.match(rows[2], />pending\.md</);
    assert.doesNotMatch(rows[0] + rows[2], /aria-current|md-dirty-dot/);
  }
});

test('recovery groups retained versions by path, preserving IDs and comparing to the previous backup', () => {
  const entry = (id, path, time, size) => ({ id, path, time, size, kind: 'history', isDir: false });
  const items = [entry('old', 'a/A.md', 1, 90), entry('latest', 'a/A.md', 4, 130),
    entry('other', 'b/A.md', 3, 500), entry('middle', 'a/A.md', 2, 80)];
  const groups = groupVersions(items);
  assert.deepEqual(groups.map(group => group.path), ['a/A.md', 'b/A.md']);
  assert.deepEqual(groups[0].versions.map(v => [v.id, v.ordinal, v.delta]), [
    ['latest', 3, 50], ['middle', 2, -10], ['old', 1, undefined],
  ]);
  assert.equal(groups[1].versions[0].delta, undefined);
  const html = renderToStaticMarkup(createElement(RecoveryRecords, { groups, locale: 'zh-CN', date: new Intl.DateTimeFormat('zh-CN') }));
  assert.match(html, /<bdi>a\/A.md<\/bdi>.*#3 .*130 B \(\+50 B\).*<details><summary>更早的记录（2）.*#2 .*80 B \(-10 B\).*#1 .*90 B/);
  assert.equal(html.match(/>恢复<\/button>/g).length, 4);
  assert.doesNotMatch(html, /md-purge-action/);
});

test('repeated trash entries distinguish folders and keep their own purge actions without history deltas', () => {
  const items = ['first', 'second', 'folder'].map((id, i) => ({ id, kind: 'trash', path: 'hardware', time: 5, size: 520, isDir: i === 2 }));
  const groups = groupVersions(items);
  assert.deepEqual(groups.map(group => group.path), ['hardware', 'hardware/']);
  assert.deepEqual(groups[0].versions.map(v => v.id), ['first', 'second']);
  assert.ok(groups[0].versions.every(v => v.delta === undefined));
  for (const locale of ['zh-CN', 'zh-TW', 'en', 'ko', 'ru']) {
    const html = renderToStaticMarkup(createElement(RecoveryRecords, { groups, locale, date: new Intl.DateTimeFormat(locale) }));
    assert.equal(html.match(/md-purge-action/g).length, 3);
    assert.match(html, /<details><summary>.*1.*<\/summary>/);
    for (const key of ['md.recoveryDrafts', 'md.recoveryBackup', 'md.historyHint', 'md.trashHint', 'md.recoveryOlder', 'md.recoveryEmpty']) {
      assert.notEqual(label(locale, key), key);
    }
  }
});

test('loose files start directly with the file row and keep an accessible group name', () => {
  const html = renderToStaticMarkup(createElement(OpenFiles, {
    locale: 'en', activeKey: 'A', files: [{ key: 'A', name: 'A.md', abs: '/notes/A.md', dirty: false, canSave: false }],
  }));
  assert.match(html, /^<section class="md-side-section md-open-section" aria-label="Open Files"><div class="md-tree-row /);
  assert.match(html, /aria-current="true".*>A\.md<\/span>/);
  assert.doesNotMatch(html, /md-side-section-head|md-side-section-count|>Open Files</);
});

test('file menu: direct actions on folder and file rows, native absolute paths and portable relative paths', () => {
  const path = '电机 #1/FOC, rev.2.md';
  assert.equal(absoluteClipboardPath('C:/KB', path), 'C:\\KB\\电机 #1\\FOC, rev.2.md');
  assert.equal(absoluteClipboardPath('D:\\', path), 'D:\\电机 #1\\FOC, rev.2.md');
  assert.equal(absoluteClipboardPath('//host/share', path), '\\\\host\\share\\电机 #1\\FOC, rev.2.md');
  assert.equal(absoluteClipboardPath('/notes', path), `/notes/${path}`);
  const html = renderToStaticMarkup(createElement(FilePanel, {
    entries: [{ type: 'dir', name: '电机 #1', path: '电机 #1', children: [{ type: 'file', name: 'FOC, rev.2.md', path }] }],
    locale: 'zh-CN', rootName: 'KB', expanded: new Set(['电机 #1']), filter: '', openFiles: {}, onCreateRoot() {},
  }));
  assert.equal(html.match(/aria-haspopup="menu"/g).length, 3);
  const rootRow = html.split('</div>')[0];
  assert.match(rootRow, /class="md-tree-heading".*KB<\/span><\/span>.*aria-label="新建笔记".*aria-label="新建文件夹".*aria-label="更多操作: KB"/);
  assert.doesNotMatch(rootRow, /aria-expanded|md-chevron|md-tree-link/);
  assert.match(html, /aria-expanded="true"[^>]*>.*class="md-chevron"/);
  assert.equal(rootRow.match(/class="md-row-menu"/g).length, 3);
  assert.match(html, /更多操作: FOC, rev.2.md/);
  assert.doesNotMatch(html, /role="button"/);
  assert.match(html, /class="md-tree-link md-file-link"[^>]*>.*?FOC, rev.2.md<\/span><\/button><button [^>]*class="md-row-menu"/);
});

test('file filter offers full-text search only for a library and seeds the current term', () => {
  const input = createElement('input', { type: 'search' });
  const single = renderToStaticMarkup(createElement(SearchField, { locale: 'zh-CN', onClose() {} }, input));
  assert.doesNotMatch(single, /md-search-scope/);
  assert.match(single, /aria-label="关闭"/);
  for (const locale of ['zh-CN', 'zh-TW', 'en', 'ko', 'ru']) {
    const filter = renderToStaticMarkup(createElement(SearchField, { locale, onToggle() {}, onClose() {} }, input));
    const search = renderToStaticMarkup(createElement(SearchPanel, {
      locale, root: '/notes', revision: 0, initialQuery: 'TIM1_CCR4', onToggle() {}, onClose() {}, onSelect() {},
    }));
    assert.match(filter, /aria-pressed="false"/);
    assert.match(search, /aria-pressed="true"/);
    assert.match(search, /value="TIM1_CCR4"/);
    for (const html of [filter, search]) {
      assert.equal(html.match(/class="md-sidebar-header"/g).length, 1);
      assert.ok(html.includes(`aria-label="${label(locale, 'md.close')}"`));
      assert.ok(html.includes(`aria-label="${label(locale, 'md.fullText')}"`));
      assert.ok(html.includes(label(locale, 'md.fullTextShort')));
    }
  }
});

test('quick outline keeps its title, close button and heading links', () => {
  const outline = renderToStaticMarkup(createElement(Outline, {
    locale: 'zh-CN', headings: [{ line: 1, depth: 1, text: 'FOC' }],
  }));
  assert.match(outline, /md-side-section-head.*文档大纲.*aria-label="关闭".*FOC/);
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
