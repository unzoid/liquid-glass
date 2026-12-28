// @vitest-environment jsdom
import { expect, test } from "vite-plus/test";
import { componentCss, injectStyles } from "../src/scene/styles";
import { createSurfaceCanvas } from "../src/scene/surface";

type Cascade = "explicit-layer" | "layered" | "unlayered";

const prelude = "@layer reset,theme,base,liquid-glass;";

/** A fresh document of its own realm, so each test injects once. */
function page(head = ""): Document {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const doc = frame.contentDocument!;
  doc.head.innerHTML = head;
  return doc;
}

function injected(doc: Document): HTMLStyleElement {
  const styles = doc.querySelectorAll<HTMLStyleElement>("style[data-lg-styles]");
  expect(styles).toHaveLength(1);
  return styles[0];
}

/** Reads the mode from where the injected sheet puts the button defaults. */
function cascade(doc: Document): Cascade {
  const view = doc.defaultView!;
  const rules = Array.from(injected(doc).sheet!.cssRules);
  if (rules.some((rule) => rule instanceof view.CSSLayerStatementRule)) return "layered";
  const unlayered = rules.some(
    (rule) => rule instanceof view.CSSStyleRule && rule.selectorText === "[data-lg-button]",
  );
  return unlayered ? "unlayered" : "explicit-layer";
}

/** Lets the injected sheet's MutationObserver run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Adds a sheet the page holds but jsdom can't fetch, such as a loaded `<link>`'s. */
function holdSheet(doc: Document, css: string): CSSStyleSheet {
  const sheet = new doc.defaultView!.CSSStyleSheet();
  sheet.replaceSync(css);
  const list = doc.styleSheets;
  Object.defineProperty(doc, "styleSheets", {
    configurable: true,
    get: () => [...list, sheet],
  });
  return sheet;
}

test("iOS promotes a surface canvas only after it leaves its 1×1 placeholder size", () => {
  const doc = page();
  injectStyles(doc);
  const rules = styleRules(injected(doc).sheet!.cssRules, doc.defaultView!);
  const promotes = (canvas: HTMLCanvasElement) =>
    rules.some(
      (rule) =>
        rule.style.getPropertyValue("will-change") === "transform" &&
        canvas.matches(rule.selectorText),
    );
  const canvas = createSurfaceCanvas(doc);
  doc.body.append(canvas);
  expect(promotes(canvas)).toBe(false);
  canvas.width = 498;
  canvas.height = 312;
  expect(promotes(canvas)).toBe(true);
});

test("a page without cascade layers gets unlayered defaults first in <head>", () => {
  const doc = page(
    `<style>*,::before{box-sizing:border-box;margin:0} button{padding:0;line-height:inherit}</style><style id="fonts">@font-face{font-family:x;src:url(x.woff2)}</style>`,
  );
  // A cross-origin sheet, such as Google Fonts, refuses to show its rules.
  const fonts = doc.querySelector<HTMLStyleElement>("#fonts")!.sheet!;
  Object.defineProperty(fonts, "cssRules", {
    get() {
      throw new DOMException("Cannot access rules", "SecurityError");
    },
  });
  injectStyles(doc);
  expect(cascade(doc)).toBe("unlayered");
  expect(doc.head.firstChild).toBe(injected(doc));
});

test("on a page without layers, hidden labels stay layered above an app's unlayered !important", () => {
  const doc = page(`<style>.\\!text-red{color:red!important}</style>`);
  injectStyles(doc);
  const view = doc.defaultView!;
  const blocks = Array.from(injected(doc).sheet!.cssRules).filter(
    (rule): rule is CSSLayerBlockRule => rule instanceof view.CSSLayerBlockRule,
  );
  expect(blocks.map((block) => block.name)).toEqual(["liquid-glass"]);
  const selectors = styleRules(blocks[0].cssRules, view).map((rule) => rule.selectorText);
  expect(selectors.some((selector) => selector.startsWith("[data-lg-labels]"))).toBe(true);
  expect(selectors).not.toContain("[data-lg-button]");
});

test("unlayered defaults beat an element reset and yield to a later utility class", () => {
  const doc = page(
    `<style>button,input{line-height:inherit;margin:8px} .leading-8{line-height:2rem}</style>`,
  );
  injectStyles(doc);
  doc.body.innerHTML = `<button data-lg-button>a</button><button data-lg-button class="leading-8">b</button>`;
  const [plain, utility] = doc.querySelectorAll("button");
  const view = doc.defaultView!;
  expect(view.getComputedStyle(plain).lineHeight).toBe("19.2px");
  expect(view.getComputedStyle(plain).margin).toBe("0px");
  expect(view.getComputedStyle(utility).lineHeight).toBe("32px");
});

