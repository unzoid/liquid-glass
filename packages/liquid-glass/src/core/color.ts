/**
 * CSS colors as straight (not premultiplied) RGBA in 0..1.
 *
 * Computed styles almost always serialise colors as `rgb()`/`rgba()`, so those, hex and
 * `transparent` are parsed directly. Anything else (named colors, `hsl()`, `oklch()`,
 * `color(display-p3 ...)`, `color-mix()`) goes through a 1×1 canvas, which converts it to sRGB
 * exactly as the browser paints it. Results are cached by the exact string.
 */

import type { Rgba } from "../protocol";

export const TRANSPARENT: Rgba = [0, 0, 0, 0];

const cache = new Map<string, Rgba | null>();
const CACHE_LIMIT = 4096;

const RGB =
  /^rgba?\(\s*([-+\d.e]+%?)[\s,]+([-+\d.e]+%?)[\s,]+([-+\d.e]+%?)(?:\s*[,/]\s*([-+\d.e]+%?))?\s*\)$/i;
const HEX = /^#([\da-f]{3,8})$/i;
const SRGB =
  /^color\(srgb\s+([-+\d.e]+%?)\s+([-+\d.e]+%?)\s+([-+\d.e]+%?)(?:\s*\/\s*([-+\d.e]+%?))?\s*\)$/i;
const HSL =
  /^hsla?\(\s*([-+\d.e]+(?:deg|rad|grad|turn)?)[\s,]+([-+\d.e]+%?)[\s,]+([-+\d.e]+%?)(?:\s*[,/]\s*([-+\d.e]+%?))?\s*\)$/i;
const OKLAB =
  /^oklab\(\s*([-+\d.e]+%?)\s+([-+\d.e]+%?)\s+([-+\d.e]+%?)(?:\s*\/\s*([-+\d.e]+%?))?\s*\)$/i;
const OKLCH =
  /^oklch\(\s*([-+\d.e]+%?)\s+([-+\d.e]+%?)\s+([-+\d.e]+(?:deg|rad|grad|turn)?)(?:\s*\/\s*([-+\d.e]+%?))?\s*\)$/i;
const PCT_END = /^(.*\S)\s+([-+\d.e]+)%$/;
const PCT_START = /^([-+\d.e]+)%\s+(\S.*)$/;

const NAMED = new Map<string, Rgba>([
  ["transparent", TRANSPARENT],
  ["black", [0, 0, 0, 1]],
  ["white", [1, 1, 1, 1]],
  ["red", [1, 0, 0, 1]],
  ["green", [0, 128 / 255, 0, 1]],
  ["blue", [0, 0, 1, 1]],
  ["gray", [128 / 255, 128 / 255, 128 / 255, 1]],
  ["grey", [128 / 255, 128 / 255, 128 / 255, 1]],
  ["silver", [192 / 255, 192 / 255, 192 / 255, 1]],
  ["navy", [0, 0, 128 / 255, 1]],
  ["maroon", [128 / 255, 0, 0, 1]],
  ["purple", [128 / 255, 0, 128 / 255, 1]],
  ["fuchsia", [1, 0, 1, 1]],
  ["magenta", [1, 0, 1, 1]],
  ["lime", [0, 1, 0, 1]],
  ["olive", [128 / 255, 128 / 255, 0, 1]],
  ["yellow", [1, 1, 0, 1]],
  ["teal", [0, 128 / 255, 128 / 255, 1]],
  ["aqua", [0, 1, 1, 1]],
  ["cyan", [0, 1, 1, 1]],
  ["orange", [1, 165 / 255, 0, 1]],
  ["rebeccapurple", [102 / 255, 51 / 255, 153 / 255, 1]],
]);

const clamp01 = (value: number): number => (value <= 0 ? 0 : value >= 1 ? 1 : value);

const toLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const fromLinear = (c: number): number =>
  c <= 0.0031308 ? c * 12.92 : 1.055 * Math.max(0, c) ** (1 / 2.4) - 0.055;

/** Parse a CSS angle into degrees. */
function angleDeg(text: string): number {
  const lower = text.toLowerCase();
  const n = Number.parseFloat(lower);
  if (lower.endsWith("turn")) return n * 360;
  if (lower.endsWith("grad")) return n * 0.9;
  if (lower.endsWith("rad")) return (n * 180) / Math.PI;
  return n;
}

