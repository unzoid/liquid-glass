import { afterEach, expect, test } from "vite-plus/test";
import { BitmapStore } from "../src/capture/bitmaps";
import {
  EMPTY_SHADOWS,
  insetRadii,
  insetRect,
  lengthOf,
  px,
  radiiOf,
  shadowsOf,
  textShadowsOf,
  ZERO_RADII,
} from "../src/capture/css";
import { FIXED, Frames, VIEWPORT } from "../src/capture/frames";
import { createCapture, type CaptureHost } from "../src/capture";
import { Ledger } from "../src/capture/ledger";
import { assignOrders } from "../src/capture/order";
import { bitmapOf } from "../src/capture/media";
import { backgroundOf, paintGradient } from "../src/capture/paint";
import { isSnapshot, snapshot } from "../src/capture/snapshot";
import { Sources } from "../src/capture/sources";
import { svgMarkup } from "../src/capture/svg";
import {
  codePointCount,
  drawTextSheet,
  hasVisibleText,
  layoutRun,
  lineStarts,
  lineText,
  textStyleOf,
  truncate,
  type Run,
} from "../src/capture/text";
import type { BitmapDraft, BoxDraft, Draft, ElementRecord } from "../src/capture/types";
import type { DisplayListPatch, Rect } from "../src/protocol";
import { createTelemetry } from "../src/scene/telemetry";

// oxlint-disable-next-line typescript/no-unnecessary-type-parameters
function fake<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return value as T;
}

// ---------------------------------------------------------------------------------------------
// css.ts
// ---------------------------------------------------------------------------------------------

const cornerStyle = (tl: string, tr = tl, br = tl, bl = tl) =>
  fake<CSSStyleDeclaration>({
    borderTopLeftRadius: tl,
    borderTopRightRadius: tr,
    borderBottomRightRadius: br,
    borderBottomLeftRadius: bl,
  });

test("css.ts fast paths match exact CSS math for radii, insets, lengths, and shadows", () => {
  expect(px("0px")).toBe(0);
  expect(px("")).toBe(0);
  expect(px("12.5px")).toBe(12.5);
  expect(lengthOf("0px", 100)).toBe(0);
  expect(lengthOf("50%", 200)).toBe(100);
  expect(lengthOf("100%", 200)).toBe(200);
  expect(lengthOf("25%", 200)).toBe(50);
  expect(lengthOf("14px", 200)).toBe(14);
  expect(lengthOf("calc(10px + 2%)", 200)).toBeNull();

  // Zero corners reuse ZERO_RADII.
  expect(radiiOf(cornerStyle("0px"), 100, 50, 1)).toBe(ZERO_RADII);

  // Uniform circular pill scaling: 9999px on 100x40 -> clamped to 20px.
  expect(radiiOf(cornerStyle("9999px"), 100, 40, 1)).toEqual([20, 20, 20, 20]);
  expect(radiiOf(cornerStyle("9999px"), 100, 40, 2)).toEqual([40, 40, 40, 40]);

  // Uniform percentage elliptical corner: 50% on 100x40 -> min(50, 20) = 20.
  expect(radiiOf(cornerStyle("50%"), 100, 40, 1)).toEqual([20, 20, 20, 20]);

  // Uniform explicit elliptical: "10px 30px" on 100x40 -> f = 40/60 = 2/3 -> min(10, 30) * 2/3.
  const ellip = radiiOf(cornerStyle("10px 30px"), 100, 40, 1);
  expect(ellip[0]).toBeCloseTo((10 * 40) / 60, 6);
  expect(ellip).toEqual([ellip[0], ellip[0], ellip[0], ellip[0]]);

  // Non-uniform corners with overlap scaling.
  const mixed = radiiOf(cornerStyle("80px", "80px", "10px", "20px 10px"), 100, 60, 1.5);
  const f = 100 / 160;
  expect(mixed[0]).toBeCloseTo(80 * f * 1.5, 6);
  expect(mixed[1]).toBeCloseTo(80 * f * 1.5, 6);
  expect(mixed[2]).toBeCloseTo(10 * f * 1.5, 6);
  expect(mixed[3]).toBeCloseTo(10 * f * 1.5, 6);

  // Zero-inset fast paths preserve identity.
  const rect: Rect = { x: 10, y: 20, width: 100, height: 50 };
  expect(insetRect(rect, 0, 0, 0, 0)).toBe(rect);
  expect(insetRect(rect, 2, 4, 6, 8)).toEqual({ x: 18, y: 22, width: 88, height: 42 });
  const r: [number, number, number, number] = [12, 12, 12, 12];
  expect(insetRadii(r, 0, 0, 0, 0)).toBe(r);
  expect(insetRadii(ZERO_RADII, 4, 4, 4, 4)).toBe(ZERO_RADII);
  expect(insetRadii(r, 2, 4, 6, 8)).toEqual([4, 8, 6, 4]);

  // Shadow cache hits at zoom=1 and scales cleanly at zoom!=1 without mutating cached base.
  expect(shadowsOf("none", 1)).toBe(EMPTY_SHADOWS);
  const shadowCss = "inset 0px 1px 2px rgb(0, 0, 0), 2px 4px 8px 1px rgba(10, 20, 30, 0.5)";
  const s1a = shadowsOf(shadowCss, 1);
  const s1b = shadowsOf(shadowCss, 1);
  expect(s1a).toBe(s1b);
  expect(s1a).toHaveLength(1);
  expect(s1a[0]).toMatchObject({ x: 2, y: 4, blur: 8, spread: 1 });
  const s2 = shadowsOf(shadowCss, 2);
  expect(s2[0]).toMatchObject({ x: 4, y: 8, blur: 16, spread: 2 });
  expect(s1a[0]).toMatchObject({ x: 2, y: 4, blur: 8, spread: 1 });

  // Text shadow cache & 4-shadow cap.
  const tsCss =
    "1px 2px 3px rgb(1,2,3), 2px 3px 4px rgb(4,5,6), 3px 4px 5px rgb(7,8,9), 4px 5px 6px rgb(10,11,12), 5px 6px 7px rgb(13,14,15)";
  const ts1 = textShadowsOf(tsCss);
  const ts2 = textShadowsOf(tsCss);
  expect(ts1).toBe(ts2);
  expect(ts1).toHaveLength(4);
  expect(ts1[0]).toEqual([1, 2, 3, "rgb(1,2,3)"]);
});

// ---------------------------------------------------------------------------------------------
// snapshot.ts
// ---------------------------------------------------------------------------------------------

