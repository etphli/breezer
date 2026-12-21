// Native numbered commands have to be accepted or passed through synchronously.
// Store one permutation per profile so no two numbers compete for a saved slot.
export const SLOT_KEY = 'workspace.numberedSlots.v1';
export const DEFAULT_SLOTS = '12345678';

export function slotOrder() {
  try {
    const value = localStorage.getItem(SLOT_KEY);
    if (/^[1-8]{8}$/.test(value) && new Set(value).size === 8) return value;
  } catch { /* Storage unavailable. Keep the native ordering. */ }
  return DEFAULT_SLOTS;
}

export function swapSlot(index, slot) {
  const slots = [...slotOrder()];
  const previous = slots.indexOf(slot);
  if (!Number.isInteger(index) || index < 0 || index >= slots.length || previous < 0) return;
  [slots[index], slots[previous]] = [slots[previous], slots[index]];
  localStorage.setItem(SLOT_KEY, slots.join(''));
}
