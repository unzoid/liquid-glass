import type { Radii, Rect, Rgba, Shape, ShapeRole } from "../protocol";

/** A shape with everything but its role, rect and corners at rest. */
export function shape(
  role: ShapeRole,
  rect: Rect,
  radii: Radii,
  extra?: {
    lift?: number;
    expansion?: number;
    magnify?: number;
    alpha?: number;
    merge?: number;
    tint?: Rgba | null;
    selectionColor?: Rgba;
    selectionLens?: Shape["selectionLens"];
    stretchLabels?: boolean;
    light?: number;
    smoothing?: number;
  },
): Shape {
  const result: {
    role: ShapeRole;
    rect: Rect;
    radii: Radii;
    lift: number;
    expansion?: number;
    magnify: number;
    alpha: number;
    merge: number;
    tint: Rgba | null;
    light: number;
    stretchLabels?: boolean;
    selectionColor?: Rgba;
    selectionLens?: Shape["selectionLens"];
    smoothing?: number;
  } = {
    role,
    rect,
    radii,
    lift: extra?.lift ?? 0,
    magnify: extra?.magnify ?? 1,
    alpha: extra?.alpha ?? 1,
    merge: extra?.merge ?? 0,
    tint: extra?.tint ?? null,
    light: extra?.light ?? 0,
  };
  if (extra) {
    if (extra.expansion !== undefined) result.expansion = extra.expansion;
    if (extra.stretchLabels) result.stretchLabels = true;
    if (extra.selectionColor) result.selectionColor = extra.selectionColor;
    if (extra.selectionLens) result.selectionLens = extra.selectionLens;
    if (extra.smoothing !== undefined) result.smoothing = extra.smoothing;
  }
  return result;
}

/** Shapes that differ by less than this are the same frame; nothing needs posting. */
export function sameShapes(a: readonly Shape[], b: readonly Shape[], epsilon = 1e-3): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const p = a[i];
    const q = b[i];
    if (!p || !q) return false;
    if (
      p.role !== q.role ||
      p.tint !== q.tint ||
      p.selectionColor !== q.selectionColor ||
      p.selectionLens !== q.selectionLens ||
      p.stretchLabels !== q.stretchLabels ||
      p.taperMerge !== q.taperMerge ||
      p.smoothing !== q.smoothing
    )
      return false;
    if (
      Math.abs(p.rect.x - q.rect.x) > epsilon ||
      Math.abs(p.rect.y - q.rect.y) > epsilon ||
      Math.abs(p.rect.width - q.rect.width) > epsilon ||
      Math.abs(p.rect.height - q.rect.height) > epsilon ||
      Math.abs(p.radii[0] - q.radii[0]) > epsilon ||
      Math.abs(p.radii[1] - q.radii[1]) > epsilon ||
      Math.abs(p.radii[2] - q.radii[2]) > epsilon ||
      Math.abs(p.radii[3] - q.radii[3]) > epsilon ||
      Math.abs(p.lift - q.lift) > epsilon ||
      Math.abs((p.expansion ?? p.lift) - (q.expansion ?? q.lift)) > epsilon ||
      Math.abs(p.magnify - q.magnify) > epsilon ||
      Math.abs(p.alpha - q.alpha) > epsilon ||
      Math.abs(p.merge - q.merge) > epsilon ||
      Math.abs(p.light - q.light) > epsilon
    )
      return false;
  }
  return true;
}