function oklabToSrgb(L: number, a: number, b: number, alpha: number): Rgba | undefined {
  if (!Number.isFinite(L) || !Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(alpha))
    return undefined;
  const lc = clamp01(L);
  const lp = lc + 0.3963377774 * a + 0.2158037573 * b;
  const mp = lc - 0.1055613458 * a - 0.0638541728 * b;
  const sp = lc - 0.0894841775 * a - 1.291485548 * b;
  const l3 = lp * lp * lp;
  const m3 = mp * mp * mp;
  const s3 = sp * sp * sp;
  const lr = 4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3;
  const lg = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3;
  const lb = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3;
  // Defer out-of-gamut colors to the canvas so gamut mapping matches the browser exactly.
  if (lr < -1e-5 || lr > 1 + 1e-5 || lg < -1e-5 || lg > 1 + 1e-5 || lb < -1e-5 || lb > 1 + 1e-5)
    return undefined;
  return [
    clamp01(fromLinear(lr)),
    clamp01(fromLinear(lg)),
    clamp01(fromLinear(lb)),
    clamp01(alpha),
  ];
}

function srgbToOklab(c: Rgba): [number, number, number] {
  const lr = toLinear(c[0]);
  const lg = toLinear(c[1]);
  const lb = toLinear(c[2]);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function parseColorMix(css: string): Rgba | undefined {
  if (!css.endsWith(")")) return undefined;
  const open = css.indexOf("(");
  if (open < 0) return undefined;
  const inner = css.slice(open + 1, -1);
  // Split top-level comma-separated arguments: [space, arg1, arg2].
  let depth = 0;
  let comma1 = -1;
  let comma2 = -1;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner.charCodeAt(i);
    if (ch === 40) depth += 1;
    else if (ch === 41) depth -= 1;
    else if (ch === 44 && depth === 0) {
      if (comma1 < 0) comma1 = i;
      else if (comma2 < 0) comma2 = i;
      else return undefined;
    }
  }
  if (comma1 < 0 || comma2 < 0) return undefined;
  const space = inner.slice(0, comma1).trim().toLowerCase().replace(/\s+/g, " ");
  if (space !== "in srgb" && space !== "in oklab") return undefined;
  const parseArg = (raw: string): { color: Rgba; pct: number | null } | undefined => {
    const trimmed = raw.trim();
    const end = PCT_END.exec(trimmed);
    if (end) {
      const color = parseFast(end[1]!.trim());
      const pct = Number.parseFloat(end[2]!) / 100;
      if (!color || !Number.isFinite(pct) || pct < 0 || pct > 1) return undefined;
      return { color, pct };
    }
    const start = PCT_START.exec(trimmed);
    if (start) {
      const pct = Number.parseFloat(start[1]!) / 100;
      const color = parseFast(start[2]!.trim());
      if (!color || !Number.isFinite(pct) || pct < 0 || pct > 1) return undefined;
      return { color, pct };
    }
    const color = parseFast(trimmed);
    return color ? { color, pct: null } : undefined;
  };
  const a1 = parseArg(inner.slice(comma1 + 1, comma2));
  const a2 = parseArg(inner.slice(comma2 + 1));
  if (!a1 || !a2) return undefined;
  let p1 = a1.pct;
  let p2 = a2.pct;
  if (p1 === null && p2 === null) {
    p1 = 0.5;
    p2 = 0.5;
  } else if (p1 === null) {
    p1 = 1 - p2!;
  } else if (p2 === null) {
    p2 = 1 - p1;
  }
  const sum = p1 + p2!;
  if (sum <= 0) return undefined;
  const alphaMult = sum < 1 ? sum : 1;
  const w1 = p1 / sum;
  const w2 = p2! / sum;
  const c1 = a1.color;
  const c2 = a2.color;
  const al1 = c1[3];
  const al2 = c2[3];
  const aMix = al1 * w1 + al2 * w2;
  if (aMix <= 0) return TRANSPARENT;
  const outAlpha = clamp01(aMix * alphaMult);
  if (space === "in srgb") {
    return [
      clamp01((c1[0] * al1 * w1 + c2[0] * al2 * w2) / aMix),
      clamp01((c1[1] * al1 * w1 + c2[1] * al2 * w2) / aMix),
      clamp01((c1[2] * al1 * w1 + c2[2] * al2 * w2) / aMix),
      outAlpha,
    ];
  }
  const o1 = srgbToOklab(c1);
  const o2 = srgbToOklab(c2);
  const L = (o1[0] * al1 * w1 + o2[0] * al2 * w2) / aMix;
  const A = (o1[1] * al1 * w1 + o2[1] * al2 * w2) / aMix;
  const B = (o1[2] * al1 * w1 + o2[2] * al2 * w2) / aMix;
  return oklabToSrgb(L, A, B, outAlpha);
}

/** A channel of `rgb()`: 0..255 or a percentage. */
const channel = (text: string): number =>
  text.endsWith("%") ? Number.parseFloat(text) / 100 : Number.parseFloat(text) / 255;

