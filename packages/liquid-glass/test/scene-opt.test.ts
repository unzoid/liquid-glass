// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import type { Capture } from "../src/capture";
import {
  adaptMaterial,
  combineLevels,
  hear,
  initialAdapt,
  meaningfulChange,
  stepAdapt,
} from "../src/core/adapt";
import { REFLECTION_REACH, backdropMargin, shapesOverhang } from "../src/core/backdrop";
import { parseColor } from "../src/core/color";
import { concentricRadii, fitRadii, resolveRadii } from "../src/core/geometry";
import { resolveMaterial } from "../src/core/material";
import {
  createSpring,
  cubicBezier,
  saveSprings,
  solveSpring,
  springTo,
  stepSpring,
} from "../src/core/spring";
import type { RenderClient } from "../src/render/client";
import { createDragPad } from "../src/scene/ios/drag-pad";
import { glideKeyframes } from "../src/scene/ios/glide";
import { restingRoom } from "../src/scene/ios/room";
import { RESTING_ANGLE, lightAngle, subscribeLight } from "../src/scene/light";
import { createPacer } from "../src/scene/pacer";
import { createGlassScene, primeEngineModules } from "../src/scene/scene";
import { rankSurfaces } from "../src/scene/stacking";
import { computedRadii, deliveredBox, opacityProduct, siblingStyles } from "../src/scene/surface";
import { createTelemetry } from "../src/scene/telemetry";
import { createTripwire } from "../src/scene/tripwire";

const hosts: HTMLElement[] = [];

