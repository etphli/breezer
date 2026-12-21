import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

// The component can reload existing tabs once as it initializes.
export async function readyBlocker(cdp) {
  let blocker;
  for (let i = 0; i < 200 && !blocker; i++) {
    const { targetInfos } = await cdp.send('Target.getTargets');
    blocker = targetInfos.find(t => t.url === 'chrome-extension://blockjmkbacgjkknlgpkjjiijinjdanf/background.html');
    if (!blocker) await delay(50);
  }
  assert.ok(blocker, 'Missing built-in blocker');
  const session = await cdp.attach(blocker.targetId);
  for (let i = 0; i < 200; i++) {
    if (await cdp.evaluate(session, '!!globalThis.chrome?.runtime?.id')) break;
    await delay(50);
  }
  await cdp.evaluate(session, "(async () => { const {background} = await import(chrome.runtime.getURL('js/start.js')); await background.default.isReadyPromise; })()");
  return session;
}