test("snapshot marks transferred bitmaps and shrinks large scratch canvases to 0x0", () => {
  const makeCanvas = (width: number, height: number) => {
    const canvas = {
      width,
      height,
      transferToImageBitmap() {
        return { width: canvas.width, height: canvas.height, close() {} };
      },
    };
    return canvas;
  };

  // Small scratch canvas (<= 256x256) stays warm.
  const small = makeCanvas(128, 64);
  const smallBmp = snapshot(fake<OffscreenCanvas>(small));
  expect(isSnapshot(smallBmp)).toBe(true);
  expect(smallBmp.width).toBe(128);
  expect(smallBmp.height).toBe(64);
  expect(small.width).toBe(128);
  expect(small.height).toBe(64);

  // Large scratch canvas (> 256x256) is shrunk to 0x0 right after transfer.
  const large = makeCanvas(1024, 512);
  const largeBmp = snapshot(fake<OffscreenCanvas>(large));
  expect(isSnapshot(largeBmp)).toBe(true);
  expect(largeBmp.width).toBe(1024);
  expect(largeBmp.height).toBe(512);
  expect(large.width).toBe(0);
  expect(large.height).toBe(0);
});

// ---------------------------------------------------------------------------------------------
// text.ts
// ---------------------------------------------------------------------------------------------

test("hasVisibleText, lineText, lineStarts, codePointCount, truncate, and fontKey reuse", () => {
  const cases = [
    "",
    "   ",
    "\t\n\r\f\v\u00a0\u2000\u2028\u2029\u3000\ufeff",
    "  a  ",
    "\n\t😀\n",
    "\u0085",
  ];
  for (const s of cases) {
    expect(hasVisibleText(s)).toBe(/\S/.test(s));
  }

  expect(codePointCount("")).toBe(0);
  expect(codePointCount("abc")).toBe(3);
  expect(codePointCount("a😀b👍")).toBe(4);

  const makeStyle = (color: string) =>
    textStyleOf(
      fake<CSSStyleDeclaration>({
        webkitTextFillColor: "",
        color,
        fontSize: "16px",
        fontStyle: "normal",
        fontVariantCaps: "normal",
        fontStretch: "100%",
        fontWeight: "500",
        fontFamily: "system-ui",
        letterSpacing: "normal",
        wordSpacing: "normal",
        textAlign: "start",
        whiteSpace: "normal",
        textTransform: "none",
        direction: "ltr",
        fontKerning: "auto",
        textShadow: "none",
        tabSize: "8",
      }),
      [],
    );

  const style = makeStyle("rgb(20, 30, 40)");
  const altColorStyle = makeStyle("rgb(200, 10, 10)");
  expect(style).not.toBeNull();
  expect(altColorStyle).not.toBeNull();
  if (!style || !altColorStyle) return;
  expect(style.key).toBe("normal 500 16px system-ui|rgb(20, 30, 40)|ltr|0|0|normal|normal|auto||");
  expect(style.fontKey).toBe(altColorStyle.fontKey);
  expect(lineText("hello world", style, false, true)).toBe("hello world");
  expect(lineText("  hello   world\u00a0\t ", style, false, true)).toBe("hello world");
  expect(lineText("  hello   world  ", style, true, true)).toBe(" hello world");
  expect(lineText("hy\u00adphen\u00ad", style, false, false)).toBe("hyphen-");
  expect(lineText("hy\u00adphen\u00ad", style, false, true)).toBe("hyphen");

  // truncate handles both ASCII and surrogate pairs cleanly (fallback measure = 8px/char).
  const savedOffscreen = globalThis.OffscreenCanvas;
  const fontSets: string[] = [];
  class FakeSheetCanvas {
    width: number;
    height: number;
    constructor(width: number, height: number) {
      this.width = width;
      this.height = height;
    }
    getContext() {
      let fontVal = "";
      return {
        get font() {
          return fontVal;
        },
        set font(v: string) {
          fontVal = v;
          fontSets.push(v);
        },
        fontKerning: "auto",
        fontStretch: "normal",
        fontVariantCaps: "normal",
        letterSpacing: "0px",
        wordSpacing: "0px",
        textBaseline: "alphabetic",
        direction: "ltr",
        textAlign: "start",
        fillStyle: "",
        save() {},
        restore() {},
        setTransform() {},
        beginPath() {},
        rect() {},
        clip() {},
        fillText() {},
        fillRect() {},
        measureText: (t: string) => ({
          width: codePointCount(t) * 8,
          fontBoundingBoxAscent: 12,
          fontBoundingBoxDescent: 4,
          actualBoundingBoxAscent: 8,
        }),
      };
    }
    transferToImageBitmap() {
      return { width: this.width, height: this.height, close() {} };
    }
  }
  Object.assign(globalThis, { OffscreenCanvas: FakeSheetCanvas });
  try {
    expect(truncate("abcdef", style, 32)).toBe("abc…");
    expect(truncate("a😀b😀c", style, 32)).toBe("a😀b…");

    // drawTextSheet reuses canvas font state across runs sharing fontKey with different colors.
    const r1: Run = {
      text: "One",
      style,
      box: { x: 0, y: 0, width: 32, height: 18 },
      zoom: 1,
      dpr: 1,
      fill: false,
    };
    const r2: Run = {
      text: "Two",
      style: altColorStyle,
      box: { x: 0, y: 0, width: 32, height: 18 },
      zoom: 1,
      dpr: 1,
      fill: false,
    };
    const l1 = layoutRun(r1);
    const l2 = layoutRun(r2);
    expect(l1).not.toBeNull();
    expect(l2).not.toBeNull();
    fontSets.length = 0;
    if (l1 && l2) {
      drawTextSheet(
        [
          { run: r1, layout: l1, x: 0, y: 0 },
          { run: r2, layout: l2, x: 64, y: 0 },
        ],
        128,
        32,
      );
    }
    expect(fontSets).toHaveLength(1);
  } finally {
    Object.assign(globalThis, { OffscreenCanvas: savedOffscreen });
  }

  // lineStarts handles sorted and unsorted `needed` identically.
  const data = "aaa bbb ccc";
  const lineOfOffset = (offset: number) => (offset < 4 ? 0 : offset < 8 ? 1 : 2);
  let rangeStart = 0;
  const fakeRange = fake<Range>({
    setStart(_node: Node, offset: number) {
      rangeStart = offset;
    },
    setEnd() {},
    getClientRects() {
      const line = lineOfOffset(rangeStart);
      return [{ top: line * 20, bottom: line * 20 + 18, left: 0, right: 10, width: 10, height: 18 }];
    },
  });
  const fakeNode = fake<Text>({ data });
  const lines = [
    { left: 0, right: 30, top: 0, bottom: 18 },
    { left: 0, right: 30, top: 20, bottom: 38 },
    { left: 0, right: 30, top: 40, bottom: 58 },
  ];
  const sortedStarts = lineStarts(fakeRange, fakeNode, lines, [0, 2], "normal");
  const unsortedStarts = lineStarts(fakeRange, fakeNode, lines, [2, 0], "normal");
  expect(sortedStarts).toEqual(unsortedStarts);
  expect(sortedStarts).toEqual([0, 4, 8, data.length]);
});

