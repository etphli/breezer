import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { chmod, mkdtemp, realpath, readdir, rm, stat, symlink } from 'node:fs/promises';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const vault = randomUUID();
const other = randomUUID();
const python = (code, ...args) => execFileSync('python3', ['-B', '-c', code, ...args], { encoding: 'utf8' });
const database = folder => join(folder, 'ciphertext.sqlite');
const dump = folder => JSON.parse(python(`
import json, runpy, sys
store = runpy.run_path('features/sync/test-provider/server.py')['Store'].reopen(sys.argv[1])
with store.connect() as db:
    print(json.dumps([db.execute('SELECT * FROM vaults ORDER BY id').fetchall(),
                      db.execute('SELECT vault,id,revision,hex(data),epoch FROM objects ORDER BY vault,id').fetchall()]))
`, database(folder)));
async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'breezer-folder-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, 'source'), target = join(root, 'target'), snapshot = join(root, 'snapshot');
  python(`
import runpy, sys, os
Store = runpy.run_path('features/sync/test-provider/server.py')['Store']
os.umask(0o077)
for path, ids in [(sys.argv[1], sys.argv[3:]), (sys.argv[2], sys.argv[4:])]:
    with Store(path).connect() as db:
        for i in ids:
            db.execute('INSERT INTO vaults VALUES (?,?)', (i, 'Test ' + i))
            for key, epoch in [('head', None), ('block_1', 7)]:
                db.execute('INSERT INTO objects VALUES (?,?,?,?,?)',
                           (i, key, '"' + os.urandom(16).hex() + '"', os.urandom(512), epoch))
`, database(source), database(target), vault, other);
  const copy = (from, to, ...flags) => spawnSync('python3', ['-B', 'features/sync/folder-provider/copy_vault.py',
    '--source', from, '--destination', to, '--vault', vault, ...flags], { encoding: 'utf8' });
  return { source, target, snapshot, copy };
}

test('manual folder round trip preserves only selected opaque records and refuses replay', async t => {
  const { source, target, snapshot, copy } = await fixture(t);
  const before = dump(source), existing = dump(target);
  const selected = before.map(rows => rows.filter(([id]) => id === vault));
  const exported = copy(source, snapshot, '--create');
  assert.equal(exported.status, 0, exported.stderr);
  assert.deepEqual(await readdir(snapshot), ['ciphertext.sqlite']);
  assert.equal((await stat(snapshot)).mode & 0o777, 0o700);
  assert.equal((await stat(database(snapshot))).mode & 0o777, 0o600);
  assert.deepEqual(dump(snapshot), selected);
  const imported = copy(snapshot, target);
  assert.equal(imported.status, 0, imported.stderr);
  const after = dump(target);
  assert.deepEqual(after.map(rows => rows.filter(([id]) => id === vault)), selected);
  assert.deepEqual(after.map(rows => rows.filter(([id]) => id === other)), existing);
  assert.match(copy(snapshot, target).stderr, /already contains/);
  assert.deepEqual(dump(target), after);
  assert.deepEqual(dump(source), before);
});

test('unpublished and malformed vaults leave no rows behind', async t => {
  const { source, target, copy } = await fixture(t);
  const before = dump(target);
  const change = sql => python(`
import sqlite3, sys
with sqlite3.connect(sys.argv[1]) as db:
    db.execute(sys.argv[2], (sys.argv[3],))
`, database(source), sql, vault);
  change("UPDATE objects SET revision='bad' WHERE vault=? AND id='head'");
  assert.match(copy(source, target).stderr, /Invalid provider object/);
  assert.deepEqual(dump(target), before);
  change("DELETE FROM objects WHERE vault=? AND id='head'");
  assert.match(copy(source, target).stderr, /no published head/);
  assert.deepEqual(dump(target), before);
});

test('rejects redirected and shared paths and never implicitly initializes a destination', async t => {
  const { source, target, snapshot, copy } = await fixture(t);
  const before = dump(target);
  assert.notEqual(copy(source, snapshot).status, 0);
  await symlink(target, snapshot);
  assert.match(copy(source, snapshot).stderr, /symbolic links/);
  await symlink(database(target), database(source) + '-journal');
  assert.match(copy(source, target).stderr, /side file/);
  await chmod(database(source), 0o644);
  assert.match(copy(source, target).stderr, /owner-only/);
  assert.deepEqual(dump(target), before);
});

test('two competing imports commit exactly one complete copy', async t => {
  const { source, target } = await fixture(t);
  const run = () => promisify(execFile)('python3', ['-B', 'features/sync/folder-provider/copy_vault.py',
    '--source', source, '--destination', target, '--vault', vault]);
  const results = await Promise.allSettled([run(), run()]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.match(results.find(result => result.status === 'rejected').reason.stderr, /already contains|side file/);
  const selected = folder => dump(folder).map(rows => rows.filter(([id]) => id === vault));
  assert.deepEqual(selected(target), selected(source));
});
