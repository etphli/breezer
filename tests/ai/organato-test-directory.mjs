import { after } from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Organato is off by default. Most tests cover someone who turned it on.
export function turnOnOrganato(directory) {
  writeFileSync(join(directory, 'organato.json'), JSON.stringify({ enabled: true, dashboardEnabled: true, allowAI: true }));
  return directory;
}

export function organatoTestDirectory() {
  const directory = mkdtempSync(join(tmpdir(), 'breezer-organato-unit-'));
  turnOnOrganato(directory);
  after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}
