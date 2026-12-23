/**
 * Inline `<svg>` icons and illustrations, rasterised on the page. The element is cloned with
 * every element's computed paint (`currentColor`, CSS fills and strokes, opacity) written inline,
 * sized to its layout box, serialised and decoded as an image at device resolution. References
 * to `<symbol>`s, gradients, clip paths and masks elsewhere in the document are copied in.
 *
 * Serialising costs more than a lookup, so each element keeps a signature of what can change its
 * pixels without a mutation inside it (root color, fill, stroke, size); while that and the
 * element's mutation version stay the same, the previous markup is reused.
 */

import { snapshot } from "./snapshot";

const BASE_PAINT = [
  "opacity",
  "color",
  "clip-rule",
  "paint-order",
  "vector-effect",
  "visibility",
  "font-size",
] as const;

const FILL_EXTRA = ["fill-opacity", "fill-rule"] as const;

const STROKE_EXTRA = [
  "stroke-width",
  "stroke-opacity",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-miterlimit",
] as const;

const STOP_PAINT = ["stop-color", "stop-opacity"] as const;
const FLOOD_PAINT = ["flood-color", "flood-opacity"] as const;
const TEXT_PAINT = [
  "font-family",
  "font-weight",
  "font-style",
  "text-anchor",
  "dominant-baseline",
  "letter-spacing",
] as const;

const versions = new WeakMap<Element, number>();
const memo = new WeakMap<Element, { signature: string; markup: string }>();
let serializer: XMLSerializer | null = null;
let svgCanvas: OffscreenCanvas | null = null;
let svgContext: OffscreenCanvasRenderingContext2D | null = null;

/** Note a mutation inside an svg, so its markup is serialised again. */
export function touchSvg(svg: Element): void {
  versions.set(svg, (versions.get(svg) ?? 0) + 1);
}

const REFERENCE = /url\(\s*["']?#([^"')\s]+)["']?\s*\)/g;