afterEach(() => {
  for (const host of hosts.splice(0)) host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("core math parity", () => {
  test("stepSpring matches solveSpring across underdamped, critical, overdamped, and clamped regimes", () => {
    const configs = [
      { dampingRatio: 0.65, response: 0.35 },
      { dampingRatio: 1, response: 0.3 },
      { dampingRatio: 1.4, response: 0.4 },
      { dampingRatio: 0.7, response: 0.25, clamp: true },
    ];
    for (const params of configs) {
      const s = createSpring(0);
      springTo(s, 100, params, 12);
      const x0 = s.value - s.target;
      const expected = solveSpring(params, x0, s.velocity, 1 / 60);
      stepSpring(s, 1 / 60);
      if (params.clamp && expected.offset === 0) {
        expect(s.value).toBe(100);
        expect(s.active).toBe(false);
      } else {
        expect(s.value).toBe(100 + expected.offset);
        expect(s.velocity).toBe(expected.velocity);
      }
    }
  });

  test("saveSprings round-trips active and resting springs without mutating originals", () => {
    const a = createSpring(10);
    const b = createSpring(20);
    springTo(a, 80, { dampingRatio: 0.75, response: 0.3 }, 5);
    const restore = saveSprings([a, b]);
    const snapA = { ...a };
    const snapB = { ...b };
    stepSpring(a, 1 / 30);
    springTo(b, 50, { dampingRatio: 1, response: 0.2 });
    stepSpring(b, 1 / 30);
    expect(a.value).not.toBe(snapA.value);
    expect(b.active).toBe(true);
    restore();
    expect(a).toEqual(snapA);
    expect(b).toEqual(snapB);
  });

  test("cubicBezier matches reference evaluation and boundaries", () => {
    const ease = [0.25, 0.1, 0.25, 1] as const;
    expect(cubicBezier(ease, 0)).toBe(0);
    expect(cubicBezier(ease, 1)).toBe(1);
    expect(cubicBezier([0, 0, 1, 1], 0.37)).toBeCloseTo(0.37, 6);
    expect(cubicBezier(ease, 0.5)).toBeGreaterThan(0.5);
  });

  test("fitRadii, resolveRadii, and concentricRadii match exact geometry rules", () => {
    expect(fitRadii([40, 40, 40, 40], { width: 60, height: 40 })).toEqual([20, 20, 20, 20]);
    expect(fitRadii([-5, 10, 10, 10], { width: 100, height: 100 })).toEqual([0, 10, 10, 10]);
    expect(resolveRadii(40, { width: 60, height: 40 })).toEqual([20, 20, 20, 20]);
    expect(resolveRadii("capsule", { width: 120, height: 32 })).toEqual([16, 16, 16, 16]);
    expect(
      concentricRadii(
        { x: 6, y: 6, width: 188, height: 44 },
        { width: 200, height: 200 },
        [32, 32, 32, 32],
        [13, 13, 13, 13],
      ),
    ).toEqual([26, 26, 13, 13]);
    expect(
      concentricRadii(
        { x: 4, y: 4, width: 100, height: 30 },
        { width: 108, height: 200 },
        [28, 28, 28, 28],
        [12, 12, 12, 12],
      ),
    ).toEqual([24, 24, 6, 6]);
  });

  test("resolveMaterial preserves control, panel, dark-face, and floating properties", () => {
    const control = resolveMaterial({
      kind: "regular",
      appearance: "light",
      width: 48,
      height: 36,
      tint: null,
    });
    expect(control.shadow).toEqual({ x: 0, y: 7, blur: 4.4, spread: 0, color: [0, 0, 0, 0.012] });
    const panel = resolveMaterial({
      kind: "regular",
      appearance: "dark",
      width: 300,
      height: 240,
      tint: null,
    });
    expect(panel.shadow).toEqual({ x: 0, y: 8, blur: 24, spread: 0, color: [0, 0, 0, 0.06] });
    expect(panel.frost).toBe(10);
    expect(panel.lift).toBeCloseTo(30 / 255, 10);
    expect(panel.gain).toBe(0.83);
    expect(panel.curve).toBe(0.405);
    const floating = resolveMaterial({
      kind: "clear",
      appearance: "dark",
      width: 240,
      height: 180,
      tint: null,
      floating: true,
    });
    expect(floating.shadow).toEqual({ x: 0, y: 8, blur: 48, spread: 0, color: [0, 0, 0, 0.18] });
    expect(floating.frost).toBe(3);
  });

  test("parseColor fast paths cover hex, rgb/srgb, named, hsl, oklab/oklch, and color-mix", () => {
    expect(parseColor("#f80")).toEqual([1, 0x88 / 255, 0, 1]);
    expect(parseColor("#0f08")).toEqual([0, 1, 0, 0x88 / 255]);
    expect(parseColor("#11223344")).toEqual([0x11 / 255, 0x22 / 255, 0x33 / 255, 0x44 / 255]);
    expect(parseColor("rgba(255, 0, 128, 0.5)")).toEqual([1, 0, 128 / 255, 0.5]);
    expect(parseColor("color(srgb 0.2 0.4 0.6 / 50%)")).toEqual([0.2, 0.4, 0.6, 0.5]);

    // Named colors and prototype safety.
    expect(parseColor("white")).toEqual([1, 1, 1, 1]);
    expect(parseColor("REBECCAPURPLE")).toEqual([102 / 255, 51 / 255, 153 / 255, 1]);
    expect(parseColor("toString")).toBeNull();

    // HSL (comma, space/slash, units).
    const hslGreen = parseColor("hsl(120, 100%, 50%)");
    expect(hslGreen?.[0]).toBeCloseTo(0, 6);
    expect(hslGreen?.[1]).toBeCloseTo(1, 6);
    expect(hslGreen?.[2]).toBeCloseTo(0, 6);
    expect(hslGreen?.[3]).toBe(1);
    const hslBlue = parseColor("hsl(0.6666666667turn 100% 50% / 50%)");
    expect(hslBlue?.[0]).toBeCloseTo(0, 5);
    expect(hslBlue?.[1]).toBeCloseTo(0, 5);
    expect(hslBlue?.[2]).toBeCloseTo(1, 5);
    expect(hslBlue?.[3]).toBeCloseTo(0.5, 6);
    const hslGrad = parseColor("hsla(200grad, 100%, 50%, 0.25)");
    expect(hslGrad?.[0]).toBeCloseTo(0, 5);
    expect(hslGrad?.[1]).toBeCloseTo(1, 5);
    expect(hslGrad?.[2]).toBeCloseTo(1, 5);
    expect(hslGrad?.[3]).toBeCloseTo(0.25, 6);

    // OKLab / OKLCH (in-gamut parity + out-of-gamut fallback).
    const labWhite = parseColor("oklab(100% 0 0)");
    expect(labWhite?.[0]).toBeCloseTo(1, 4);
    expect(labWhite?.[1]).toBeCloseTo(1, 4);
    expect(labWhite?.[2]).toBeCloseTo(1, 4);
    expect(labWhite?.[3]).toBe(1);
    const lchMid = parseColor("oklch(0.6 0.1 240deg / 80%)");
    expect(lchMid).not.toBeNull();
    expect(lchMid?.[2]).toBeGreaterThan(lchMid?.[0] ?? 1);
    expect(lchMid?.[3]).toBeCloseTo(0.8, 6);
    // Out-of-sRGB-gamut OKLCH defers to canvas (null in jsdom without 2D canvas).
    expect(parseColor("oklch(0.7 0.35 140)")).toBeNull();

    // color-mix(in srgb, ...) and color-mix(in oklab, ...).
    const mixHalf = parseColor("color-mix(in srgb, white 50%, transparent)");
    expect(mixHalf).toEqual([1, 1, 1, 0.5]);
    const mixSub100 = parseColor("color-mix(in srgb, 20% red, blue 30%)");
    expect(mixSub100?.[0]).toBeCloseTo(0.4, 6);
    expect(mixSub100?.[1]).toBeCloseTo(0, 6);
    expect(mixSub100?.[2]).toBeCloseTo(0.6, 6);
    expect(mixSub100?.[3]).toBeCloseTo(0.5, 6);
    const mixNested = parseColor("color-mix(in srgb, color-mix(in srgb, #fff, #000) 50%, #fff)");
    expect(mixNested?.[0]).toBeCloseTo(0.75, 6);
    const mixOklab = parseColor("color-mix(in oklab, white 50%, black)");
    expect(mixOklab).not.toBeNull();
    // OKLab L=0.5 corresponds to linear ~0.125 -> sRGB ~0.389.
    expect(mixOklab?.[0]).toBeCloseTo(0.389, 2);
    expect(mixOklab?.[1]).toBeCloseTo(0.389, 2);
    expect(mixOklab?.[2]).toBeCloseTo(0.389, 2);
    expect(mixOklab?.[3]).toBe(1);
  });

  test("adaptMaterial, hear, combineLevels, and settled stepAdapt preserve exact math", () => {
    const base = resolveMaterial({
      kind: "clear",
      appearance: "dark",
      width: 120,
      height: 44,
      tint: null,
    });
    const levels = { luma: 0.8, contrast: 0.5, bright: 0.6, detail: 0.3 };
    const adapted = adaptMaterial(base, levels, "dark", 1);
    expect(adapted.dim * 128).toBe(Math.round(adapted.dim * 128));
    expect(adapted.frost).toBeGreaterThan(0);

    const input = { kind: "clear", appearance: "dark", flips: false } as const;
    const h1 = hear(initialAdapt("dark"), input, levels);
    const h2 = hear(h1, input, { luma: 0.2, contrast: 0.1, bright: 0.1, detail: 0 });
    expect(h2.heard?.luma).toBeCloseTo(0.8 + (0.2 - 0.8) * 0.45, 10);

    const combined = combineLevels([
      { levels, weight: 3 },
      { levels: { luma: 0.2, contrast: 0.1, bright: 0.2, detail: 0.1 }, weight: 1 },
    ]);
    expect(combined?.luma).toBeCloseTo(0.65, 10);
    expect(meaningfulChange(input, "dark", levels, { ...levels, luma: 0.8 })).toBe(false);

    const settled = stepAdapt(
      { ...initialAdapt("dark"), target: levels, shown: levels },
      input,
      1 / 60,
      false,
    );
    expect(settled.moving).toBe(false);
    expect(settled.state.shown).toBe(levels);
  });

  test("backdropMargin and shapesOverhang preserve exact reach across roles", () => {
    const base = {
      rect: { x: 0, y: 0, width: 100, height: 40 },
      radii: [12, 12, 12, 12] as const,
      lift: 0.8,
      magnify: 1,
      alpha: 1,
      merge: 0,
      tint: null,
      light: 0,
    };
    expect(backdropMargin({ ...base, role: "body" })).toBe(4 + REFLECTION_REACH);
    expect(
      backdropMargin({ ...base, role: "body", rect: { x: 0, y: 0, width: 400, height: 320 } }),
    ).toBe(4 + 0.25 * 320);
    expect(backdropMargin({ ...base, role: "thumb", expansion: 1.1 })).toBeCloseTo(
      4 + Math.abs(50 - 41 * 1.1) * 0.8,
      10,
    );
    expect(
      backdropMargin({ ...base, role: "lens", selectionLens: "tab", expansion: 1.2 }),
    ).toBeCloseTo(4 + (9 * 1.2 + 40 / 19) * 0.8, 10);
    expect(backdropMargin({ ...base, role: "lens" })).toBeCloseTo(
      4 + (0.055 + 0.046) * 40 * 0.8,
      10,
    );
    expect(backdropMargin({ ...base, role: "pill", magnify: 0.5 })).toBeCloseTo(4 + 50, 10);
    expect(backdropMargin({ ...base, role: "slider" })).toBe(4);

    const over = shapesOverhang(
      [{ ...base, role: "lens", rect: { x: -12, y: 0, width: 40, height: 40 }, lift: 1 }],
      { width: 100, height: 40 },
    );
    expect(over.x).toBeGreaterThan(12);
    expect(over.y).toBeGreaterThan(0);
  });
});

describe("surface, stacking, and iOS helpers", () => {
  test("computedRadii and deliveredBox preserve exact box and radius math", () => {
    const el = document.createElement("div");
    el.style.borderTopLeftRadius = "0px";
    el.style.borderTopRightRadius = "12px";
    el.style.borderBottomRightRadius = "50%";
    el.style.borderBottomLeftRadius = "18px 6px";
    expect(computedRadii(el.style, 100, 40)).toEqual([0, 12, 20, 6]);

    const canvas = document.createElement("canvas");
    canvas.width = 200;
    canvas.height = 100;
    canvas.style.width = "100px";
    canvas.style.height = "50px";
    const boxes = [
      { pixels: { width: 100, height: 50 }, frame: 2 },
      { pixels: { width: 200, height: 100 }, frame: 4 },
    ];
    expect(deliveredBox(canvas, boxes, 5, 2)).toBe(1);
    canvas.width = 180;
    canvas.height = 90;
    // Matches style size (100*1.8) vs dpr 2 -> differs from style (200x100), matches presented frame.
    expect(deliveredBox(canvas, boxes, 3, 2)).toBe(0);
    expect(deliveredBox(canvas, boxes, 5, 2)).toBe(1);
    // Matches current style size * dpr (200x100 at dpr=2) when not matching any pending box -> -1.
    canvas.width = 160;
    canvas.height = 80;
    canvas.style.width = "80px";
    canvas.style.height = "40px";
    expect(deliveredBox(canvas, boxes, 5, 2)).toBe(-1);
  });

  test("siblingStyles fast path and full transform composition", () => {
    const makeStyle = (init: Partial<CSSStyleDeclaration>): CSSStyleDeclaration => {
      const style = document.createElement("div").style;
      Object.assign(style, init);
      return style;
    };
    const simple = makeStyle({
      translate: "none",
      rotate: "none",
      scale: "none",
      transform: "matrix(1, 0, 0, 1, 10, 20)",
      transformOrigin: "50px 20px",
      position: "relative",
      zIndex: "2",
      opacity: "0.8",
      visibility: "visible",
    });
    expect(siblingStyles(simple, { width: 100, height: 40 }, [10, 10, 10, 5])).toEqual({
      position: "absolute",
      zIndex: "2",
      transform: "matrix(1, 0, 0, 1, 10, 20)",
      transformOrigin: "55px 30px 0px",
      opacity: "0.8",
      visibility: "visible",
    });

    const full = makeStyle({
      translate: "50% -10px",
      rotate: "z 45deg",
      scale: "2 1.5",
      transform: "none",
      transformOrigin: "10px 20px 5px",
      position: "fixed",
      zIndex: "2",
      opacity: "0.8",
      visibility: "visible",
    });
    expect(siblingStyles(full, { width: 100, height: 40 }, [4, 4, 4, 6])).toEqual({
      position: "fixed",
      zIndex: "2",
      transform: "translate3d(50px, -10px, 0px) rotate3d(0, 0, 1, 45deg) scale3d(2, 1.5, 1)",
      transformOrigin: "16px 24px 5px",
      opacity: "0.8",
      visibility: "visible",
    });
  });

  test("opacityProduct, rankSurfaces, restingRoom, and glideKeyframes thinning", () => {
    const parent = document.createElement("div");
    parent.style.opacity = "0.5";
    const child = document.createElement("div");
    child.style.opacity = "0.5";
    parent.append(child);
    document.body.append(parent);
    hosts.push(parent);

    const cache = new Map<Element, number>();
    expect(opacityProduct(child, cache)).toBeCloseTo(0.25, 6);
    expect(rankSurfaces([])).toEqual(new Map());
    expect(rankSurfaces([child])).toEqual(new Map([[child, 1]]));

    // Default restingRoom reuses a single frozen/shared object.
    expect(restingRoom(0)).toBe(restingRoom(0));
    expect(restingRoom(40).x).toBeGreaterThan(restingRoom(0).x);

    // Linearly spaced transform samples thin down to endpoints; shape changes are never collapsed.
    const linear = Array.from({ length: 10 }, (_, i) => ({
      at: i * 10,
      style: { transform: `translate3d(${i * 10}px, 0px, 0px)`, opacity: String(i / 10) },
    }));
    const thinned = glideKeyframes(linear);
    expect(thinned).not.toBeNull();
    if (!thinned) return;
    expect(thinned).toHaveLength(2);
    expect(thinned[0]?.offset).toBe(0);
    expect(thinned[1]?.offset).toBe(1);

    const shapeChange = [
      { at: 0, style: { transform: "none" } },
      { at: 10, style: { transform: "translate3d(5px, 0px, 0px)" } },
      { at: 20, style: { transform: "translate3d(10px, 0px, 0px)" } },
    ];
    expect(glideKeyframes(shapeChange)).toHaveLength(3);
  });
});

describe("scene & mobile optimizations", () => {
  test("handle.update (incl. overhangY), configure, steadyUpdate, and sameMaterial identity", async () => {
    const root = document.body.appendChild(document.createElement("div"));
    hosts.push(root);
    const el = root.appendChild(document.createElement("div"));
    Object.defineProperties(el, { offsetWidth: { value: 120 }, offsetHeight: { value: 44 } });
    el.getBoundingClientRect = () => new DOMRect(10, 10, 120, 44);

    let frames: Parameters<RenderClient["frame"]>[0][] = [];
    let drawNowFn: () => void = () => {};
    const backdropHolder: {
      cb:
        | ((
            samples: {
              id: number;
              luma: number;
              contrast: number;
              bright: number;
              detail: number;
            }[],
          ) => void)
        | null;
    } = { cb: null };
    const fakeClient: RenderClient = {
      attach: vi.fn(),
      detach: vi.fn(),
      display: vi.fn(),
      frame: (update) => frames.push(update),
      prepare: vi.fn(),
      inFlight: () => 0,
      onPresented: () => () => {},
      onBackdrop: (cb) => {
        backdropHolder.cb = cb;
        return () => {
          backdropHolder.cb = null;
        };
      },
      dispose: vi.fn(),
    };
    const fakeCapture: Capture = {
      flush: vi.fn(),
      scrollDeltas: () => new Float32Array(0),
      scrolledFrom: () => false,
      invalidate: vi.fn(),
      addSource: () => () => {},
      scrollerOf: () => null,
      settled: () => true,
      destroy: vi.fn(),
    };
    primeEngineModules(
      (opts) => {
        drawNowFn = () => opts.onReady();
        return fakeClient;
      },
      () => fakeCapture,
    );

    vi.spyOn(globalThis, "requestAnimationFrame").mockReturnValue(1);
    const scene = createGlassScene({ root, material: "regular", appearance: "light" });
    try {
      const surface = scene.addSurface(el, {
        radius: [12, 12, 12, 12],
        smoothing: 1,
        overhangY: 8,
      });
      await Promise.resolve();
      const first = frames.at(-1);
      expect(first?.surfaces[0]?.shapes).toBeDefined();
      expect(first?.surfaces[0]?.material).toBeDefined();
      frames = [];

      // No-op update with equivalent radius array and overhangY skips resending shapes/material.
      surface.update({ radius: [12, 12, 12, 12], smoothing: 1, shadowLift: 0, overhangY: 8 });
      drawNowFn();
      expect(frames[0]?.surfaces[0]?.shapes).toBeUndefined();
      expect(frames[0]?.surfaces[0]?.material).toBeUndefined();

      // Updating only shadowLift resends material without rebuilding/resending shapes.
      surface.update({ shadowLift: 0.5 });
      drawNowFn();
      expect(frames[1]?.surfaces[0]?.shapes).toBeUndefined();
      expect(frames[1]?.surfaces[0]?.material).toBeDefined();

      // Deleting a non-existent shape layer does not resend shapes.
      surface.setShapes([], "missing");
      drawNowFn();
      expect(frames[2]?.surfaces[0]?.shapes).toBeUndefined();

      // No-op configure does not invalidate material and reuses steadyUpdate & viewport.
      scene.configure({ material: "regular", appearance: "light" });
      drawNowFn();
      expect(frames[3]?.surfaces[0]?.material).toBeUndefined();
      expect(frames[3]?.surfaces[0]).toBe(frames[2]?.surfaces[0]);
      expect(frames[3]?.viewport).toBe(frames[2]?.viewport);

      // Tiny backdrop sample below quantization step keeps material identity (no redundant clone).
      backdropHolder.cb?.([{ id: 1, luma: 0.5, contrast: 0.2, bright: 0.3, detail: 0.1 }]);
      drawNowFn();
      const afterFirstSample = frames.at(-1)?.surfaces[0]?.material;
      backdropHolder.cb?.([
        { id: 1, luma: 0.5001, contrast: 0.2001, bright: 0.3001, detail: 0.1001 },
      ]);
      drawNowFn();
      expect(frames.at(-1)?.surfaces[0]?.material).toBeUndefined();
      expect(afterFirstSample).toBeDefined();
    } finally {
      scene.destroy();
    }
  });

  test("scene.layoutChanged inside stepMotion uses pre-step snapshot without reading animation.playState", async () => {
    const root = document.body.appendChild(document.createElement("div"));
    hosts.push(root);
    const el = root.appendChild(document.createElement("div"));
    Object.defineProperties(el, { offsetWidth: { value: 100 }, offsetHeight: { value: 40 } });
    el.getBoundingClientRect = () => new DOMRect(0, 0, 100, 40);

    class FakeKeyframeEffect {
      readonly target: Element;
      constructor(target: Element) {
        this.target = target;
      }
    }
    vi.stubGlobal("KeyframeEffect", FakeKeyframeEffect);
    let playStateReads = 0;
    const fakeAnim = {
      id: "",
      effect: new FakeKeyframeEffect(el),
      addEventListener() {},
      get playState() {
        playStateReads += 1;
        return "running";
      },
    };
    const origDesc = Object.getOwnPropertyDescriptor(document, "getAnimations");
    Object.defineProperty(document, "getAnimations", {
      configurable: true,
      value: () => [fakeAnim],
    });

    let drawNowFn = () => {};
    const fakeClient: RenderClient = {
      attach: vi.fn(),
      detach: vi.fn(),
      display: vi.fn(),
      frame: vi.fn(),
      prepare: vi.fn(),
      inFlight: () => 0,
      onPresented: () => () => {},
      onBackdrop: () => () => {},
      dispose: vi.fn(),
    };
    const fakeCapture: Capture = {
      flush: vi.fn(),
      scrollDeltas: () => new Float32Array(0),
      scrolledFrom: () => false,
      invalidate: vi.fn(),
      addSource: () => () => {},
      scrollerOf: () => null,
      settled: () => true,
      destroy: vi.fn(),
    };
    primeEngineModules(
      (opts) => {
        drawNowFn = () => opts.onReady();
        return fakeClient;
      },
      () => fakeCapture,
    );
    vi.spyOn(globalThis, "requestAnimationFrame").mockReturnValue(1);

    const scene = createGlassScene({ root });
    try {
      scene.addSurface(el);
      await Promise.resolve();
      let readsDuringMotion = 0;
      const remove = scene.animate(() => {
        // Simulate a motion callback writing inline styles then checking layoutChanged.
        el.style.transform = "translate3d(2px, 0px, 0px)";
        const before = playStateReads;
        void scene.layoutChanged;
        void scene.layoutChanged;
        readsDuringMotion += playStateReads - before;
        return false;
      });
      drawNowFn();
      expect(readsDuringMotion).toBe(0);
      remove();
    } finally {
      scene.destroy();
      if (origDesc) {
        Object.defineProperty(document, "getAnimations", origDesc);
      } else {
        delete (document as { getAnimations?: unknown }).getAnimations;
      }
    }
  });

  test("ResizeObserver batches holdPicture reads before DOM style writes across multiple surfaces", async () => {
    const events: string[] = [];
    const roHolder: { cb: ResizeObserverCallback | null } = { cb: null };
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: ResizeObserverCallback) {
          roHolder.cb = cb;
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(pointer: coarse)",
      addEventListener() {},
      removeEventListener() {},
    }));
    vi.spyOn(globalThis, "requestAnimationFrame").mockReturnValue(1);

    const root = document.body.appendChild(document.createElement("div"));
    hosts.push(root);
    const leftValues = [10, 10];
    const els = [0, 1].map((idx) => {
      const el = root.appendChild(document.createElement("div"));
      Object.defineProperties(el, {
        offsetWidth: { value: 100 },
        offsetHeight: { value: 40 },
        offsetLeft: {
          get() {
            events.push(`read:${idx}`);
            return leftValues[idx];
          },
        },
        offsetTop: { value: 20 },
      });
      el.getBoundingClientRect = () => new DOMRect(10, 20, 100, 40);
      return el;
    });

    const fakeClient: RenderClient = {
      attach: vi.fn(),
      detach: vi.fn(),
      display: vi.fn(),
      frame: vi.fn(),
      prepare: vi.fn(),
      inFlight: () => 0,
      onPresented: () => () => {},
      onBackdrop: () => () => {},
      dispose: vi.fn(),
    };
    const fakeCapture: Capture = {
      flush: vi.fn(),
      scrollDeltas: () => new Float32Array(0),
      scrolledFrom: () => false,
      invalidate: vi.fn(),
      addSource: () => () => {},
      scrollerOf: () => null,
      settled: () => true,
      destroy: vi.fn(),
    };
    let drawNowFn = () => {};
    primeEngineModules(
      (opts) => {
        drawNowFn = () => opts.onReady();
        return fakeClient;
      },
      () => fakeCapture,
    );

    const scene = createGlassScene({ root });
    try {
      for (const el of els) scene.addSurface(el);
      await Promise.resolve();
      drawNowFn();

      els.forEach((el, idx) => {
        const canvas = el.querySelector("canvas");
        if (!canvas) throw new Error("expected canvas");
        const origStyle = canvas.style;
        let currentLeft = origStyle.left;
        Object.defineProperty(origStyle, "left", {
          configurable: true,
          get: () => currentLeft,
          set: (v: string) => {
            events.push(`write:${idx}`);
            currentLeft = v;
          },
        });
        leftValues[idx] = 30;
      });
      events.length = 0;

      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const entries = els.map((target) => ({ target }) as unknown as ResizeObserverEntry);
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      roHolder.cb?.(entries, {} as ResizeObserver);

      const lastRead = Math.max(events.lastIndexOf("read:0"), events.lastIndexOf("read:1"));
      const firstWrite = Math.min(events.indexOf("write:0"), events.indexOf("write:1"));
      expect(lastRead).toBeGreaterThanOrEqual(0);
      expect(firstWrite).toBeGreaterThan(lastRead);
    } finally {
      scene.destroy();
    }
  });

  test("pacer invokes park() when page becomes hidden so iOS rate hold is released", () => {
    let visibility: DocumentVisibilityState = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
    vi.spyOn(globalThis, "requestAnimationFrame").mockReturnValue(42);
    const cancelSpy = vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation(() => {});
    const park = vi.fn();

    const pacer = createPacer({
      gesture: true,
      telemetry: createTelemetry({ enabled: false }),
      sample: vi.fn(),
      wants: () => ({ draw: true, awake: true }),
      inFlight: () => 0,
      draw: () => true,
      step: vi.fn(),
      park,
    });
    try {
      pacer.wake();
      expect(pacer.running).toBe(true);
      visibility = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
      expect(pacer.running).toBe(false);
      expect(cancelSpy).toHaveBeenCalledWith(42);
      expect(park).toHaveBeenCalledTimes(1);
    } finally {
      pacer.destroy();
    }
  });

  test("drag-pad halves scrollLeft/scrollTop reads and ignores idle programmatic recentre", () => {
    vi.useFakeTimers();
    const host = document.body.appendChild(document.createElement("div"));
    hosts.push(host);
    host.getBoundingClientRect = () => new DOMRect(0, 0, 200, 44);

    const samplerHolder: { read: (() => void) | null } = { read: null };
    const wake = vi.fn();
    const move = vi.fn();
    const pad = createDragPad(
      host,
      { down: () => true, move, up: vi.fn() },
      {
        addSampler(read) {
          samplerHolder.read = read;
          return () => {
            samplerHolder.read = null;
          };
        },
        wake,
        telemetry: createTelemetry({ enabled: false }),
      },
    );

    const scroller = pad.element.firstElementChild;
    if (!(scroller instanceof HTMLElement)) throw new Error("expected scroller");
    let scrollReads = 0;
    let sLeft = scroller.scrollLeft;
    let sTop = scroller.scrollTop;
    Object.defineProperties(scroller, {
      scrollLeft: {
        get() {
          scrollReads += 1;
          return sLeft;
        },
        set(v: number) {
          sLeft = v;
        },
      },
      scrollTop: {
        get() {
          scrollReads += 1;
          return sTop;
        },
        set(v: number) {
          sTop = v;
        },
      },
    });

    const downEvent = new Event("pointerdown");
    Object.defineProperties(downEvent, {
      pointerType: { value: "touch" },
      clientX: { value: 10 },
      clientY: { value: 10 },
    });
    scroller.dispatchEvent(downEvent);
    expect(samplerHolder.read).not.toBeNull();

    scrollReads = 0;
    samplerHolder.read?.();
    expect(scrollReads).toBe(2);
    expect(move).not.toHaveBeenCalled();

    sLeft += 10;
    scrollReads = 0;
    samplerHolder.read?.();
    expect(scrollReads).toBe(2);
    expect(move).toHaveBeenCalledTimes(1);

    const upEvent = new Event("touchend");
    Object.defineProperty(upEvent, "targetTouches", { value: [] });
    scroller.dispatchEvent(upEvent);
    sLeft += 240;
    wake.mockClear();
    vi.advanceTimersByTime(200);
    scroller.dispatchEvent(new Event("scroll"));
    expect(wake).not.toHaveBeenCalled();

    pad.destroy();
  });

  test("subscribeLight skips idle stationary tilt wakeups and lightAngle matches geometry", () => {
    expect(lightAngle({}, 10, 10)).toBe(RESTING_ANGLE);
    expect(lightAngle({ pointer: { x: 10, y: 10 } }, 10, 10)).toBe(RESTING_ANGLE);
    expect(lightAngle({ pointer: { x: 20, y: 10 } }, 10, 10)).toBeCloseTo(0, 6);

    const wake = vi.fn();
    const sub = subscribeLight(window, wake);
    try {
      const fireOrient = (beta: number, gamma: number) => {
        const event = new Event("deviceorientation");
        Object.defineProperties(event, { beta: { value: beta }, gamma: { value: gamma } });
        window.dispatchEvent(event);
      };
      fireOrient(45, 0);
      expect(wake).toHaveBeenCalledTimes(1);
      fireOrient(45, 0);
      fireOrient(45.002, 0.001);
      expect(wake).toHaveBeenCalledTimes(1);
      fireOrient(50, 5);
      expect(wake).toHaveBeenCalledTimes(2);
    } finally {
      sub.release();
    }
  });

  test("tripwire skips redundant style writes when re-armed at the same scroll position", () => {
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    Object.defineProperty(document, "scrollingElement", {
      configurable: true,
      get: () => document.documentElement,
    });
    const tripwire = createTripwire(vi.fn());
    expect(tripwire).not.toBeNull();
    const marker = document.querySelector<HTMLElement>(".lg-tripwire");
    if (!marker) throw new Error("expected marker");
    let currentTop = 0;
    marker.getBoundingClientRect = () => new DOMRect(0, currentTop, 1, 8);

    let topWrites = 0;
    let heightWrites = 0;
    let topVal = "";
    let heightVal = "";
    Object.defineProperties(marker.style, {
      top: {
        configurable: true,
        get: () => topVal,
        set: (v: string) => {
          topWrites += 1;
          topVal = v;
          currentTop = parseFloat(v);
        },
      },
      height: {
        configurable: true,
        get: () => heightVal,
        set: (v: string) => {
          heightWrites += 1;
          heightVal = v;
        },
      },
    });

    tripwire?.arm();
    expect(topWrites).toBe(1);
    expect(heightWrites).toBe(1);

    tripwire?.arm();
    expect(topWrites).toBe(1);
    expect(heightWrites).toBe(1);

    tripwire?.destroy();
  });
});
