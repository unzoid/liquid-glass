/**
 * Reading a surface's box from the DOM, and the placeholder canvas it is drawn into.
 */

import type { Radii, Rect, Shape } from "../protocol";
import { backdropMargin } from "../core/backdrop";
import { fitRadii } from "../core/geometry";

/** One CSS corner radius ("12px", "50%", "12px 8px") as a single circular radius. */
function cornerRadius(value: string, width: number, height: number): number {
  const trimmed = value.trim();
  if (!trimmed || trimmed === "0px" || trimmed === "0") return 0;
  // Common single-value computed radius (e.g. "12px", "999px", "50%"): avoid regex split.
  if (trimmed.indexOf(" ") < 0 && trimmed.indexOf("\t") < 0) {
    const number = parseFloat(trimmed);
    if (!Number.isFinite(number)) return 0;
    return trimmed.endsWith("%") ? (number / 100) * Math.min(width, height) : number;
  }
  const parts = trimmed.split(/\s+/);
  const p0 = parts[0];
  const n0 = p0 ? parseFloat(p0) : 0;
  const horizontal = Number.isFinite(n0) ? (p0?.endsWith("%") ? (n0 / 100) * width : n0) : 0;
  const p1 = parts[1];
  const n1 = p1 ? parseFloat(p1) : 0;
  const vertical = Number.isFinite(n1) ? (p1?.endsWith("%") ? (n1 / 100) * height : n1) : 0;
  // Glass corners are circular: an elliptical corner becomes its smaller radius.
  return Math.min(horizontal, vertical);
}

/** The element's computed corner radii, fitted to its size the way CSS does. */
export function computedRadii(style: CSSStyleDeclaration, width: number, height: number): Radii {
  return fitRadii(
    [
      cornerRadius(style.borderTopLeftRadius, width, height),
      cornerRadius(style.borderTopRightRadius, width, height),
      cornerRadius(style.borderBottomRightRadius, width, height),
      cornerRadius(style.borderBottomLeftRadius, width, height),
    ],
    { width, height },
  );
}

/**
 * Whether a surface with a non-zero layout box is painted by the browser. Hidden subtrees
 * (`visibility: hidden`, `content-visibility: hidden`) keep non-zero `offsetWidth`/`offsetHeight`,
 * so layout size alone would leave surfaces in inactive kept tabs drawing behind visible glass.
 */
export function isSurfaceVisible(
  element: { checkVisibility?: HTMLElement["checkVisibility"] },
  style: Pick<CSSStyleDeclaration, "visibility" | "contentVisibility">,
): boolean {
  if (style.visibility !== "visible" || style.contentVisibility === "hidden") return false;
  if (
    typeof element.checkVisibility === "function" &&
    !element.checkVisibility({ visibilityProperty: true, contentVisibilityAuto: true })
  )
    return false;
  return true;
}

/** Live computed styles (CSSOM keeps them current), so each element's is fetched once. */
const liveStyles = new WeakMap<Element, CSSStyleDeclaration>();

function liveStyle(element: Element): CSSStyleDeclaration {
  let style = liveStyles.get(element);
  if (!style) {
    style = getComputedStyle(element);
    liveStyles.set(element, style);
  }
  return style;
}

const opacityOf = (style: CSSStyleDeclaration): number => {
  const raw = style.opacity;
  if (raw === "1" || raw === "") return 1;
  if (raw === "0") return 0;
  const own = parseFloat(raw);
  return Number.isFinite(own) ? own : 1;
};

/** Scratch ancestor chain for `opacityProduct`, always cleared before returning. */
const opacityChain: Element[] = [];

/**
 * The product of the opacity of an element and all its ancestors. `style` is the element's own
 * computed style when the caller already has it.
 */
export function opacityProduct(
  element: Element,
  cache: Map<Element, number>,
  style?: CSSStyleDeclaration,
): number {
  const known = cache.get(element);
  if (known !== undefined) return known;
  // Most surfaces share their parent with one measured before them.
  const parent = element.parentElement;
  const above = parent ? cache.get(parent) : 1;
  if (above !== undefined) {
    const product = above * opacityOf(style ?? liveStyle(element));
    cache.set(element, product);
    return product;
  }
  const chain = opacityChain;
  chain.length = 0;
  let product = 1;
  for (let node: Element | null = element; node; node = node.parentElement) {
    const cached = cache.get(node);
    if (cached !== undefined) {
      product = cached;
      break;
    }
    chain.push(node);
  }
  // Fill the cache from the top down so siblings share their ancestors' work.
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const node = chain[i]!;
    product *= opacityOf(i === 0 && style ? style : liveStyle(node));
    cache.set(node, product);
  }
  chain.length = 0;
  return product;
}