test("a page with Tailwind v4 layers gets the defaults above base and below utilities", () => {
  const doc = page(
    `<style>@layer theme, base, components, utilities; @layer base{button{padding:0}}</style>`,
  );
  injectStyles(doc);
  const style = injected(doc);
  expect(cascade(doc)).toBe("layered");
  expect(doc.head.firstChild).toBe(style);
  const statements = Array.from(style.sheet!.cssRules).filter(
    (rule): rule is CSSLayerStatementRule => rule instanceof doc.defaultView!.CSSLayerStatementRule,
  );
  expect(statements.map((rule) => Array.from(rule.nameList))).toEqual([
    ["reset", "theme", "base", "liquid-glass"],
  ]);
});

test.each([
  ["a statement", "@layer reset, liquid-glass, app;"],
  ["a block", "@layer liquid-glass { [data-lg-button] { color: red } }"],
  ["a sublayer", "@layer liquid-glass.overrides { a { color: red } }"],
  ["a layered @import", '@import url("lg.css") layer(liquid-glass);'],
])("a page that declares liquid-glass in %s keeps its own order", (_, css) => {
  const doc = page(`<style>${css}</style><style>button{padding:0}</style>`);
  injectStyles(doc);
  expect(cascade(doc)).toBe("explicit-layer");
  expect(injected(doc).textContent).not.toContain(prelude);
  expect(doc.head.lastChild).toBe(injected(doc));
});

test("a declaration inside an imported sheet counts, and an import cycle ends", () => {
  const doc = page(`<style>@import url("a.css");</style>`);
  const outer = doc.querySelector("style")!.sheet!;
  const inner = new doc.defaultView!.CSSStyleSheet();
  inner.replaceSync("@layer liquid-glass;");
  Object.defineProperty(outer.cssRules[0], "styleSheet", { get: () => inner });
  injectStyles(doc);
  expect(cascade(doc)).toBe("explicit-layer");

  const loop = page(`<style>@import url("self.css");</style>`);
  const self = loop.querySelector("style")!.sheet!;
  Object.defineProperty(self.cssRules[0], "styleSheet", { get: () => self });
  injectStyles(loop);
  expect(cascade(loop)).toBe("unlayered");
});

test("a stylesheet added later moves the defaults to its cascade, and they stay first", async () => {
  const doc = page(`<style>button{padding:0}</style>`);
  injectStyles(doc);
  expect(cascade(doc)).toBe("unlayered");

  const tailwind = doc.createElement("style");
  tailwind.textContent = "@layer theme, base, components, utilities;";
  doc.head.append(tailwind);
  await settle();
  expect(cascade(doc)).toBe("layered");
  expect(doc.head.firstChild).toBe(injected(doc));

  const early = doc.createElement("style");
  early.textContent = ".x{color:red}";
  doc.head.prepend(early);
  await settle();
  expect(doc.head.firstChild).toBe(injected(doc));

  const order = doc.createElement("style");
  order.textContent = "@layer reset, liquid-glass, app;";
  doc.head.append(order);
  await settle();
  expect(cascade(doc)).toBe("explicit-layer");
  expect(doc.head.lastChild).toBe(injected(doc));

  order.remove();
  await settle();
  expect(cascade(doc)).toBe("layered");
  expect(doc.head.firstChild).toBe(injected(doc));
});

test("a stylesheet <link> that finishes loading later moves the defaults to its cascade", async () => {
  const doc = page();
  injectStyles(doc);
  const link = doc.createElement("link");
  link.rel = "stylesheet";
  doc.head.append(link);
  await settle();
  expect(cascade(doc)).toBe("unlayered");

  const sheet = holdSheet(doc, "@layer theme, base, components, utilities;");
  Object.defineProperty(link, "sheet", { get: () => sheet });
  link.dispatchEvent(new Event("load"));
  expect(cascade(doc)).toBe("layered");
  expect(doc.head.firstChild).toBe(injected(doc));
});

