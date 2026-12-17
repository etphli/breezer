export function canOpenProfileChooser(api = globalThis.chrome) {
  return api?.extension?.inIncognitoContext === false
    && typeof api.breezerPrivate?.showProfileChooser === 'function';
}

// Call directly from the menu or shortcut so Chromium sees the user gesture.
export async function openProfileChooser(api = globalThis.chrome) {
  if (!canOpenProfileChooser(api)) throw new Error('The profile chooser is unavailable.');
  await api.breezerPrivate.showProfileChooser();
}

export function canSwitchProfile(api = globalThis.chrome) {
  return api?.extension?.inIncognitoContext === false
    && typeof api.breezerPrivate?.switchProfile === 'function';
}

// Physical keys keep Option+Shift shortcuts working when macOS emits symbols.
// Positive numbers select a profile. Zero and -1 cycle forward and backward.
export function profileShortcutTarget(event) {
  if (!event.altKey || !event.shiftKey || event.metaKey || event.ctrlKey ||
      event.defaultPrevented || event.isComposing || event.repeat ||
      event.target?.isContentEditable || event.target?.closest?.('input,textarea,select')) return null;
  if (event.code === 'BracketRight') return 0;
  if (event.code === 'BracketLeft') return -1;
  return /^Digit[1-9]$/.test(event.code) ? Number(event.code.at(-1)) : null;
}

export async function switchProfile(target, api = globalThis.chrome) {
  if (!canSwitchProfile(api) || !Number.isInteger(target) || target < -1 || target > 9) {
    throw new Error('Profile switching is unavailable.');
  }
  await api.breezerPrivate.switchProfile(target);
}
