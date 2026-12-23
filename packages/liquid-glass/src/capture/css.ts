/**
 * Small parsers for computed CSS values. Computed values are already resolved (lengths in px,
 * colors as rgb() or the authored color space), so these only split and convert.
 */

import { parseColor } from "../core/color";
import type { BoxShadow, Radii, Rect } from "../protocol";

export const ZERO_RADII: Radii = [0, 0, 0, 0];
export const ZERO_BORDERS: readonly [number, number, number, number] = [0, 0, 0, 0];
export const EMPTY_SHADOWS: readonly BoxShadow[] = [];
const EMPTY_TEXT_SHADOWS: readonly [number, number, number, string][] = [];

export const px = (value: string): number => {
  if (value === "0px" || value === "") return 0;
  const number = Number.parseFloat(value);
  return Number.isFinite(number) ? number : 0;
};

/** Split on a separator that is not inside parentheses or quotes. */
export function splitTop(text: string, separator: "," | " " | "/"): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote) {
      if (char === quote) quote = "";
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    else if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    else if (
      depth === 0 &&
      (separator === " " ? char === " " || char === "\n" || char === "\t" : char === separator)
    ) {
      const part = text.slice(start, index).trim();
      if (part) parts.push(part);
      start = index + 1;
    }
  }
  const last = text.slice(start).trim();
  if (last) parts.push(last);
  return parts;
}

const LENGTH = /^(-?[\d.]+(?:e-?\d+)?)(px|%)?$/i;

/** A length or percentage against `basis`; `calc()` and other units resolve to null. */
export function lengthOf(token: string, basis: number): number | null {
  if (token === "0px" || token === "0" || token === "0%") return 0;
  if (token === "100%") return basis;
  if (token === "50%") return basis * 0.5;
  const match = LENGTH.exec(token);
  if (!match) return null;
  const value = Number.parseFloat(match[1] ?? "");
  if (!Number.isFinite(value)) return null;
  return match[2] === "%" ? (value / 100) * basis : value;
}

/** One computed corner radius ("8px", "50%", "10px 20px") along an axis. */
function cornerX(value: string, width: number): number {
  if (value === "0px" || value === "") return 0;
  const space = value.indexOf(" ");
  const h = space < 0 ? value : value.slice(0, space);
  return Math.max(0, lengthOf(h, width) ?? px(h));
}

function cornerY(value: string, height: number): number {
  if (value === "0px" || value === "") return 0;
  const space = value.indexOf(" ");
  const v = space < 0 ? value : value.slice(space + 1);
  return Math.max(0, lengthOf(v, height) ?? px(v));
}

/**
 * Per-corner radii of a box, scaled down together when adjacent corners overlap, as CSS does.
 * Elliptical corners become circular with the smaller radius. `width`/`height` are in the same
 * (layout) units as the computed values; the result is multiplied by `zoom`.
 */
export function radiiOf(
  style: CSSStyleDeclaration,
  width: number,
  height: number,
  zoom: number,
): Radii {
  const tl = style.borderTopLeftRadius;
  const tr = style.borderTopRightRadius;
  const br = style.borderBottomRightRadius;
  const bl = style.borderBottomLeftRadius;
  if (tl === "0px" && tr === "0px" && br === "0px" && bl === "0px") return ZERO_RADII;
  if (tl === tr && tr === br && br === bl) {
    const rx = cornerX(tl, width);
    const ry = cornerY(tl, height);
    let f = 1;
    const sumX = rx + rx;
    if (sumX > width && sumX > 0) f = Math.min(f, width / sumX);
    const sumY = ry + ry;
    if (sumY > height && sumY > 0) f = Math.min(f, height / sumY);
    const r = Math.min(rx, ry) * f * zoom;
    return [r, r, r, r];
  }
  const ax = cornerX(tl, width);
  const ay = cornerY(tl, height);
  const bx = cornerX(tr, width);
  const by = cornerY(tr, height);
  const cx = cornerX(br, width);
  const cy = cornerY(br, height);
  const dx = cornerX(bl, width);
  const dy = cornerY(bl, height);
  let f = 1;
  const topSum = ax + bx;
  if (topSum > width && topSum > 0) f = Math.min(f, width / topSum);
  const bottomSum = dx + cx;
  if (bottomSum > width && bottomSum > 0) f = Math.min(f, width / bottomSum);
  const leftSum = ay + dy;
  if (leftSum > height && leftSum > 0) f = Math.min(f, height / leftSum);
  const rightSum = by + cy;
  if (rightSum > height && rightSum > 0) f = Math.min(f, height / rightSum);
  const scale = f * zoom;
  return [
    Math.min(ax, ay) * scale,
    Math.min(bx, by) * scale,
    Math.min(cx, cy) * scale,
    Math.min(dx, dy) * scale,
  ];
}