/** An alpha or `color(srgb)` channel: 0..1 or a percentage. */
const unit = (text: string | undefined): number =>
  text === undefined
    ? 1
    : text.endsWith("%")
      ? Number.parseFloat(text) / 100
      : Number.parseFloat(text);

function hexNibble(code: number): number {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  return code - 87;
}

function parseHex(hex: string): Rgba | null {
  const len = hex.length;
  if (len === 3 || len === 4) {
    const r = hexNibble(hex.charCodeAt(0));
    const g = hexNibble(hex.charCodeAt(1));
    const b = hexNibble(hex.charCodeAt(2));
    const a = len === 4 ? (hexNibble(hex.charCodeAt(3)) * 17) / 255 : 1;
    return [(r * 17) / 255, (g * 17) / 255, (b * 17) / 255, a];
  }
  if (len === 6 || len === 8) {
    const r = (hexNibble(hex.charCodeAt(0)) << 4) | hexNibble(hex.charCodeAt(1));
    const g = (hexNibble(hex.charCodeAt(2)) << 4) | hexNibble(hex.charCodeAt(3));
    const b = (hexNibble(hex.charCodeAt(4)) << 4) | hexNibble(hex.charCodeAt(5));
    const a =
      len === 8 ? ((hexNibble(hex.charCodeAt(6)) << 4) | hexNibble(hex.charCodeAt(7))) / 255 : 1;
    return [r / 255, g / 255, b / 255, a];
  }
  return null;
}

function finiteRgba(r: number, g: number, b: number, a: number): Rgba | null {
  return Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) && Number.isFinite(a)
    ? [clamp01(r), clamp01(g), clamp01(b), clamp01(a)]
    : null;
}

function parseFast(css: string): Rgba | null | undefined {
  if (css === "transparent" || css === "rgba(0, 0, 0, 0)") return TRANSPARENT;
  const first = css.charCodeAt(0);
  if (first === 35 /* # */) {
    const hex = HEX.exec(css);
    return hex ? parseHex(hex[1] ?? "") : undefined;
  }
  const paren = css.indexOf("(");
  if (paren < 0) return NAMED.get(css.toLowerCase());
  const rgb = RGB.exec(css);
  if (rgb)
    return finiteRgba(
      channel(rgb[1] ?? ""),
      channel(rgb[2] ?? ""),
      channel(rgb[3] ?? ""),
      unit(rgb[4]),
    );
  const srgb = SRGB.exec(css);
  if (srgb) return finiteRgba(unit(srgb[1]), unit(srgb[2]), unit(srgb[3]), unit(srgb[4]));
  if (first === 104 /* h */ || first === 72 /* H */) {
    const hsl = HSL.exec(css);
    if (hsl) {
      const hDeg = angleDeg(hsl[1] ?? "");
      const s = Number.parseFloat(hsl[2] ?? "") / 100;
      const l = Number.parseFloat(hsl[3] ?? "") / 100;
      const a = unit(hsl[4]);
      if (
        !Number.isFinite(hDeg) ||
        !Number.isFinite(s) ||
        !Number.isFinite(l) ||
        !Number.isFinite(a)
      )
        return null;
      const sat = clamp01(s);
      const lig = clamp01(l);
      const h = ((hDeg % 360) + 360) % 360;
      const c = (1 - Math.abs(2 * lig - 1)) * sat;
      const hp = h / 60;
      const x = c * (1 - Math.abs((hp % 2) - 1));
      const m = lig - c / 2;
      let r = 0;
      let g = 0;
      let b = 0;
      if (hp < 1) {
        r = c;
        g = x;
      } else if (hp < 2) {
        r = x;
        g = c;
      } else if (hp < 3) {
        g = c;
        b = x;
      } else if (hp < 4) {
        g = x;
        b = c;
      } else if (hp < 5) {
        r = x;
        b = c;
      } else {
        r = c;
        b = x;
      }
      return [clamp01(r + m), clamp01(g + m), clamp01(b + m), clamp01(a)];
    }
  } else if (first === 111 /* o */ || first === 79 /* O */) {
    const lab = OKLAB.exec(css);
    if (lab) {
      const L = unit(lab[1]);
      const aRaw = lab[2] ?? "";
      const bRaw = lab[3] ?? "";
      const a = aRaw.endsWith("%")
        ? (Number.parseFloat(aRaw) / 100) * 0.4
        : Number.parseFloat(aRaw);
      const b = bRaw.endsWith("%")
        ? (Number.parseFloat(bRaw) / 100) * 0.4
        : Number.parseFloat(bRaw);
      return oklabToSrgb(L, a, b, unit(lab[4]));
    }
    const lch = OKLCH.exec(css);
    if (lch) {
      const L = unit(lch[1]);
      const cRaw = lch[2] ?? "";
      const C = Math.max(
        0,
        cRaw.endsWith("%") ? (Number.parseFloat(cRaw) / 100) * 0.4 : Number.parseFloat(cRaw),
      );
      const hRad = (angleDeg(lch[3] ?? "") * Math.PI) / 180;
      return oklabToSrgb(L, C * Math.cos(hRad), C * Math.sin(hRad), unit(lch[4]));
    }
  } else if (
    (first === 99 /* c */ || first === 67) /* C */ &&
    css.slice(0, paren).toLowerCase() === "color-mix"
  ) {
    return parseColorMix(css);
  }
  return undefined;
}