// ---------------------------------------------------------------------------------------------
// order.ts
// ---------------------------------------------------------------------------------------------

const makeBoxDraft = (key: number, order = Number.NaN, x = 0): BoxDraft => ({
  kind: "box",
  key,
  owner: 0,
  order,
  scroller: 0,
  clip: 0,
  opacity: 1,
  rect: { x, y: 0, width: 20, height: 20 },
  radii: ZERO_RADII,
  fill: [1, 0, 0, 1],
  border: [0, 0, 0, 0],
  borderColor: [0, 0, 0, 0],
  shadows: EMPTY_SHADOWS,
});

test("assignOrders fast-paths already-sorted sequences and handles growth across reusable buffers", () => {
  const initial: Draft[] = Array.from({ length: 400 }, (_, i) => makeBoxDraft(i + 1));
  const changed1: number[] = [];
  assignOrders(initial, (d) => changed1.push(d.key));
  expect(changed1).toHaveLength(400);
  for (let i = 1; i < initial.length; i += 1) {
    const cur = initial[i];
    const prev = initial[i - 1];
    expect(cur && prev && cur.order > prev.order).toBe(true);
  }

  // Removing elements leaves orders strictly increasing: fast-path should touch 0 drafts.
  const pruned = initial.filter((_, i) => i % 2 === 0);
  const changed2: number[] = [];
  assignOrders(pruned, (d) => changed2.push(d.key));
  expect(changed2).toHaveLength(0);

  // Inserting a new draft in the middle should only change the inserted draft's order.
  const inserted = makeBoxDraft(999);
  const withInsert = [...pruned.slice(0, 50), inserted, ...pruned.slice(50)];
  const changed3: number[] = [];
  assignOrders(withInsert, (d) => changed3.push(d.key));
  expect(changed3).toEqual([999]);
  const before = withInsert[49];
  const after = withInsert[51];
  expect(before && after && inserted.order > before.order && inserted.order < after.order).toBe(
    true,
  );
});

// ---------------------------------------------------------------------------------------------
// ledger.ts
// ---------------------------------------------------------------------------------------------

test("Ledger skips unchanged drafts directly and emits on every field mutation", () => {
  const store = new BitmapStore(() => {});
  const ledger = new Ledger(store);
  const root = fake<ElementRecord>({
    kind: "element",
    el: fake<Element>({}),
    parent: null,
    input: fake<ElementRecord["input"]>({}),
    state: "drawn",
    rect: { x: 0, y: 0, width: 100, height: 100 },
    boxScroller: 0,
    drafts: [] as Draft[],
    children: [],
    layered: false,
    context: true,
    z: 0,
    top: false,
    fixed: false,
    scroller: 0,
    clip: 0,
    value: null,
  });

  const shadow = { x: 0, y: 2, blur: 4, spread: 0, color: [0, 0, 0, 0.5] as const };
  const b1 = makeBoxDraft(1, Number.NaN, 10);
  b1.shadows = [shadow];
  const res = store.putSync("bmp|1", fake<ImageBitmap>({ width: 32, height: 16, close() {} }));
  const bmp1: BitmapDraft = {
    kind: "bitmap",
    key: 2,
    owner: 0,
    order: Number.NaN,
    scroller: 0,
    clip: 0,
    opacity: 1,
    rect: { x: 0, y: 0, width: 32, height: 16 },
    radii: ZERO_RADII,
    res,
    source: { x: 0, y: 0, width: 32, height: 16 },
  };
  root.drafts = [b1, bmp1];
  ledger.adopt(b1);
  ledger.adopt(bmp1);
  ledger.commit(root);
  expect(ledger.take().upsert).toHaveLength(2);

  // Re-adopting structurally identical clones produces zero upserts.
  const b2: BoxDraft = {
    ...b1,
    order: Number.NaN,
    shadows: [{ ...shadow, color: [0, 0, 0, 0.5] }],
  };
  const bmp2: BitmapDraft = {
    ...bmp1,
    order: Number.NaN,
    source: { x: 0, y: 0, width: 32, height: 16 },
  };
  ledger.retire(b1);
  ledger.retire(bmp1);
  ledger.adopt(b2);
  ledger.adopt(bmp2);
  ledger.commit(root);
  expect(ledger.take()).toEqual({ upsert: [], remove: [] });

  // Mutating a single shadow channel or bitmap source rect triggers an upsert.
  const b3: BoxDraft = {
    ...b2,
    order: Number.NaN,
    shadows: [{ ...shadow, color: [0, 0, 0, 0.6] }],
  };
  const bmp3: BitmapDraft = {
    ...bmp2,
    order: Number.NaN,
    source: { x: 1, y: 0, width: 31, height: 16 },
  };
  ledger.retire(b2);
  ledger.retire(bmp2);
  ledger.adopt(b3);
  ledger.adopt(bmp3);
  ledger.commit(root);
  const diff = ledger.take();
  expect(diff.upsert.map((i) => i.key)).toEqual([1, 2]);
});

// ---------------------------------------------------------------------------------------------
// frames.ts
// ---------------------------------------------------------------------------------------------

const savedScroll = { scrollX: globalThis.scrollX, scrollY: globalThis.scrollY };
afterEach(() => Object.assign(globalThis, savedScroll));