/** Radii of a box inset by `top/right/bottom/left` (padding box from border box, and so on). */
export function insetRadii(
  radii: Radii,
  top: number,
  right: number,
  bottom: number,
  left: number,
): Radii {
  if (radii === ZERO_RADII || (top === 0 && right === 0 && bottom === 0 && left === 0))
    return radii;
  return [
    Math.max(0, radii[0] - Math.max(top, left)),
    Math.max(0, radii[1] - Math.max(top, right)),
    Math.max(0, radii[2] - Math.max(bottom, right)),
    Math.max(0, radii[3] - Math.max(bottom, left)),
  ];
}

export function insetRect(
  rect: Rect,
  top: number,
  right: number,
  bottom: number,
  left: number,
): Rect {
  if (top === 0 && right === 0 && bottom === 0 && left === 0 && rect.width >= 0 && rect.height >= 0)
    return rect;
  return {
    x: rect.x + left,
    y: rect.y + top,
    width: Math.max(0, rect.width - left - right),
    height: Math.max(0, rect.height - top - bottom),
  };
}

const LENGTH_ONLY = /^-?[\d.]+(?:e-?\d+)?(px)?$/i;
const isLength = (token: string) => LENGTH_ONLY.test(token);

const SHADOW_CACHE_LIMIT = 512;
const shadowCache = new Map<string, readonly BoxShadow[]>();
const textShadowCache = new Map<string, readonly [number, number, number, string][]>();

/** Outer box shadows; `inset` shadows and invisible ones are dropped. */
export function shadowsOf(value: string, zoom: number): readonly BoxShadow[] {
  if (value === "none" || value === "") return EMPTY_SHADOWS;
  let base = shadowCache.get(value);
  if (base === undefined) {
    const parsed: BoxShadow[] = [];
    for (const layer of splitTop(value, ",")) {
      const tokens = splitTop(layer, " ");
      if (tokens.includes("inset")) continue;
      const lengths: number[] = [];
      let colorText = "";
      for (const token of tokens) {
        if (isLength(token)) lengths.push(px(token));
        else colorText = colorText ? `${colorText} ${token}` : token;
      }
      const color = parseColor(colorText || "currentcolor");
      if (!color || color[3] <= 0 || lengths.length < 2) continue;
      parsed.push({
        x: lengths[0] ?? 0,
        y: lengths[1] ?? 0,
        blur: Math.max(0, lengths[2] ?? 0),
        spread: lengths[3] ?? 0,
        color,
      });
    }
    base = parsed.length ? parsed : EMPTY_SHADOWS;
    if (shadowCache.size >= SHADOW_CACHE_LIMIT) {
      const oldest = shadowCache.keys().next().value;
      if (oldest !== undefined) shadowCache.delete(oldest);
    }
    shadowCache.set(value, base);
  }
  if (zoom === 1 || base.length === 0) return base;
  const scaled: BoxShadow[] = [];
  for (let i = 0; i < base.length; i += 1) {
    const s = base[i]!;
    scaled.push({
      x: s.x * zoom,
      y: s.y * zoom,
      blur: Math.max(0, s.blur * zoom),
      spread: s.spread * zoom,
      color: s.color,
    });
  }
  return scaled;
}

