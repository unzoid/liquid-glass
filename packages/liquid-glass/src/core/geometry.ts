/**
 * Rect and radius arithmetic shared by the scene and the motion machines. Rects are top-left
 * based (`protocol.Rect`); motion often works around centres, so `Box` is the same rect
 * described by its centre.
 */

import type { Radii, Rect } from "../protocol";

/** A rect described by its centre. */
export interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

export const mix = (from: number, to: number, amount: number): number =>
  from + (to - from) * amount;

export const rect = (x: number, y: number, width: number, height: number): Rect => ({
  x,
  y,
  width,
  height,
});

export const toBox = (r: Rect): Box => ({
  x: r.x + r.width / 2,
  y: r.y + r.height / 2,
  width: r.width,
  height: r.height,
});

export const fromBox = (b: Box): Rect => ({
  x: b.x - b.width / 2,
  y: b.y - b.height / 2,
  width: b.width,
  height: b.height,
});

/** Grow (or with negative values shrink) a rect on each side. */
export const outset = (r: Rect, dx: number, dy = dx): Rect => ({
  x: r.x - dx,
  y: r.y - dy,
  width: Math.max(0, r.width + dx * 2),
  height: Math.max(0, r.height + dy * 2),
});

export const translate = (r: Rect, dx: number, dy: number): Rect => ({
  x: r.x + dx,
  y: r.y + dy,
  width: r.width,
  height: r.height,
});

/** Scale a rect about a point (its own centre by default). */
export function scaleRect(
  r: Rect,
  sx: number,
  sy = sx,
  about = { x: r.x + r.width / 2, y: r.y + r.height / 2 },
): Rect {
  return {
    x: about.x + (r.x - about.x) * sx,
    y: about.y + (r.y - about.y) * sy,
    width: r.width * sx,
    height: r.height * sy,
  };
}

export const mixRect = (a: Rect, b: Rect, amount: number): Rect => ({
  x: mix(a.x, b.x, amount),
  y: mix(a.y, b.y, amount),
  width: mix(a.width, b.width, amount),
  height: mix(a.height, b.height, amount),
});

export function intersect(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
}

