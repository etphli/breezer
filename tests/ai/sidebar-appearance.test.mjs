import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSidebarAppearance, presets } from '../../features/ai/extension/sidebar-appearance.js';

test('sidebar appearance is opt-in and bounds all local style inputs', () => {
  const defaults = normalizeSidebarAppearance();
  assert.equal(defaults.enabled, false);
  assert.equal(defaults.gradients.length, 9);
  const saved = normalizeSidebarAppearance({
    enabled: 'true', selected: -1, tileGap: 1000, rowSpace: NaN,
    gradients: [{ colors: ['url(bad)', '#fefefe', ['#123456']], intensity: 999, blur: -5, texture: 'url(bad)' }],
  });
  assert.deepEqual(saved, {
    ...defaults, tileGap: 12, gradients: [
      { colors: [presets[0][1], '#fefefe', presets[0][3]], intensity: 100, blur: 0, texture: 'none' },
      ...defaults.gradients.slice(1),
    ],
  });
  assert.deepEqual(normalizeSidebarAppearance(saved), saved);
});
