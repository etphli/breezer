const status = document.querySelector('output');
const preview = document.querySelector('img');
const save = document.querySelector('#save');
const share = document.querySelector('#share');
const copy = document.querySelector('#copy');
document.querySelector('#close').onclick = () => window.close();
window.addEventListener('keydown', event => {
  if (event.key === 'Escape') window.close();
});

async function showPreview() {
  const result = await chrome.runtime.sendMessage({ type: 'breezer-page-capture' });
  if (!result?.data) {
    status.textContent = result?.error || 'Preview expired. Take another screenshot.';
    return;
  }
  const png = new File([Uint8Array.fromBase64(result.data)], 'Breezer screenshot.png', { type: 'image/png' });
  preview.src = URL.createObjectURL(png);
  await preview.decode();
  preview.hidden = false;
  status.textContent = preview.naturalWidth + ' × ' + preview.naturalHeight + ' px';
  save.hidden = false;
  save.onclick = () => {
    const link = document.createElement('a');
    link.href = preview.src;
    link.download = png.name;
    link.click();
  };

  const payload = { files: [png] };
  try {
    share.hidden = !(typeof navigator.share === 'function' && navigator.canShare?.(payload));
  } catch {
    // A blocked capability check must leave local actions available.
    share.hidden = true;
  }
  share.onclick = async () => {
    share.disabled = true;
    try {
      await navigator.share(payload);
      status.textContent = 'Shared screenshot';
    } catch (error) {
      status.textContent = error.name === 'AbortError' ? 'Sharing canceled' : 'Couldn’t share. Try Save PNG.';
    } finally {
      share.disabled = false;
    }
  };

  copy.hidden = false;
  copy.focus();
  copy.onclick = async () => {
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
      status.textContent = 'Copied to clipboard';
    } catch {
      status.textContent = 'Couldn’t copy. Check clipboard access and try again.';
    }
  };
}

showPreview().catch(() => { status.textContent = 'Preview unavailable. Take another screenshot.' });