/** The placeholder canvas a surface is drawn into, not in the page yet. */
export function createSurfaceCanvas(doc: Document): HTMLCanvasElement {
  const canvas = doc.createElement("canvas");
  // Avoid a default 300×150 box before placement. The first worker copy resizes
  // this placeholder, which lets the page tell when that copy has reached it.
  canvas.width = canvas.height = 1;
  canvas.setAttribute("data-lg-canvas", "");
  canvas.setAttribute("aria-hidden", "true");
  canvas.setAttribute("data-lg-ignore", "");
  canvas.tabIndex = -1;
  return canvas;
}

export type Bleed = readonly [top: number, right: number, bottom: number, left: number];

/**
 * Whether a surface can change anything inside the viewport: its canvas (border box and bleed)
 * or what its shapes read, with the frost's reach, meets it. Never tighter than the renderer,
 * which leaves out a surface only when both miss: this counts every shape, not only the ones
 * drawn, the largest frost cell, and a pixel more.
 */
export function reachesViewport(
  screen: Rect,
  size: { readonly width: number; readonly height: number },
  bleed: Bleed,
  shapes: readonly Shape[],
  frost: number,
  viewport: { readonly width: number; readonly height: number },
): boolean {
  const kx = (size.width > 0 ? screen.width / size.width : 1) || 1;
  const ky = (size.height > 0 ? screen.height / size.height : 1) || 1;
  const [top, right, bottom, left] = bleed;
  let x0 = -left;
  let y0 = -top;
  let x1 = size.width + right;
  let y1 = size.height + bottom;
  // The renderer rounds sigma to half a px and frosts 2.5 sigma, a cell and 2 px past the reads.
  const sigma = frost >= 0.5 ? frost + 0.5 : 0;
  const frostReach = sigma > 0 ? 2.5 * sigma + Math.max(4, sigma) + 2 : 0;
  for (const shape of shapes) {
    const rect = shape.rect;
    const margin = backdropMargin(shape) + frostReach;
    x0 = Math.min(x0, rect.x - margin);
    y0 = Math.min(y0, rect.y - margin);
    x1 = Math.max(x1, rect.x + rect.width + margin);
    y1 = Math.max(y1, rect.y + rect.height + margin);
  }
  return (
    screen.x + x0 * kx - 1 < viewport.width &&
    screen.x + x1 * kx + 1 > 0 &&
    screen.y + y0 * ky - 1 < viewport.height &&
    screen.y + y1 * ky + 1 > 0
  );
}

/**
 * Where a surface's canvas lives.
 *
 * - "child": the surface's first child, `position: absolute`, behind the surface's content
 *   (`z-index: -1` in the surface's own stacking context). The compositor moves, scales and
 *   fades it with the surface, so CSS transforms and opacity need nothing from script.
 * - "sibling": just before the surface, for surfaces that clip or scroll their content (any
 *   `overflow` but `visible`). As a child the canvas would be clipped (no shadow, square
 *   corners), add to the scroll range and scroll with the content. As the previous sibling it
 *   shares the surface's containing block and stacking level, so it sits right below it; the
 *   surface's transform and opacity are copied to it every frame.
 */
export type CanvasHost = "child" | "sibling";

/** Whether an element clips its content, which would clip a canvas inside it. */
export function clipsContent(style: CSSStyleDeclaration): boolean {
  return style.overflowX !== "visible" || style.overflowY !== "visible";
}

/** Put the canvas where its host mode says, if it isn't there already. */
export function placeCanvas(
  canvas: HTMLCanvasElement,
  element: HTMLElement,
  host: CanvasHost,
): void {
  if (host === "child") {
    if (canvas.parentNode !== element || element.firstChild !== canvas) element.prepend(canvas);
  } else if (canvas.nextSibling !== element) {
    element.before(canvas);
  }
}

/** Inline styles a sibling canvas takes over from its surface; reset when it moves back inside. */
const SIBLING_STYLES = [
  "position",
  "zIndex",
  "transform",
  "transformOrigin",
  "opacity",
  "visibility",
] as const;

export function resetSiblingStyles(canvas: HTMLCanvasElement): void {
  for (const name of SIBLING_STYLES) canvas.style[name] = "";
}

/**
 * Where the canvas goes. As a child, absolute positions are relative to the surface's padding
 * box while shapes are in its border box, so the canvas is offset by the border as well as the
 * bleed. As a sibling, it shares the surface's containing block: offsetLeft/Top place it.
 */
export function canvasGeometry(
  size: { width: number; height: number },
  border: { left: number; top: number },
  bleed: Bleed,
  host: CanvasHost,
  offset: { left: number; top: number },
): { left: number; top: number; width: number; height: number } {
  const [top, right, bottom, left] = bleed;
  const x = host === "child" ? -border.left : offset.left;
  const y = host === "child" ? -border.top : offset.top;
  return {
    left: x - left,
    top: y - top,
    width: size.width + left + right,
    height: size.height + top + bottom,
  };
}