test("Frames.chain caches nested scrollers and movedFrom short-circuits on viewport movement", () => {
  Object.assign(globalThis, { scrollX: 10, scrollY: 20 });
  const frames = new Frames();
  let innerReads = 0;
  let scrollTopVal = 50;
  const innerEl = fake<Element>({
    isConnected: true,
    get scrollLeft() {
      innerReads += 1;
      return 0;
    },
    get scrollTop() {
      innerReads += 1;
      return scrollTopVal;
    },
  });

  const scroller = frames.ensureScroller(innerEl, VIEWPORT, 1.5, 0);
  const initialDeltas = frames.deltas();
  expect(frames.movedFrom(initialDeltas)).toBe(false);

  // Move inner scroller with fractional zoom -> Float32Array precision must agree with movedFrom.
  scrollTopVal = 51.3333333;
  expect(frames.movedFrom(initialDeltas)).toBe(true);
  const nextDeltas = frames.deltas();
  expect(frames.movedFrom(nextDeltas)).toBe(false);

  // Move viewport -> movedFrom returns true on VIEWPORT before reading innerEl.scrollLeft/scrollTop.
  innerReads = 0;
  Object.assign(globalThis, { scrollY: 45 });
  expect(frames.movedFrom(nextDeltas)).toBe(true);
  expect(innerReads).toBe(0);

  // Nested chain sums viewport + inner deltas and uses ancestor cache.
  frames.begin();
  expect(frames.chain(VIEWPORT)).toEqual({ x: 0, y: 25 });
  expect(frames.chain(FIXED)).toEqual({ x: 0, y: 0 });
  const nested = frames.chain(scroller.id);
  expect(nested.x).toBe(0);
  expect(nested.y).toBeCloseTo(25 + (51.3333333 - 50) * 1.5, 6);
});

// ---------------------------------------------------------------------------------------------
// bitmaps.ts: async idle-pixel accounting fix
// ---------------------------------------------------------------------------------------------

test("BitmapStore updates idlePixels and trims when an async decode finishes while already idle", async () => {
  const store = new BitmapStore(() => {});
  const makeBmp = (w: number, h: number) => {
    const bmp = { width: w, height: h, closed: false, close: () => (bmp.closed = true) };
    return bmp;
  };
  let resolveSlow: ((bmp: ImageBitmap | null) => void) | undefined;
  const slow = store.putAsync(
    "img|slow",
    () =>
      new Promise<ImageBitmap | null>((resolve) => {
        resolveSlow = resolve;
      }),
  );
  store.acquire(slow);
  // Released BEFORE decode finishes (width=0, height=0 -> idlePixels += 0).
  store.release(slow);

  // Fill the 8 Mpx idle budget with two 4 Mpx images.
  const r1 = store.putSync("bg|1", fake<ImageBitmap>(makeBmp(2048, 2048)));
  const r2 = store.putSync("bg|2", fake<ImageBitmap>(makeBmp(2048, 2048)));
  store.acquire(r1);
  store.acquire(r2);
  store.take();
  store.release(r1);
  store.release(r2);

  // Now `slow` resolves at 4 Mpx while sitting in `idle`: total is 12 Mpx > 8 Mpx budget,
  // so `bg|1` (oldest drawn) MUST be evicted rather than leaking or letting idlePixels go negative.
  resolveSlow?.(fake<ImageBitmap>(makeBmp(2048, 2048)));
  await Promise.resolve();
  await Promise.resolve();

  expect(store.get("bg|1")).toBeUndefined();
  expect(store.get("img|slow")).toBe(slow);
  expect(store.take().releases).toEqual([r1.bitmap]);
});

test("BitmapStore.findReadyImage reuses smallest ready bitmap covering target within maxFactor and cleans up on free", async () => {
  const store = new BitmapStore(() => {});
  const makeBmp = (w: number, h: number) =>
    fake<ImageBitmap>({ width: w, height: h, close() {} });
  const r240 = store.putAsync("img|240x240|/p.webp", async () => makeBmp(240, 240));
  const r600 = store.putAsync("img|600x600|/p.webp", async () => makeBmp(600, 600));
  await Promise.resolve();
  await Promise.resolve();
  store.acquire(r240);
  store.acquire(r600);
  store.take();
  store.release(r240);

  // Target 180x180 within 2.5x: picks smallest covering ready bitmap (240x240) and wakes it.
  expect(store.findReadyImage("/p.webp", 180, 180, 2.5)).toBe(r240);
  // Target 300x300 within 2.5x: 240 is too small, picks 600x600.
  expect(store.findReadyImage("/p.webp", 300, 300, 2.5)).toBe(r600);
  // Target 100x100 within 2.0x: 240 > 200 and 600 > 200 -> undefined.
  expect(store.findReadyImage("/p.webp", 100, 100, 2.0)).toBeUndefined();

  // Evicting r240 cleans it out of imagesBySrc.
  store.acquire(r240);
  store.release(r240);
  store.trim(0, 0);
  expect(store.findReadyImage("/p.webp", 180, 180, 2.5)).toBeUndefined();
  expect(store.findReadyImage("/p.webp", 300, 300, 2.5)).toBe(r600);
});

// ---------------------------------------------------------------------------------------------
// paint.ts
// ---------------------------------------------------------------------------------------------

test("paint.ts skips padding reads when no layer uses content-box and interpolates oklab accurately", () => {
  let paddingReads = 0;
  const makeStyle = (origin: string, clip: string) =>
    fake<CSSStyleDeclaration>({
      backgroundSize: "auto",
      backgroundPositionX: "0%",
      backgroundPositionY: "0%",
      backgroundRepeat: "no-repeat",
      backgroundOrigin: origin,
      backgroundClip: clip,
      get paddingTop() {
        paddingReads += 1;
        return "10px";
      },
      get paddingRight() {
        paddingReads += 1;
        return "10px";
      },
      get paddingBottom() {
        paddingReads += 1;
        return "10px";
      },
      get paddingLeft() {
        paddingReads += 1;
        return "10px";
      },
    });

  const grad = "linear-gradient(in oklab to right, rgba(255, 0, 0, 0.5), rgba(0, 0, 255, 1))";
  const bg1 = backgroundOf(
    fake<Element>({}),
    makeStyle("padding-box", "border-box"),
    grad,
    200,
    100,
    [0, 0, 0, 0],
    1,
    1,
    () => {},
  );
  expect(bg1).not.toBeNull();
  expect(paddingReads).toBe(0);

  const bg2 = backgroundOf(
    fake<Element>({}),
    makeStyle("content-box", "border-box"),
    grad,
    200,
    100,
    [0, 0, 0, 0],
    1,
    1,
    () => {},
  );
  expect(bg2).not.toBeNull();
  expect(paddingReads).toBe(4);
  expect(bg1?.key).not.toBe(bg2?.key);

  // Verify paintGradient produces exact stop offsets and valid rgba strings for oklab & sRGB.
  const recorded: Array<[number, string]> = [];
  const fakeCtx = fake<OffscreenCanvasRenderingContext2D>({
    fillStyle: "",
    createLinearGradient: () => ({
      addColorStop(offset: number, color: string) {
        recorded.push([offset, color]);
      },
    }),
    fillRect() {},
  });
  paintGradient(fakeCtx, grad, 200, 100);
  expect(recorded).toHaveLength(9);
  expect(recorded[0]).toEqual([0, "rgba(255, 0, 0, 0.5)"]);
  expect(recorded[8]).toEqual([1, "rgba(0, 0, 255, 1)"]);
  expect(recorded[4]?.[0]).toBeCloseTo(0.5, 6);
  expect(recorded[4]?.[1]).toContain(", 0.75)");
});

