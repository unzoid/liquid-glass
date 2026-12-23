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

/** Three sigma plus the vertical drop in lensAt, scaled to the lens height. */
export function lensReach(shape: {
  readonly role: Shape["role"];
  readonly rect: { readonly width: number; readonly height: number };
}): number {
  const fit = Math.min(1.5, Math.max(0.25, Math.min(shape.rect.width, shape.rect.height) / 84));
  return (shape.role === "slider" || shape.role === "thumb" ? 46 : 33) * fit;
}

/** How far a surface's shapes, with what they cast on the glass itself, reach past its box, px. */
export function shapesOverhang(
  shapes: readonly Shape[],
  size: { readonly width: number; readonly height: number },
): { x: number; y: number } {
  let x = 0;
  let y = 0;
  const sw = size.width;
  const sh = size.height;
  for (let i = 0; i < shapes.length; i += 1) {
    const shape = shapes[i]!;
    const role = shape.role;
    if (role === "pill") continue;
    const rect = shape.rect;
    const past = 3 + (role !== "body" && shape.lift > 0 ? lensReach(shape) : 0);
    x = Math.max(x, past - rect.x, rect.x + rect.width + past - sw);
    y = Math.max(y, past - rect.y, rect.y + rect.height + past - sh);
  }
  return { x, y };
}
