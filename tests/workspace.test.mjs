import assert from 'node:assert/strict';
import test from 'node:test';
import { WatchChanges } from '../src/lib/watch-changes.ts';
import { DirectoryCache } from '../src/lib/directory-cache.ts';

const event = (paths, structure = false) => JSON.stringify({ paths, structure });
const item = (path, type = 'file') => ({ path, name: path.split('/').at(-1), type });

function library(root = '/kb') {
  const pages = new Map([
    ['', [item('README.md'), item('a', 'dir'), item('b', 'dir')]],
    ['a', [item('a/sub', 'dir')]], ['a/sub', [item('a/sub/note.md')]], ['b', []],
  ]);
  const calls = [];
  const cache = new DirectoryCache(root, async url => {
    const { pathname, searchParams } = new URL(url, 'http://localhost');
    assert.equal(searchParams.get('root'), root);
    if (pathname === '/api/names') {
      assert.ok(searchParams.get('first') === 'true' || searchParams.get('q') === 'note');
      return { root, entries: [item('a/sub/note.md')] };
    }
    assert.equal(pathname, '/api/directory');
    const path = searchParams.get('path');
    calls.push(path);
    if (!pages.has(path)) throw new Error('missing');
    return { root, entries: pages.get(path) };
  });
  const visible = (...paths) => cache.visible(new Set(paths), new AbortController().signal, assert.fail);
  return { cache, pages, calls, visible };
}

test('only visible branches are loaded; filtering never populates full listings', async () => {
  const { cache, calls, visible } = library();
  await visible('a/sub');
  assert.deepEqual(calls, ['']);
  assert.equal((await cache.names('note', new AbortController().signal))[0].path, 'a/sub/note.md');
  const tree = await visible('a', 'a/sub');
  assert.equal(tree[1].children[0].children[0].name, 'note.md');
  await visible();
  await visible('a', 'a/sub');
  assert.deepEqual(calls, ['', 'a', 'a/sub']);
});

test('directory invalidation refreshes parents and evicts stale descendants, not siblings', async () => {
  const { cache, calls, visible } = library('C:/KB');
  const open = () => visible('a', 'a/sub', 'b');
  await open();
  calls.length = 0;
  cache.invalidate(['A/SUB/new.md']);
  await open();
  assert.deepEqual(calls, ['a/sub']);
  calls.length = 0;
  cache.invalidate(['A']);
  await open();
  assert.deepEqual(calls, ['', 'a', 'a/sub']);
  calls.length = 0;
  cache.invalidate();
  await open();
  assert.deepEqual(calls, ['', 'a', 'b', 'a/sub']);
});

test('startup validates requested and last-file candidates without a full scan', async () => {
  const { cache, calls, pages } = library();
  assert.equal(await cache.initial(['../not.md', 'a/sub/note.md']), 'a/sub/note.md');
  assert.deepEqual(calls, ['', 'a/sub']);
  assert.equal(await cache.initial(['b', 'missing/x.md']), 'README.md');
  pages.set('', [item('a', 'dir')]);
  cache.invalidate();
  assert.equal(await cache.initial([]), 'a/sub/note.md');
});

test('stale and superseded listings cannot replace a new library or a fresh listing', async () => {
  const reads = [];
  const cache = new DirectoryCache('/kb', () => new Promise(resolve => reads.push(resolve)));
  const old = cache.read('');
  assert.equal(cache.read(''), old);
  cache.invalidate(['f.md']);
  const fresh = cache.read('');
  reads[1]({ root: '/kb', entries: [item('f.md')] });
  reads[0]({ root: '/kb', entries: [] });
  await assert.rejects(old, { name: 'AbortError' });
  assert.equal((await fresh)[0].path, 'f.md');
  assert.equal(cache.read(''), fresh);
  const mismatch = cache.read('x');
  reads[2]({ root: '/different', entries: [] });
  await assert.rejects(mismatch, /Folder changed/);
  const pending = cache.read('x');
  cache.dispose();
  reads[3]({ root: '/kb', entries: [] });
  await assert.rejects(pending, { name: 'AbortError' });
});

test('content changes coalesce without reloading directories or unrelated tabs', () => {
  const changes = new WatchChanges();
  changes.add(event(['assets/1.png']));
  assert.equal(changes.plan('/kb').search, false);
  changes.add(event(['测试/Note.MD', 'assets/1.png']));
  const plan = changes.plan('/kb');
  assert.deepEqual(plan.tree, []);
  assert.equal(plan.search, true);
  assert.equal(plan.affects('/kb/测试/Note.MD'), true);
  assert.equal(plan.affects('/kb/测试/note.md'), false);
  assert.equal(plan.affects('/kb/assets/1.png'), true);
  assert.equal(plan.affects('/old/测试/Note.MD'), false);
  const win = changes.plan('C:/KB');
  assert.equal(win.affects('c:/kb/测试/note.md'), true);
  assert.equal(changes.plan('//nas/kb').affects('//nas/kb/测试/note.md'), true);
});

test('structural changes cover both ends of a rename and their descendants only', () => {
  const changes = new WatchChanges();
  changes.add(event(['a/x', 'b/y'], true));
  changes.add(event(['b/y']));
  const plan = changes.plan('/');
  assert.deepEqual(plan.tree, ['a/x', 'b/y']);
  assert.ok(plan.search && plan.affects('/a/x/1.md') && plan.affects('/b/y/n/2.md'));
  assert.ok(!plan.affects('/a/xx/1.md') && !plan.affects('/z/b/y'));
});

test('reconnect, malformed hints and native overflow force a full reconciliation', () => {
  for (const message of [undefined, 'bad json', event([]), event(['']), event(['../x']), event(['x//y']),
    event(['/abs']), event(['x/']), event([1]), event(Array.from({length: 1025}, (_, i) => String(i)))]) {
    const changes = new WatchChanges();
    changes.add(message);
    changes.add(event(['file.txt']));
    const plan = changes.plan('/kb');
    assert.equal(plan.tree, null);
    assert.ok(plan.search && plan.affects('/kb/other.md'));
  }
});
