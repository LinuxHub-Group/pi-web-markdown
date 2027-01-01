import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { flattenTree, treeIndices, treeWindow, TREE_WINDOW_THRESHOLD } from '../src/lib/tree-window.ts';

const file = path => ({ type: 'file', path, name: path.split('/').at(-1) });
const dir = (path, children) => ({ type: 'dir', path, name: path.split('/').at(-1), children });

test('visible rows keep file-first server order at each level and skip collapsed or unloaded branches', () => {
  const entries = [dir('z', [dir('z/deep', [file('z/deep/b')]), file('z/a')]), file('b'), dir('loading'), file('a')];
  const expanded = new Set(['z', 'loading']);
  const { rows, firstFile, indexByPath } = flattenTree(entries, expanded, false);
  assert.deepEqual(rows.map(({ node, depth, open }) => [node.path, depth, open]), [
    ['b', 1, false], ['a', 1, false], ['z', 1, true], ['z/a', 2, false], ['z/deep', 2, false], ['loading', 1, true],
  ]);
  assert.equal(firstFile, 0);
  assert.equal(indexByPath.get('z/a'), 3);
  assert.equal(indexByPath.has('z/deep/b'), false);
  assert.equal(entries[0].path, 'z');
});

test('filter opens partial server results without changing saved expansion or requiring a mounted file', () => {
  const expanded = new Set();
  const entries = Array.from({ length: 350 }, (_, i) => dir(`partial-${i}`));
  entries.push(dir('docs', [dir('docs/笔记', [file('docs/笔记/item.md')])]));
  const { rows, firstFile } = flattenTree(entries, expanded, true);
  assert.ok(rows.slice(0, -1).every(row => row.open));
  assert.equal(firstFile, 352);
  assert.equal(rows[firstFile].node.path, 'docs/笔记/item.md');
  assert.equal(rows[firstFile].depth, 3);
  assert.equal(expanded.size, 0);
  assert.equal(flattenTree(entries, expanded, false).firstFile, -1);
});

test('windows handle OpenFiles above the list, resizing, overscan, and a distant tail', () => {
  const count = 25_001;
  assert.deepEqual(treeWindow(TREE_WINDOW_THRESHOLD, 500, 100, 30), { start: 0, end: TREE_WINDOW_THRESHOLD });
  for (const pitch of [24, 30, 37.5, 44]) {
    const above = treeWindow(count, -2000, 600, pitch);
    assert.equal(above.start, 0);
    assert.ok(above.end < 50);
    const top = 12_345 * pitch + 1;
    const middle = treeWindow(count, top, 500, pitch);
    assert.ok(middle.start < 12_345 && middle.end > 12_345 + Math.ceil(500 / pitch));
    assert.ok(middle.end - middle.start < 50);
    assert.ok(treeWindow(count, top, 900, pitch).end > middle.end);
    const tail = treeWindow(count, count * pitch - 500, 500, pitch);
    assert.equal(tail.end, count);
    assert.ok(tail.start > count - 50);
  }
});

test('wrapped prompts and touch action rows shift the window without losing focused or pending rows', () => {
  const measured = Array.from({ length: 40 }, (_, index) => ({ index, height: 90 }));
  measured.push({ index: 500, height: 700 });
  const promptTop = 500 * 44 + 40 * (90 - 44);
  const inside = treeWindow(5000, promptTop + 550, 100, 44, measured);
  assert.ok(inside.start <= 500 && inside.end > 500);
  const after = treeWindow(5000, promptTop + 700 + 99 * 44, 200, 44, measured);
  assert.deepEqual(after, treeWindow(5000, 600 * 44, 200, 44));
  const indices = treeIndices(after.start, after.end, [0, 500, 600, 4900]);
  assert.deepEqual(indices.slice(0, 3), [0, 500, after.start]);
  assert.equal(indices.at(-1), 4900);
  assert.equal(indices.length, after.end - after.start + 3);
});

test('FilePanel renders a bounded initial window, preserving root, partial results and dirty actions', async t => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const vite = await createServer({
    root, configFile: false, resolve: { alias: { '@': `${root}src` } },
    server: { middlewareMode: true, watch: null, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true },
  });
  t.after(() => vite.close());
  const { FilePanel } = await vite.ssrLoadModule('/src/components/FilePanel.tsx');
  const entries = [dir('docs', Array.from({ length: 25_001 }, (_, i) => file(`docs/${i}.md`)))];
  const html = renderToStaticMarkup(createElement(FilePanel, {
    entries, expanded: new Set(), filter: 'already filtered', locale: 'en', rootName: 'notes', loading: true,
    openFiles: { 'docs/25000.md': { dirty: true, canSave: true } },
  }));
  assert.match(html, /md-tree-root/);
  assert.match(html, /title="docs"[^>]*><button [^>]*aria-expanded="true"/);
  assert.match(html, /title="docs\/0.md"/);
  assert.doesNotMatch(html, /title="docs\/12345.md"/);
  assert.match(html, /title="docs\/25000.md".*md-tab-save/);
  assert.ok(html.match(/class="md-tree-row/g).length < 60);
});