/** Serialised markup of an inline svg at a layout size, with computed paint inlined. */
export function svgMarkup(
  svg: SVGSVGElement,
  style: CSSStyleDeclaration,
  width: number,
  height: number,
): string {
  const signature = `${versions.get(svg) ?? 0}|${style.color}|${style.fill}|${style.stroke}|${style.strokeWidth}|${style.opacity}|${Math.round(width * 100)}|${Math.round(height * 100)}`;
  const known = memo.get(svg);
  if (known && known.signature === signature) return known.markup;

  const clone = svg.cloneNode(true) as SVGSVGElement;
  const origDescendants = svg.querySelectorAll("*");
  const copyDescendants = clone.querySelectorAll("*");
  const total = origDescendants.length + 1;

  // Check once whether the SVG has any text or <use> elements; icons without them need not
  // read or serialise font-family stacks and text layout properties on every <path>.
  let hasTextOrUse = false;
  let hasUse = false;
  for (let i = 0; i < origDescendants.length; i += 1) {
    const local = origDescendants[i]!.localName;
    if (local === "use") {
      hasUse = true;
      hasTextOrUse = true;
      break;
    }
    if (local === "text" || local === "tspan" || local === "textPath" || local === "textpath") {
      hasTextOrUse = true;
    }
  }

  for (let index = 0; index < total; index += 1) {
    const original = index === 0 ? svg : origDescendants[index - 1];
    const copy = index === 0 ? clone : copyDescendants[index - 1];
    if (!original || !copy || !(copy instanceof SVGElement)) continue;
    const computed = index === 0 ? style : getComputedStyle(original);
    if (computed.display === "none") {
      copy.setAttribute("display", "none");
      continue;
    }
    // The root's own style (sizes, margins) means nothing inside an image; descendants keep
    // theirs, with the computed paint after it so it wins.
    let css = index === 0 ? "" : (original.getAttribute("style") ?? "");
    if (css && !css.trimEnd().endsWith(";")) css += ";";

    const leaf = !hasUse && index > 0 && original.childElementCount === 0;
    const fill = computed.getPropertyValue("fill");
    if (fill) css += `fill:${fill};`;
    if (!leaf || fill !== "none") {
      for (const name of FILL_EXTRA) {
        const value = computed.getPropertyValue(name);
        if (value) css += `${name}:${value};`;
      }
    }
    const stroke = computed.getPropertyValue("stroke");
    if (stroke) css += `stroke:${stroke};`;
    if (!leaf || stroke !== "none") {
      for (const name of STROKE_EXTRA) {
        const value = computed.getPropertyValue(name);
        if (value) css += `${name}:${value};`;
      }
    }
    for (const name of BASE_PAINT) {
      const value = computed.getPropertyValue(name);
      if (value) css += `${name}:${value};`;
    }
    const local = original.localName;
    if (local === "stop") {
      for (const name of STOP_PAINT) {
        const value = computed.getPropertyValue(name);
        if (value) css += `${name}:${value};`;
      }
    } else if (
      local === "feFlood" ||
      local === "feflood" ||
      local === "feDropShadow" ||
      local === "fedropshadow"
    ) {
      for (const name of FLOOD_PAINT) {
        const value = computed.getPropertyValue(name);
        if (value) css += `${name}:${value};`;
      }
    }
    if (hasTextOrUse) {
      for (const name of TEXT_PAINT) {
        const value = computed.getPropertyValue(name);
        if (value) css += `${name}:${value};`;
      }
    }
    // A CSS transform from a class; an attribute transform is kept by the clone as it is.
    if (index > 0 && !original.hasAttribute("transform")) {
      const transform = computed.transform;
      if (transform !== "none") {
        css += `transform:${transform};transform-origin:${computed.transformOrigin};transform-box:${computed.transformBox};`;
      }
    }
    copy.setAttribute("style", css);
  }
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", `${width}`);
  clone.setAttribute("height", `${height}`);
  clone.removeAttribute("class");

  serializer ??= new XMLSerializer();
  let markup = serializer.serializeToString(clone);

  // Pull in things referenced from elsewhere in the document only when references exist.
  if (hasUse || markup.includes("url(")) {
    const missing = new Set<string>();
    if (hasUse) {
      for (let i = 0; i < copyDescendants.length; i += 1) {
        const node = copyDescendants[i]!;
        if (node.localName !== "use") continue;
        const href = node.getAttribute("href") ?? node.getAttribute("xlink:href") ?? "";
        if (href.startsWith("#")) missing.add(href.slice(1));
      }
    }
    if (markup.includes("url(")) {
      for (const match of markup.matchAll(REFERENCE)) if (match[1]) missing.add(match[1]);
    }
    if (missing.size) {
      const defs: Element[] = [];
      for (const id of missing) {
        if (clone.querySelector(`#${CSS.escape(id)}`)) continue;
        const found: Element | null = svg.ownerDocument.getElementById(id);
        if (found && found !== svg && !found.contains(svg))
          defs.push(found.cloneNode(true) as Element);
      }
      if (defs.length) {
        const holder = svg.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "defs");
        for (const def of defs) holder.appendChild(def);
        clone.insertBefore(holder, clone.firstChild);
        markup = serializer.serializeToString(clone);
      }
    }
  }
  memo.set(svg, { signature, markup });
  return markup;
}

/** Decode markup into a bitmap of the given pixel size. */
export async function rasteriseSvg(
  markup: string,
  width: number,
  height: number,
): Promise<ImageBitmap | null> {
  const image = new Image();
  image.decoding = "async";
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
  try {
    await image.decode();
  } catch {
    return null;
  }
  if (!svgCanvas) {
    svgCanvas = new OffscreenCanvas(width, height);
    svgContext = svgCanvas.getContext("2d");
  } else {
    svgCanvas.width = width;
    svgCanvas.height = height;
  }
  const context = svgContext;
  if (!context) return null;
  context.drawImage(image, 0, 0, width, height);
  return snapshot(svgCanvas);
}