// ---------------------------------------------------------------------------------------------
// svg.ts
// ---------------------------------------------------------------------------------------------

test("svgMarkup serialises once and prunes unused text/stop/flood/inactive stroke CSS on icons", () => {
  const savedSVGElement = globalThis.SVGElement;
  const savedXMLSerializer = globalThis.XMLSerializer;
  const savedGetComputedStyle = globalThis.getComputedStyle;

  class MockSvgNode {
    readonly localName: string;
    readonly attrs = new Map<string, string>();
    readonly children: MockSvgNode[] = [];
    outerHTMLAccessed = 0;

    constructor(localName: string, attrs: Record<string, string> = {}) {
      this.localName = localName;
      for (const [k, v] of Object.entries(attrs)) this.attrs.set(k, v);
    }

    get childElementCount() {
      return this.children.length;
    }

    get outerHTML() {
      this.outerHTMLAccessed += 1;
      return `<${this.localName}/>`;
    }

    getAttribute(name: string) {
      return this.attrs.get(name) ?? null;
    }

    setAttribute(name: string, value: string) {
      this.attrs.set(name, value);
    }

    removeAttribute(name: string) {
      this.attrs.delete(name);
    }

    hasAttribute(name: string) {
      return this.attrs.has(name);
    }

    querySelectorAll(selector: string) {
      if (selector === "*") {
        const out: MockSvgNode[] = [];
        const walk = (n: MockSvgNode) => {
          for (const c of n.children) {
            out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      }
      return [];
    }

    cloneNode(): MockSvgNode {
      const copy = new MockSvgNode(this.localName, Object.fromEntries(this.attrs));
      for (const c of this.children) copy.children.push(c.cloneNode());
      return copy;
    }
  }

  let serializeCalls = 0;
  class MockSerializer {
    serializeToString(node: MockSvgNode): string {
      serializeCalls += 1;
      const attrs = [...node.attrs.entries()].map(([k, v]) => `${k}="${v}"`).join(" ");
      const inner = node.children.map((c) => this.serializeToString(c)).join("");
      return `<${node.localName}${attrs ? ` ${attrs}` : ""}>${inner}</${node.localName}>`;
    }
  }

  const readProps: string[] = [];
  const makeComputed = (props: Record<string, string>) =>
    fake<CSSStyleDeclaration>({
      display: "inline",
      color: props.color ?? "rgb(0, 0, 0)",
      fill: props.fill ?? "rgb(0, 0, 0)",
      stroke: props.stroke ?? "none",
      strokeWidth: props["stroke-width"] ?? "1px",
      opacity: props.opacity ?? "1",
      transform: "none",
      getPropertyValue(name: string) {
        readProps.push(name);
        return props[name] ?? "";
      },
    });

  Object.assign(globalThis, {
    SVGElement: MockSvgNode,
    XMLSerializer: MockSerializer,
    getComputedStyle: () =>
      makeComputed({
        fill: "rgb(255, 0, 0)",
        "fill-opacity": "1",
        stroke: "none",
        "stroke-width": "2px",
        "font-family": "-apple-system, BlinkMacSystemFont, sans-serif",
        "stop-color": "rgb(0,0,0)",
        "flood-color": "rgb(0,0,0)",
        opacity: "1",
      }),
  });

  try {
    const svg = new MockSvgNode("svg");
    const path = new MockSvgNode("path", { d: "M0 0L10 10" });
    svg.children.push(path);

    const rootStyle = makeComputed({
      fill: "none",
      stroke: "none",
      opacity: "1",
      "font-family": "-apple-system, BlinkMacSystemFont, sans-serif",
    });
    const markup = svgMarkup(fake<SVGSVGElement>(svg), rootStyle, 24, 24);

    // Serialized once (1 root + 1 child recursive call inside MockSerializer = 2, never outerHTML).
    expect(svg.outerHTMLAccessed).toBe(0);
    expect(serializeCalls).toBe(2);
    expect(markup).toContain("fill:rgb(255, 0, 0);");
    // No font-family, stop-color, flood-color, or stroke-width on a leaf <path> with stroke:none.
    expect(markup).not.toContain("font-family");
    expect(markup).not.toContain("stop-color");
    expect(markup).not.toContain("flood-color");
    expect(markup).not.toContain("stroke-width");
    expect(readProps).not.toContain("font-family");
    expect(readProps).not.toContain("stop-color");
    expect(readProps).not.toContain("flood-color");
  } finally {
    Object.assign(globalThis, {
      SVGElement: savedSVGElement,
      XMLSerializer: savedXMLSerializer,
      getComputedStyle: savedGetComputedStyle,
    });
  }
});

// ---------------------------------------------------------------------------------------------
// walk.ts + index.ts: pre-lifting labelsInGlass eliminates mid-walk layout thrashing
// ---------------------------------------------------------------------------------------------

test("initial capture pre-lifts all labelsInGlass surfaces before any getComputedStyle/getBoundingClientRect reads", () => {
  const keys = [
    "window",
    "document",
    "Element",
    "HTMLElement",
    "Node",
    "Text",
    "ShadowRoot",
    "SVGElement",
    "SVGSVGElement",
    "HTMLSlotElement",
    "HTMLImageElement",
    "HTMLVideoElement",
    "HTMLCanvasElement",
    "HTMLInputElement",
    "HTMLTextAreaElement",
    "HTMLSelectElement",
    "HTMLLIElement",
    "HTMLOListElement",
    "KeyframeEffect",
    "MutationObserver",
    "ResizeObserver",
    "matchMedia",
    "getComputedStyle",
    "requestIdleCallback",
    "cancelIdleCallback",
    "innerWidth",
    "innerHeight",
    "scrollX",
    "scrollY",
    "devicePixelRatio",
  ] as const;
  const saved = new Map<string, PropertyDescriptor | undefined>(
    keys.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]),
  );

  const ops: string[] = [];

  class NodeStub {
    readonly nodeType = 1;
    parentElement: ElStub | null = null;
    parentNode: NodeStub | null = null;
    readonly childNodes: NodeStub[] = [];
    isConnected = true;
  }
  class ElStub extends NodeStub {
    readonly tagName = "DIV";
    readonly attrs = new Map<string, string>();
    shadowRoot = null;
    assignedSlot = null;
    scrollLeft = 0;
    scrollTop = 0;
    constructor(
      readonly name: string,
      readonly rect: Rect,
    ) {
      super();
    }
    append(...children: ElStub[]) {
      for (const c of children) {
        c.parentElement = this;
        c.parentNode = this;
        this.childNodes.push(c);
      }
    }
    contains(other: NodeStub | null) {
      for (let at = other; at; at = at.parentNode) if (at === this) return true;
      return false;
    }
    hasAttribute(name: string) {
      return this.attrs.has(name);
    }
    setAttribute(name: string, value: string) {
      ops.push(`write:${this.name}:${name}`);
      this.attrs.set(name, value);
    }
    removeAttribute(name: string) {
      ops.push(`remove:${this.name}:${name}`);
      this.attrs.delete(name);
    }
    closest() {
      return null;
    }
    matches() {
      return false;
    }
    addEventListener() {}
    getBoundingClientRect() {
      ops.push(`bcr:${this.name}`);
      const { x, y, width, height } = this.rect;
      return { x, y, left: x, top: y, right: x + width, bottom: y + height, width, height };
    }
  }
  const UnmatchedCtor = function UnmatchedCtor() {};
  class Obs {
    observe() {}
    disconnect() {}
  }

  const root = new ElStub("root", { x: 0, y: 0, width: 800, height: 600 });
  const surface1 = new ElStub("s1", { x: 10, y: 10, width: 100, height: 40 });
  const surface2 = new ElStub("s2", { x: 120, y: 10, width: 100, height: 40 });
  surface1.attrs.set("data-lg-labels", "");
  surface2.attrs.set("data-lg-labels", "");
  root.append(surface1, surface2);

  Object.assign(globalThis, {
    window: {
      addEventListener() {},
      removeEventListener() {},
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    },
    document: {
      documentElement: root,
      body: root,
      visibilityState: "visible",
      addEventListener() {},
      createRange: () => ({ selectNodeContents() {}, getClientRects: () => [] }),
    },
    Node: NodeStub,
    Element: ElStub,
    HTMLElement: ElStub,
    Text: UnmatchedCtor,
    ShadowRoot: UnmatchedCtor,
    SVGElement: UnmatchedCtor,
    SVGSVGElement: UnmatchedCtor,
    HTMLSlotElement: UnmatchedCtor,
    HTMLImageElement: UnmatchedCtor,
    HTMLVideoElement: UnmatchedCtor,
    HTMLCanvasElement: UnmatchedCtor,
    HTMLInputElement: UnmatchedCtor,
    HTMLTextAreaElement: UnmatchedCtor,
    HTMLSelectElement: UnmatchedCtor,
    HTMLLIElement: UnmatchedCtor,
    HTMLOListElement: UnmatchedCtor,
    KeyframeEffect: UnmatchedCtor,
    MutationObserver: Obs,
    ResizeObserver: Obs,
    matchMedia: () => ({ addEventListener() {} }),
    requestIdleCallback: () => 1,
    cancelIdleCallback: () => {},
    getComputedStyle: (el: ElStub) => {
      ops.push(`style:${el.name}`);
      return {
        display: "block",
        position: "static",
        visibility: "visible",
        contentVisibility: "visible",
        opacity: "1",
        transform: "none",
        scale: "none",
        rotate: "none",
        translate: "none",
        zoom: "1",
        zIndex: "auto",
        filter: "none",
        contain: "none",
        isolation: "auto",
        mixBlendMode: "normal",
        backgroundColor: "rgba(0, 0, 0, 0)",
        backgroundImage: "none",
        borderTopWidth: "0px",
        borderRightWidth: "0px",
        borderBottomWidth: "0px",
        borderLeftWidth: "0px",
        boxShadow: "none",
        overflowX: "visible",
        overflowY: "visible",
        textOverflow: "clip",
        textDecorationLine: "none",
      };
    },
    innerWidth: 800,
    innerHeight: 600,
    scrollX: 0,
    scrollY: 0,
    devicePixelRatio: 1,
  });

  try {
    const patches: DisplayListPatch[] = [];
    const s1El = fake<Element>(surface1);
    const s2El = fake<Element>(surface2);
    const host: CaptureHost = {
      surfaceOf(el) {
        if (el === s1El) return { id: 1, labelsInGlass: true, body: true };
        if (el === s2El) return { id: 2, labelsInGlass: true, body: true };
        return null;
      },
      surfaces: () => [s1El, s2El],
      surfaceRect: (el) => fake<ElStub>(el).rect,
      scriptedAnimations: () => [],
      send(patch) {
        patches.push(patch);
      },
      requestFrame() {},
      telemetry: createTelemetry({ enabled: false }),
    };

    const capture = createCapture(fake<HTMLElement>(root), host, { backdrop: [0, 0, 0, 1] });
    ops.length = 0;
    capture.flush();

    // Every initial lift write/remove MUST occur before the first style/bcr read, and all
    // restore writes MUST occur after the last style/bcr read (zero write-read interleaving!).
    const isRead = (o: string) => o.startsWith("style:") || o.startsWith("bcr:");
    const firstRead = ops.findIndex(isRead);
    let lastRead = -1;
    for (let i = ops.length - 1; i >= 0; i -= 1) {
      const op = ops[i];
      if (op && isRead(op)) {
        lastRead = i;
        break;
      }
    }
    expect(firstRead).toBeGreaterThan(0);
    const midWalkWrites = ops
      .slice(firstRead, lastRead + 1)
      .filter((o) => o.startsWith("write:") || o.startsWith("remove:"));
    expect(midWalkWrites).toEqual([]);
    // Both surfaces were restored cleanly after end().
    expect(surface1.hasAttribute("data-lg-labels")).toBe(true);
    expect(surface1.hasAttribute("data-lg-lifted")).toBe(false);
    expect(surface2.hasAttribute("data-lg-labels")).toBe(true);
    expect(surface2.hasAttribute("data-lg-lifted")).toBe(false);
    capture.destroy();
  } finally {
    for (const key of keys) {
      const desc = saved.get(key);
      if (desc) Object.defineProperty(globalThis, key, desc);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

// ---------------------------------------------------------------------------------------------
// sources.ts: pauses rAF loop when canvas source has refs === 0 and resumes on resourceOf()
// ---------------------------------------------------------------------------------------------

test("Sources pauses canvas rAF loop while unreferenced and resumes when re-captured", async () => {
  const savedRaf = globalThis.requestAnimationFrame;
  const savedCancelRaf = globalThis.cancelAnimationFrame;
  const savedVideo = globalThis.HTMLVideoElement;
  const savedCanvas = globalThis.HTMLCanvasElement;
  const savedIO = globalThis.IntersectionObserver;

  const rafQueue = new Map<number, FrameRequestCallback>();
  let nextRaf = 1;
  const FakeVideo = function FakeVideo() {};
  class FakeCanvas {
    width = 64;
    height = 64;
  }

  Object.assign(globalThis, {
    HTMLVideoElement: FakeVideo,
    HTMLCanvasElement: FakeCanvas,
    IntersectionObserver: undefined,
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      const id = nextRaf++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id: number) => {
      rafQueue.delete(id);
    },
  });

  try {
    const store = new BitmapStore(() => {});
    const sources = new Sources(
      store,
      () => {},
      () => {},
    );
    const canvas = fake<HTMLCanvasElement>(new FakeCanvas());
    const stop = sources.add(canvas);
    const res = sources.resourceOf(canvas, { width: 64, height: 64 });
    expect(res).not.toBeNull();
    if (!res) return;
    // Simulate first frame ready with 0 refs (canvas culled/off-window).
    store.replace(res, fake<ImageBitmap>({ width: 64, height: 64, close() {} }));
    expect(res.refs).toBe(0);

    // Run queued rAF: since state === "ready" && refs === 0, loop must NOT reschedule itself.
    const callbacks = [...rafQueue.values()];
    rafQueue.clear();
    for (const cb of callbacks) cb(16);
    expect(rafQueue.size).toBe(0);

    // Re-entering capture calls resourceOf(), which resumes the rAF loop immediately.
    sources.resourceOf(canvas, { width: 64, height: 64 });
    expect(rafQueue.size).toBe(1);

    stop();
    sources.dispose();
  } finally {
    Object.assign(globalThis, {
      requestAnimationFrame: savedRaf,
      cancelAnimationFrame: savedCancelRaf,
      HTMLVideoElement: savedVideo,
      HTMLCanvasElement: savedCanvas,
      IntersectionObserver: savedIO,
    });
  }
});

// ---------------------------------------------------------------------------------------------
// media.ts: exact-size createImageBitmap fast path
// ---------------------------------------------------------------------------------------------

test("bitmapOf omits resize options when source already matches target dimensions", async () => {
  const savedCreate = globalThis.createImageBitmap;
  const savedImage = globalThis.HTMLImageElement;
  const savedVideo = globalThis.HTMLVideoElement;
  const savedCanvas = globalThis.HTMLCanvasElement;

  class MockImage {
    constructor(
      readonly naturalWidth: number,
      readonly naturalHeight: number,
    ) {}
  }
  const Unmatched = function Unmatched() {};
  const calls: Array<ImageBitmapOptions | undefined> = [];

  Object.assign(globalThis, {
    HTMLImageElement: MockImage,
    HTMLVideoElement: Unmatched,
    HTMLCanvasElement: Unmatched,
    createImageBitmap: async (_src: ImageBitmapSource, opts?: ImageBitmapOptions) => {
      calls.push(opts);
      return fake<ImageBitmap>({ width: 200, height: 150, close() {} });
    },
  });

  try {
    const img = fake<HTMLImageElement>(new MockImage(200, 150));
    await bitmapOf(img, 200, 150);
    await bitmapOf(img, 100, 75);
    expect(calls[0]).toEqual({ premultiplyAlpha: "premultiply" });
    expect(calls[1]).toEqual({
      resizeWidth: 100,
      resizeHeight: 75,
      resizeQuality: "high",
      premultiplyAlpha: "premultiply",
    });
  } finally {
    Object.assign(globalThis, {
      createImageBitmap: savedCreate,
      HTMLImageElement: savedImage,
      HTMLVideoElement: savedVideo,
      HTMLCanvasElement: savedCanvas,
    });
  }
});

// ---------------------------------------------------------------------------------------------
// walk.ts + index.ts: transform-only slide translates subtree rigidly without restyling children
// ---------------------------------------------------------------------------------------------

test("transform-only slide on drawn container translates children rigidly without restyling descendants", () => {
  const keys = [
    "window",
    "document",
    "Element",
    "HTMLElement",
    "Node",
    "Text",
    "ShadowRoot",
    "SVGElement",
    "SVGSVGElement",
    "HTMLSlotElement",
    "HTMLImageElement",
    "HTMLVideoElement",
    "HTMLCanvasElement",
    "HTMLInputElement",
    "HTMLTextAreaElement",
    "HTMLSelectElement",
    "HTMLLIElement",
    "HTMLOListElement",
    "KeyframeEffect",
    "MutationObserver",
    "ResizeObserver",
    "matchMedia",
    "getComputedStyle",
    "requestIdleCallback",
    "cancelIdleCallback",
    "innerWidth",
    "innerHeight",
    "scrollX",
    "scrollY",
    "devicePixelRatio",
  ] as const;
  const saved = new Map<string, PropertyDescriptor | undefined>(
    keys.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]),
  );

  const callbacks: MutationCallback[] = [];
  class NodeStub {
    readonly nodeType = 1;
    parentElement: ElStub | null = null;
    parentNode: NodeStub | null = null;
    readonly childNodes: NodeStub[] = [];
    isConnected = true;
  }
  class ElStub extends NodeStub {
    readonly tagName = "DIV";
    readonly attrs = new Map<string, string>();
    shadowRoot = null;
    assignedSlot = null;
    scrollLeft = 0;
    scrollTop = 0;
    transform = "none";
    bg = "rgba(0, 0, 0, 0)";
    constructor(
      readonly name: string,
      public rect: Rect,
    ) {
      super();
    }
    append(...children: ElStub[]) {
      for (const c of children) {
        c.parentElement = this;
        c.parentNode = this;
        this.childNodes.push(c);
      }
    }
    contains(other: NodeStub | null) {
      for (let at = other; at; at = at.parentNode) if (at === this) return true;
      return false;
    }
    hasAttribute(name: string) {
      return this.attrs.has(name);
    }
    getAttribute(name: string) {
      return this.attrs.get(name) ?? null;
    }
    setAttribute(name: string, value: string) {
      this.attrs.set(name, value);
    }
    removeAttribute(name: string) {
      this.attrs.delete(name);
    }
    closest() {
      return null;
    }
    matches() {
      return false;
    }
    addEventListener() {}
    getBoundingClientRect() {
      const { x, y, width, height } = this.rect;
      return { x, y, left: x, top: y, right: x + width, bottom: y + height, width, height };
    }
  }
  const Unmatched = function Unmatched() {};
  class Obs {
    constructor(cb?: MutationCallback) {
      if (cb && callbacks.length === 0) callbacks.push(cb);
    }
    observe() {}
    disconnect() {}
  }

  const root = new ElStub("root", { x: 0, y: 0, width: 400, height: 800 });
  const card = new ElStub("card", { x: 0, y: 0, width: 300, height: 400 });
  card.transform = "matrix(1, 0, 0, 1, 0, 0)";
  card.attrs.set("style", "transform: translate3d(0px, 0px, 0)");
  const child = new ElStub("child", { x: 20, y: 20, width: 100, height: 100 });
  child.bg = "rgb(10, 20, 30)";
  const grand = new ElStub("grand", { x: 30, y: 30, width: 50, height: 50 });
  grand.bg = "rgb(40, 50, 60)";
  const surface = new ElStub("glass", { x: 0, y: 0, width: 400, height: 120 });
  child.append(grand);
  card.append(child);
  root.append(card, surface);

  const styleReads: string[] = [];
  Object.assign(globalThis, {
    window: {
      addEventListener() {},
      removeEventListener() {},
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    },
    document: {
      documentElement: root,
      body: root,
      visibilityState: "visible",
      addEventListener() {},
      createRange: () => ({ selectNodeContents() {}, getClientRects: () => [] }),
    },
    Node: NodeStub,
    Element: ElStub,
    HTMLElement: ElStub,
    Text: Unmatched,
    ShadowRoot: Unmatched,
    SVGElement: Unmatched,
    SVGSVGElement: Unmatched,
    HTMLSlotElement: Unmatched,
    HTMLImageElement: Unmatched,
    HTMLVideoElement: Unmatched,
    HTMLCanvasElement: Unmatched,
    HTMLInputElement: Unmatched,
    HTMLTextAreaElement: Unmatched,
    HTMLSelectElement: Unmatched,
    HTMLLIElement: Unmatched,
    HTMLOListElement: Unmatched,
    KeyframeEffect: Unmatched,
    MutationObserver: Obs,
    ResizeObserver: Obs,
    matchMedia: () => ({ addEventListener() {} }),
    requestIdleCallback: () => 1,
    cancelIdleCallback: () => {},
    getComputedStyle: (el: ElStub) => {
      styleReads.push(el.name);
      return {
        display: "block",
        position: "static",
        visibility: "visible",
        contentVisibility: "visible",
        opacity: "1",
        transform: el.transform,
        scale: "none",
        rotate: "none",
        translate: "none",
        zoom: "1",
        zIndex: "auto",
        filter: "none",
        contain: "none",
        isolation: "auto",
        mixBlendMode: "normal",
        backgroundColor: el.bg,
        backgroundImage: "none",
        borderTopWidth: "0px",
        borderRightWidth: "0px",
        borderBottomWidth: "0px",
        borderLeftWidth: "0px",
        borderTopLeftRadius: "0px",
        borderTopRightRadius: "0px",
        borderBottomRightRadius: "0px",
        borderBottomLeftRadius: "0px",
        boxShadow: "none",
        overflowX: "visible",
        overflowY: "visible",
        textOverflow: "clip",
        textDecorationLine: "none",
      };
    },
    innerWidth: 400,
    innerHeight: 800,
    scrollX: 0,
    scrollY: 0,
    devicePixelRatio: 1,
  });

  try {
    const patches: DisplayListPatch[] = [];
    const glassEl = fake<Element>(surface);
    const host: CaptureHost = {
      surfaceOf: (el) => (el === glassEl ? { id: 1, labelsInGlass: false, body: true } : null),
      surfaces: () => [glassEl],
      surfaceRect: (el) => fake<ElStub>(el).rect,
      scriptedAnimations: () => [],
      send: (patch) => patches.push(patch),
      requestFrame() {},
      telemetry: createTelemetry({ enabled: false }),
    };

    const capture = createCapture(fake<HTMLElement>(root), host, { backdrop: [0, 0, 0, 1] });
    capture.flush();
    expect(patches).toHaveLength(1);
    patches.length = 0;
    styleReads.length = 0;

    // Pure translation slide of `card` by +40px in x: should NOT call getComputedStyle on `child` or `grand`.
    const prevStyle = card.getAttribute("style");
    card.transform = "matrix(1, 0, 0, 1, 40, 0)";
    card.attrs.set("style", "transform: translate3d(40px, 0px, 0)");
    card.rect = { x: 40, y: 0, width: 300, height: 400 };
    child.rect = { x: 60, y: 20, width: 100, height: 100 };
    grand.rect = { x: 70, y: 30, width: 50, height: 50 };
    callbacks[0]?.(
      [
        fake<MutationRecord>({
          type: "attributes",
          attributeName: "style",
          oldValue: prevStyle,
          target: card,
        }),
      ],
      fake<MutationObserver>({}),
    );
    capture.flush();

    expect(styleReads).toEqual(["card"]);
    expect(patches).toHaveLength(1);
    const xs = patches[0]?.upsert.map((item) => item.rect.x).sort((a, b) => a - b);
    expect(xs).toEqual([60, 70]);

    // Scale change on `card` MUST fail `sameWalk` and fall back to deep walk of descendants.
    patches.length = 0;
    styleReads.length = 0;
    const prevStyle2 = card.getAttribute("style");
    card.transform = "matrix(0.5, 0, 0, 0.5, 40, 0)";
    card.attrs.set("style", "transform: translate3d(40px, 0px, 0) scale(0.5)");
    card.rect = { x: 40, y: 0, width: 150, height: 200 };
    child.rect = { x: 50, y: 10, width: 50, height: 50 };
    grand.rect = { x: 55, y: 15, width: 25, height: 25 };
    callbacks[0]?.(
      [
        fake<MutationRecord>({
          type: "attributes",
          attributeName: "style",
          oldValue: prevStyle2,
          target: card,
        }),
      ],
      fake<MutationObserver>({}),
    );
    capture.flush();

    expect(styleReads).toContain("child");
    expect(styleReads).toContain("grand");
    expect(patches).toHaveLength(1);
    capture.destroy();
  } finally {
    for (const key of keys) {
      const desc = saved.get(key);
      if (desc) Object.defineProperty(globalThis, key, desc);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
