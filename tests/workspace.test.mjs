import assert from 'node:assert/strict';
import test from 'node:test';
import { WatchChanges } from '../src/lib/watch-changes.ts';

const event = (paths, structure = false) => JSON.stringify({ paths, structure });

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