let probe: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null | undefined;

function probeContext(): CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null {
  if (probe !== undefined) return probe;
  if (typeof OffscreenCanvas !== "undefined") {
    probe = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
  } else if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    probe = canvas.getContext("2d", { willReadFrequently: true });
  } else {
    probe = null;
  }
  return probe;
}

/**
 * Resolve a color through the canvas: an invalid string leaves `fillStyle` unchanged, so it is
 * set twice from two different sentinels to tell "invalid" from "happens to equal the sentinel".
 */
function parseWithCanvas(css: string): Rgba | null {
  const context = probeContext();
  if (!context) return null;
  context.fillStyle = "#000";
  context.fillStyle = css;
  const first = context.fillStyle;
  context.fillStyle = "#fff";
  context.fillStyle = css;
  if (context.fillStyle !== first) return null;
  // The canvas serialises opaque sRGB colors as hex and the rest as rgba(); both parse fast.
  // Wide-gamut colors may serialise as color(...) in some engines: paint and read one pixel.
  const fast = typeof first === "string" ? parseFast(first) : undefined;
  if (fast !== undefined) return fast;
  context.clearRect(0, 0, 1, 1);
  context.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0, a = 0] = context.getImageData(0, 0, 1, 1).data;
  if (a === 0) return TRANSPARENT;
  // getImageData is premultiplied-then-unpremultiplied by the engine; it returns straight bytes.
  return [r / 255, g / 255, b / 255, a / 255];
}

/** Parse any CSS color to straight sRGB RGBA in 0..1, or null if it is not a color. */
export function parseColor(css: string): Rgba | null {
  const text = css.trim();
  const cached = cache.get(text);
  if (cached !== undefined) return cached;
  const fast = parseFast(text);
  const color = fast !== undefined ? fast : parseWithCanvas(text);
  if (cache.size >= CACHE_LIMIT) cache.clear();
  cache.set(text, color);
  return color;
}

/** Serialise for a canvas `fillStyle`. */
export function cssRgba(color: Rgba): string {
  const byte = (value: number) => Math.round(clamp01(value) * 255);
  return `rgba(${byte(color[0])}, ${byte(color[1])}, ${byte(color[2])}, ${clamp01(color[3])})`;
}

/**
 * Substitute `var(--name, fallback)` in a CSS value with the custom properties as they compute
 * on `element`, without touching the DOM. A custom property's computed value already has its
 * own `var()`s substituted, so one pass is enough.
 */
function substituteVariables(
  value: string,
  element: Element,
  computed?: CSSStyleDeclaration,
): string {
  if (!value.includes("var(")) return value;
  const style = computed ?? getComputedStyle(element);
  let out = "";
  let at = 0;
  while (at < value.length) {
    const start = value.indexOf("var(", at);
    if (start < 0) {
      out += value.slice(at);
      break;
    }
    out += value.slice(at, start);
    // Find the matching parenthesis; a fallback may hold parentheses (and vars) of its own.
    let depth = 0;
    let end = start + 3;
    for (; end < value.length; end += 1) {
      if (value[end] === "(") depth += 1;
      else if (value[end] === ")" && (depth -= 1) === 0) break;
    }
    const inner = value.slice(start + 4, end);
    const comma = inner.indexOf(",");
    const name = (comma < 0 ? inner : inner.slice(0, comma)).trim();
    const own = style.getPropertyValue(name).trim();
    out +=
      own || (comma < 0 ? "" : substituteVariables(inner.slice(comma + 1).trim(), element, style));
    at = end + 1;
  }
  return out;
}

/** A CSS color as it applies on `element`: `var()`s resolved there, then parsed. */
export function resolveColor(
  value: string,
  element: Element,
  computed?: CSSStyleDeclaration,
): Rgba | null {
  return parseColor(substituteVariables(value, element, computed));
}
