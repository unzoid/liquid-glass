import type { Shape } from "../protocol";

/** Farthest ambient light sample along a glass body's outward normal, in local CSS px. */
export const REFLECTION_REACH = 60;

/** Keep main-thread culling and worker backdrop preparation in agreement. */
export function backdropMargin(shape: Shape): number {
  const r = shape.rect;
  const magnify = Math.max(shape.magnify, 0.05);
  const overshoot = magnify < 1 ? (1 / magnify - 1) * Math.max(r.width, r.height) * 0.5 : 0;
  // Conservative bounds for outward bend and dispersion on either shoulder.
  const role = shape.role;
  let bend = 0;
  if (role === "body") {
    const size = Math.min(r.width, r.height);
    bend = Math.max(REFLECTION_REACH, 0.25 * size);
  } else if (role === "thumb") {
    const expansion = shape.expansion ?? shape.lift;
    bend = Math.abs(50 - 41 * expansion) * shape.lift;
  } else if (role === "lens") {
    const size = Math.min(r.width, r.height);
    const expansion = shape.expansion ?? shape.lift;
    bend = shape.selectionLens
      ? (9 * Math.abs(expansion) + size / 19) * shape.lift
      : (0.055 + 0.046) * size * shape.lift;
  }
  return 4 + overshoot + bend;
}