test("a stylesheet <link> already loading when the styles go in is read once it loads", () => {
  const doc = page(`<link rel="stylesheet" href="app.css">`);
  injectStyles(doc);
  expect(cascade(doc)).toBe("unlayered");

  const link = doc.querySelector("link")!;
  const sheet = holdSheet(doc, "@layer reset, liquid-glass, app;");
  Object.defineProperty(link, "sheet", { get: () => sheet });
  link.dispatchEvent(new Event("load"));
  expect(cascade(doc)).toBe("explicit-layer");
  expect(doc.head.lastChild).toBe(injected(doc));
});

type Specificity = [number, number, number];

const legacyPseudoElements = new Set(["before", "after", "first-line", "first-letter"]);

/** Splits a selector list at its top-level commas. */
function splitList(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (c === "," && depth === 0) {
      parts.push(list.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(list.slice(start).trim());
  return parts;
}

function closing(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) return i;
  }
  throw new Error(`Unbalanced selector: ${text}`);
}

const add = (a: Specificity, b: Specificity): Specificity => [
  a[0] + b[0],
  a[1] + b[1],
  a[2] + b[2],
];
const greater = (a: Specificity, b: Specificity) => (a[0] - b[0] || a[1] - b[1] || a[2] - b[2]) > 0;

/** Selectors Level 4 specificity of one complex selector. */
function specificity(selector: string): Specificity {
  let total: Specificity = [0, 0, 0];
  let i = 0;
  const ident = () => {
    const start = i;
    while (i < selector.length && /[\w-]/.test(selector[i])) i++;
    return selector.slice(start, i);
  };
  while (i < selector.length) {
    const c = selector[i];
    if (c === "[") {
      i = selector.indexOf("]", i) + 1;
      total = add(total, [0, 1, 0]);
    } else if (c === "#") {
      i++;
      ident();
      total = add(total, [1, 0, 0]);
    } else if (c === ".") {
      i++;
      ident();
      total = add(total, [0, 1, 0]);
    } else if (c === ":" && selector[i + 1] === ":") {
      i += 2;
      ident();
      if (selector[i] === "(") i = closing(selector, i) + 1;
      total = add(total, [0, 0, 1]);
    } else if (c === ":") {
      i++;
      const name = ident().toLowerCase();
      if (selector[i] !== "(") {
        total = add(total, legacyPseudoElements.has(name) ? [0, 0, 1] : [0, 1, 0]);
        continue;
      }
      const end = closing(selector, i);
      const args = selector.slice(i + 1, end);
      i = end + 1;
      if (name === "where") continue;
      if (name === "is" || name === "not" || name === "has") {
        let most: Specificity = [0, 0, 0];
        for (const part of splitList(args)) {
          const weight = specificity(part.replace(/^[>+~]\s*/, ""));
          if (greater(weight, most)) most = weight;
        }
        total = add(total, most);
      } else total = add(total, [0, 1, 0]);
    } else if (/[a-zA-Z_-]/.test(c)) {
      ident();
      total = add(total, [0, 0, 1]);
    } else i++;
  }
  return total;
}

test("the specificity helper counts the way the cascade does", () => {
  expect(specificity("button")).toEqual([0, 0, 1]);
  expect(specificity("input:where([type='button'])")).toEqual([0, 0, 1]);
  expect(specificity(".p-4")).toEqual([0, 1, 0]);
  expect(specificity(":where([a]:hover) > [b]::before")).toEqual([0, 1, 1]);
  expect(specificity("[a]:is(.x, #y) b")).toEqual([1, 1, 1]);
  expect(specificity("[a]:not(:disabled)")).toEqual([0, 2, 0]);
});

function styleRules(rules: CSSRuleList, view: Window & typeof globalThis): CSSStyleRule[] {
  const found: CSSStyleRule[] = [];
  for (const rule of rules) {
    if (rule instanceof view.CSSStyleRule) found.push(rule);
    else if (rule instanceof view.CSSGroupingRule) found.push(...styleRules(rule.cssRules, view));
  }
  return found;
}

test("every component default beats an element reset and ties with a utility class", () => {
  const doc = page(`<style>${componentCss}</style>`);
  const view = doc.defaultView!;
  const rules = styleRules(doc.querySelector("style")!.sheet!.cssRules, view);
  expect(rules.length).toBeGreaterThan(250);
  const off: string[] = [];
  for (const rule of rules) {
    for (const selector of splitList(rule.selectorText)) {
      const expected: Specificity = selector.includes("::") ? [0, 1, 1] : [0, 1, 0];
      const actual = specificity(selector);
      if (actual.join() !== expected.join()) off.push(`${selector} (${actual.join()})`);
    }
  }
  expect(off).toEqual([]);
});
