import type { Rect } from "../protocol";

/** UiUi TabBar::itemAtPosition gives the committed tab priority in overlapping frames. */
export function tabAt(slots: readonly Rect[], selected: number, x: number): number {
  const current = slots[selected];
  if (current && x >= current.x && x < current.x + current.width) return selected;
  for (let i = 0; i < slots.length; i += 1) {
    const r = slots[i]!;
    if (x >= r.x && x < r.x + r.width) return i;
  }
  return -1;
}