/**
 * Which of the `boxes` a resized canvas is waiting to take (oldest first) belongs to the picture
 * it shows now, or -1 while that is still the picture of the box it has.
 *
 * A picture is told by its size. Large glass on iOS may be handed one of another size than its box
 * (see `handOver` in the renderer), which fits none of them: its frame tells it instead, as the
 * page hears which was `presented` at about the time it shows.
 */
export function deliveredBox(
  canvas: HTMLCanvasElement,
  boxes: readonly {
    readonly pixels: { readonly width: number; readonly height: number };
    readonly frame: number;
  }[],
  presented: number,
  dpr: number,
): number {
  const cw = canvas.width;
  const ch = canvas.height;
  for (let i = boxes.length - 1; i >= 0; i -= 1) {
    const pixels = boxes[i]!.pixels;
    if (Math.abs(cw - pixels.width) <= 1 && Math.abs(ch - pixels.height) <= 1) return i;
  }
  const { width, height } = canvas.style;
  if (Math.abs(cw - parseFloat(width) * dpr) <= 1 && Math.abs(ch - parseFloat(height) * dpr) <= 1)
    return -1;
  for (let i = boxes.length - 1; i >= 0; i -= 1) {
    if (boxes[i]!.frame <= presented) return i;
  }
  return -1;
}

/**
 * The CSS a sibling canvas needs to sit and move exactly like its surface: the same stacking
 * level, the surface's own opacity (its ancestors' applies to both), and every transform
 * (`transform`, `translate`, `rotate`, `scale`) folded into one, about the same origin.
 * Percentages in `translate` are of the surface's box, so they are resolved here.
 */
export function siblingStyles(
  style: CSSStyleDeclaration,
  size: { width: number; height: number },
  bleed: Bleed,
): Record<(typeof SIBLING_STYLES)[number], string> {
  const translate = style.translate;
  const rotate = style.rotate;
  const scale = style.scale;
  const rawTransform = style.transform;
  const hasTranslate = Boolean(translate && translate !== "none");
  const hasRotate = Boolean(rotate && rotate !== "none");
  const hasScale = Boolean(scale && scale !== "none");
  let transform: string;
  if (!hasTranslate && !hasRotate && !hasScale) {
    transform = rawTransform && rawTransform !== "none" ? rawTransform : "";
  } else {
    const parts: string[] = [];
    if (hasTranslate) {
      const [x = "0px", y = "0px", z = "0px"] = translate.split(/\s+/);
      const rx = x.endsWith("%") ? `${(parseFloat(x) / 100) * size.width}px` : x;
      const ry = y.endsWith("%") ? `${(parseFloat(y) / 100) * size.height}px` : y;
      parts.push(`translate3d(${rx}, ${ry}, ${z})`);
    }
    if (hasRotate) {
      // "45deg", "x 45deg" or "1 0 0 45deg".
      const values = rotate.split(/\s+/);
      const v0 = values[0];
      if (values.length === 1) parts.push(`rotate(${v0})`);
      else if (v0 === "x") parts.push(`rotate3d(1, 0, 0, ${values[1]})`);
      else if (v0 === "y") parts.push(`rotate3d(0, 1, 0, ${values[1]})`);
      else if (v0 === "z") parts.push(`rotate3d(0, 0, 1, ${values[1]})`);
      else parts.push(`rotate3d(${values.join(", ")})`);
    }
    if (hasScale) {
      const values = scale.split(/\s+/);
      parts.push(`scale3d(${values[0] ?? "1"}, ${values[1] ?? "1"}, ${values[2] ?? "1"})`);
    }
    if (rawTransform && rawTransform !== "none") parts.push(rawTransform);
    transform = parts.join(" ");
  }
  const origin = style.transformOrigin;
  const sp1 = origin.indexOf(" ");
  let ox: string;
  let oy: string;
  let oz: string;
  if (sp1 < 0) {
    ox = origin || "0px";
    oy = "0px";
    oz = "0px";
  } else {
    ox = origin.slice(0, sp1);
    const sp2 = origin.indexOf(" ", sp1 + 1);
    if (sp2 < 0) {
      oy = origin.slice(sp1 + 1) || "0px";
      oz = "0px";
    } else {
      oy = origin.slice(sp1 + 1, sp2) || "0px";
      oz = origin.slice(sp2 + 1) || "0px";
    }
  }
  const [top, , , left] = bleed;
  return {
    position: style.position === "fixed" ? "fixed" : "absolute",
    zIndex: style.zIndex,
    transform,
    transformOrigin: `${parseFloat(ox) + left}px ${parseFloat(oy) + top}px ${oz}`,
    opacity: style.opacity,
    visibility: style.visibility,
  };
}