/** Text shadows for the canvas: [x, y, blur, color], first painted on top. */
export function textShadowsOf(value: string): readonly [number, number, number, string][] {
  if (value === "none" || value === "") return EMPTY_TEXT_SHADOWS;
  const cached = textShadowCache.get(value);
  if (cached !== undefined) return cached;
  const out: [number, number, number, string][] = [];
  for (const layer of splitTop(value, ",")) {
    const lengths: number[] = [];
    let color = "";
    for (const token of splitTop(layer, " ")) {
      if (isLength(token)) lengths.push(px(token));
      else color = color ? `${color} ${token}` : token;
    }
    const parsed = parseColor(color || "currentcolor");
    if (!parsed || parsed[3] <= 0) continue;
    out.push([lengths[0] ?? 0, lengths[1] ?? 0, Math.max(0, lengths[2] ?? 0), color]);
    if (out.length === 4) break;
  }
  const result = out.length ? out : EMPTY_TEXT_SHADOWS;
  if (textShadowCache.size >= SHADOW_CACHE_LIMIT) {
    const oldest = textShadowCache.keys().next().value;
    if (oldest !== undefined) textShadowCache.delete(oldest);
  }
  textShadowCache.set(value, result);
  return result;
}

const MATRIX = /^matrix\(([^,]+),\s*([^,]+),\s*([^,]+),\s*([^,]+),/;
const MATRIX3D = /^matrix3d\(([^,]+),\s*([^,]+),\s*([^,]+),\s*[^,]+,\s*([^,]+),\s*([^,]+),/;

/**
 * The scale an element applies to its own box and descendants: `transform`, the individual
 * `scale` property and `zoom`. Rotation and skew are ignored; the scale is the length of the
 * transformed x axis, which is right for rotations and close for mild skews.
 */
export function scaleOf(transform: string, scale: string, zoom: string): number {
  let factor = 1;
  if (transform !== "none") {
    const m2 = MATRIX.exec(transform);
    if (m2) factor = Math.hypot(Number(m2[1]), Number(m2[2])) || 1;
    else {
      const m3 = MATRIX3D.exec(transform);
      if (m3) factor = Math.hypot(Number(m3[1]), Number(m3[2])) || 1;
    }
  }
  if (scale !== "none" && scale !== "") {
    const first = Number.parseFloat(scale);
    if (Number.isFinite(first) && first > 0)
      factor *= scale.trim().split(/\s+/)[0]?.endsWith("%") ? first / 100 : first;
  }
  if (zoom && zoom !== "1" && zoom !== "normal") {
    const z = Number.parseFloat(zoom);
    if (Number.isFinite(z) && z > 0) factor *= zoom.endsWith("%") ? z / 100 : z;
  }
  return factor;
}

export const rectEqual = (a: Rect, b: Rect, epsilon = 0.01): boolean =>
  Math.abs(a.x - b.x) < epsilon &&
  Math.abs(a.y - b.y) < epsilon &&
  Math.abs(a.width - b.width) < epsilon &&
  Math.abs(a.height - b.height) < epsilon;

export const intersects = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

export const contains = (outer: Rect, inner: Rect): boolean =>
  inner.x >= outer.x &&
  inner.y >= outer.y &&
  inner.x + inner.width <= outer.x + outer.width &&
  inner.y + inner.height <= outer.y + outer.height;

export const expand = (r: Rect, dx: number, dy: number): Rect => ({
  x: r.x - dx,
  y: r.y - dy,
  width: r.width + dx * 2,
  height: r.height + dy * 2,
});

export const shift = (r: Rect, dx: number, dy: number): Rect => ({
  x: r.x + dx,
  y: r.y + dy,
  width: r.width,
  height: r.height,
});
