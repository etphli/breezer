import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export function stage() {
  const directory = mkdtempSync(join(tmpdir(), 'breezer-optional-'));
  const root = join(directory, 'components', 'breezer_ai');
  const python = process.env.BREEZER_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  execFileSync(python, ['-B', '-c', `
from pathlib import Path
import sys, shutil
sys.path.insert(0, 'script')
import assistant_component as assistant
from apply_breezer_ai import resources
out = Path(sys.argv[1])
resources(out)
host = shutil.copytree('features/ai/host', out / 'host')
assistant.pack(host)
`, directory], { encoding: 'utf8' });
  return { directory, root, load: file => import(pathToFileURL(join(root, file))),
    dispose: () => rmSync(directory, { recursive: true, force: true }) };
}