export function union(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

/** A rect of DOMRect-like values, copied so it can be posted. */
export const fromDomRect = (r: { x: number; y: number; width: number; height: number }): Rect => ({
  x: r.x,
  y: r.y,
  width: r.width,
  height: r.height,
});

// ---------------------------------------------------------------------------------------------
// Radii
// ---------------------------------------------------------------------------------------------

export const uniformRadii = (radius: number): Radii => [radius, radius, radius, radius];

/** Fully rounded ends along the shorter side. */
export const capsuleRadii = (r: { readonly width: number; readonly height: number }): Radii =>
  uniformRadii(Math.max(0, Math.min(r.width, r.height) / 2));

/**
 * Shrink radii that don't fit, the way CSS does: when two corners on one side ask for more
 * than the side's length, every corner is scaled by the same factor.
 */
export function fitRadii(
  radii: Radii,
  size: { readonly width: number; readonly height: number },
): Radii {
  const tl = Math.max(0, radii[0]);
  const tr = Math.max(0, radii[1]);
  const br = Math.max(0, radii[2]);
  const bl = Math.max(0, radii[3]);
  const w = size.width;
  const h = size.height;
  let factor = 1;
  const top = tl + tr;
  if (top > w) factor = Math.min(factor, top > 0 ? w / top : 0);
  const right = tr + br;
  if (right > h) factor = Math.min(factor, right > 0 ? h / right : 0);
  const bottom = br + bl;
  if (bottom > w) factor = Math.min(factor, bottom > 0 ? w / bottom : 0);
  const left = bl + tl;
  if (left > h) factor = Math.min(factor, left > 0 ? h / left : 0);
  return factor < 1 ? [tl * factor, tr * factor, br * factor, bl * factor] : [tl, tr, br, bl];
}

export const scaleRadii = (radii: Radii, factor: number): Radii => [
  radii[0] * factor,
  radii[1] * factor,
  radii[2] * factor,
  radii[3] * factor,
];

/** How a shape's corners are given: fully round ends, one radius, or each corner. */
export type RadiusSpec = "capsule" | number | Radii;

export function resolveRadii(
  spec: RadiusSpec,
  size: { readonly width: number; readonly height: number },
): Radii {
  if (spec === "capsule") return capsuleRadii(size);
  if (typeof spec === "number") {
    const r = Math.max(0, spec);
    const sum = r + r;
    let factor = 1;
    if (sum > size.width) factor = Math.min(factor, sum > 0 ? size.width / sum : 0);
    if (sum > size.height) factor = Math.min(factor, sum > 0 ? size.height / sum : 0);
    const fitted = factor < 1 ? r * factor : r;
    return [fitted, fitted, fitted, fitted];
  }
  return fitRadii(spec, size);
}

/**
 * Corners for a shape nested in a container, concentric with the container's corners. Each
 * corner of `inner` (a rect in the container's px) takes the container's radius at that corner
 * less how far it sits from it (the larger of its distances to the corner's two edges), so the
 * two curves run parallel. Away from the container's corners that is less than `own`, which it
 * keeps: a row in the middle of a menu has its own radius, the first row's top corners follow
 * the menu's. A side never holds more curve than its length: the corner beside a following one gives way.
 */
export function concentricRadii(
  inner: Rect,
  container: { readonly width: number; readonly height: number },
  containerRadii: Radii,
  own: Radii,
): Radii {
  const left = inner.x;
  const top = inner.y;
  const right = container.width - inner.x - inner.width;
  const bottom = container.height - inner.y - inner.height;
  const f0 = Math.max(0, containerRadii[0] - Math.max(top, left, 0));
  const f1 = Math.max(0, containerRadii[1] - Math.max(top, right, 0));
  const f2 = Math.max(0, containerRadii[2] - Math.max(bottom, right, 0));
  const f3 = Math.max(0, containerRadii[3] - Math.max(bottom, left, 0));
  const o0 = own[0];
  const o1 = own[1];
  const o2 = own[2];
  const o3 = own[3];
  let r0 = Math.max(f0, o0);
  let r1 = Math.max(f1, o1);
  let r2 = Math.max(f2, o2);
  let r3 = Math.max(f3, o3);
  const w = inner.width;
  const h = inner.height;
  // A side can't hold more curve than its length. A corner following the container keeps its
  // curve and the corner beside it gives way; two following corners share the side.
  if (r0 + r3 > h) {
    const fa = f0 >= r0 && r0 > o0;
    const fb = f3 >= r3 && r3 > o3;
    if (fa && !fb) r3 = Math.max(0, h - Math.min(r0, h));
    else if (fb && !fa) r0 = Math.max(0, h - Math.min(r3, h));
    else {
      const k = h / (r0 + r3);
      r0 *= k;
      r3 *= k;
    }
    r0 = Math.min(r0, h);
    r3 = Math.min(r3, h);
  }
  if (r1 + r2 > h) {
    const fa = f1 >= r1 && r1 > o1;
    const fb = f2 >= r2 && r2 > o2;
    if (fa && !fb) r2 = Math.max(0, h - Math.min(r1, h));
    else if (fb && !fa) r1 = Math.max(0, h - Math.min(r2, h));
    else {
      const k = h / (r1 + r2);
      r1 *= k;
      r2 *= k;
    }
    r1 = Math.min(r1, h);
    r2 = Math.min(r2, h);
  }
  if (r0 + r1 > w) {
    const fa = f0 >= r0 && r0 > o0;
    const fb = f1 >= r1 && r1 > o1;
    if (fa && !fb) r1 = Math.max(0, w - Math.min(r0, w));
    else if (fb && !fa) r0 = Math.max(0, w - Math.min(r1, w));
    else {
      const k = w / (r0 + r1);
      r0 *= k;
      r1 *= k;
    }
    r0 = Math.min(r0, w);
    r1 = Math.min(r1, w);
  }
  if (r3 + r2 > w) {
    const fa = f3 >= r3 && r3 > o3;
    const fb = f2 >= r2 && r2 > o2;
    if (fa && !fb) r2 = Math.max(0, w - Math.min(r3, w));
    else if (fb && !fa) r3 = Math.max(0, w - Math.min(r2, w));
    else {
      const k = w / (r3 + r2);
      r3 *= k;
      r2 *= k;
    }
    r3 = Math.min(r3, w);
    r2 = Math.min(r2, w);
  }
  return [r0, r1, r2, r3];
}
