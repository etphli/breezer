import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const SERVER = resolve(process.env.BREEZER_TEST_PROVIDER_SERVER || 'features/sync/test-provider/server.py');

// Holds a SQLite read lock so the provider's commit fails, then checks what the
// provider told its client. Prints one JSON line.
const SCRIPT = String.raw`
import http.client, importlib.util, json, sqlite3, sys, time
from pathlib import Path
from threading import Thread
from uuid import uuid4
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('provider', sys.argv[1])
provider = importlib.util.module_from_spec(spec)
spec.loader.exec_module(provider)
class FastLock(provider.Store):
    def connect(self):
        connection = sqlite3.connect(self.path, timeout=0.15)
        connection.execute('PRAGMA foreign_keys=ON')
        return connection
store = FastLock(Path(sys.argv[2]) / 'test.sqlite')
server = provider.make_server(store, 'synthetic-token')
thread = Thread(target=server.serve_forever)
thread.start()
def call(method, path, data=None):
    client = http.client.HTTPConnection('127.0.0.1', server.server_port, timeout=5)
    try:
        client.request(method, path, body=data, headers={'Authorization': 'Bearer synthetic-token'})
        response = client.getresponse()
        return response.status, response.read()
    finally:
        client.close()
vault = str(uuid4())
body = json.dumps({'displayName': 'Synthetic vault'})
reader = sqlite3.connect(store.path)
try:
    reader.execute('BEGIN')
    reader.execute('SELECT * FROM vaults').fetchall()
    locked_status, _ = call('PUT', '/v1/vaults/' + vault, body)
    time.sleep(1)  # well past the 0.15 s busy timeout, so any late commit has failed
    reader.rollback()
    _, listed = call('GET', '/v1/vaults')
    after_lock = [item['vaultUuid'] for item in json.loads(listed)]
    retry_status, _ = call('PUT', '/v1/vaults/' + vault, body)
    _, listed = call('GET', '/v1/vaults')
    after_retry = [item['vaultUuid'] for item in json.loads(listed)]
finally:
    reader.close()
    server.shutdown()
    server.server_close()
    thread.join()
print(json.dumps({'vault': vault, 'lockedStatus': locked_status, 'afterLock': after_lock, 'retryStatus': retry_status, 'afterRetry': after_retry}))
`;

test('vault creation is acknowledged only after its SQLite commit', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'breezer-provider-commit-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { stdout } = await run('python3', ['-I', '-c', SCRIPT, SERVER, directory], { timeout: 20000 });
  const result = JSON.parse(stdout.trim().split('\n').at(-1));
  // A 200 is a promise that the vault exists; a failed commit must not make it.
  if (result.lockedStatus === 200) assert.deepEqual(result.afterLock, [result.vault], 'a 200 reply must mean the vault was saved');
  else assert.equal(result.lockedStatus, 503);
  assert.equal(result.retryStatus, 200);
  assert.deepEqual(result.afterRetry, [result.vault]);
});
