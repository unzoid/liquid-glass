import { expect, test } from "vite-plus/test";
import { REFLECTION_REACH } from "../src/core/backdrop";
import type { Material, Shape, SurfaceFrame } from "../src/protocol";
import { DisplayList } from "../src/render/display-list";
import {
  FrostCache,
  frostCell,
  frostTaps,
  gaussianLinearKernel,
  gaussianWeights,
} from "../src/render/frost";
import { DataTexture } from "../src/render/gl";
import { arrangeShapes, GlassPass, type GlassDraw } from "../src/render/glass";
import { BackdropMeter } from "../src/render/measure";
import { covers, joinExact, withBox, withPainted, type Box } from "../src/render/rect";
import { recordingGl } from "./gl-stub";

const material: Material = {
  kind: "regular",
  appearance: "light",
  frost: 8,
  bezel: 12,
  pull: 0.3,
  falloff: 2,
  dispersion: 0.2,
  sharp: 0.3,
  rimSharp: 0.2,
  lift: 0.1,
  gain: 1,
  curve: 0.1,
  saturation: 1.2,
  shine: 0.5,
  sheen: 0.3,
  hairline: 0.4,
  hairlineCap: 0.5,
  tint: null,
  dim: 0,
  shadow: null,
};

function makeShape(overrides: Partial<Shape> = {}): Shape {
  return {
    role: "body",
    rect: { x: 0, y: 0, width: 80, height: 40 },
    radii: [16, 16, 16, 16],
    lift: 0,
    magnify: 1,
    alpha: 1,
    merge: 0,
    tint: null,
    light: 0,
    ...overrides,
  };
}

function makeDraw(shapes: Shape[], overrides: Partial<GlassDraw> = {}): GlassDraw {
  const surface: SurfaceFrame = {
    id: 1,
    rank: 1,
    screen: { x: 0, y: 0, width: 100, height: 40 },
    size: { width: 100, height: 40 },
    shapes,
    material,
    opacity: 1,
    bleed: [0, 0, 0, 0],
    labelsInGlass: false,
  };
  return {
    surface,
    set: arrangeShapes(surface),
    framebuffer: null,
    targetWidth: 256,
    targetHeight: 256,
    scissor: [0, 0, 100, 40],
    fragToLocal: [1, -1, 0, 40],
    pixel: 1,
    backdrop: {},
    viewport: { width: 800, height: 600 },
    frost: null,
    labels: null,
    blend: false,
    opacity: 1,
    ...overrides,
  };
}

test("regular glass samples a symmetric fan inside the captured reflection reach", () => {
  const recording = recordingGl();
  GlassPass.begin(recording.gl);
  const fragment = recording
    .named("shaderSource")
    .map((call) => String(call.args[1]))
    .find((source) => source.includes("vec3 ambientRim("));
  expect(fragment).toContain(`#define REFLECTION_REACH ${REFLECTION_REACH.toFixed(1)}`);
  const regular = fragment?.split("vec3 ambientRim(")[1]?.split("} else {")[0] ?? "";
  const taps = [
    ...regular.matchAll(/rayUV\s*\*\s*([\d.]+)(?:\s*([+-])\s*sideUV\s*\*\s*([\d.]+))?/g),
  ];
  const offsets = taps.map(([, along, sign, across]): [number, number] => [
    Number(along),
    (sign === "-" ? -1 : 1) * Number(across ?? 0),
  ]);
  expect(offsets).toHaveLength(5);
  expect(offsets.filter(([, side]) => side === 0)).toHaveLength(1);
  for (const [normal, side] of offsets) {
    expect(Math.hypot(normal, side)).toBeLessThanOrEqual(1);
    if (side !== 0) expect(offsets).toContainEqual([normal, -side]);
  }
});

test("linear-filtered Gaussian kernel matches exact discrete Gaussian at all interior and edge texels", () => {
  const n = 48;
  const signal = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    // High-contrast impulse + edges + gradient
    signal[i] = i % 7 === 0 ? 1 : i < 12 ? 0.15 : i > 36 ? 0.85 : (i % 5) / 4;
  }
  const sampleLinear = (pos: number): number => {
    const clamped = Math.min(n - 1, Math.max(0, pos));
    const lo = Math.floor(clamped);
    const hi = Math.min(n - 1, lo + 1);
    const t = clamped - lo;
    return (signal[lo] ?? 0) * (1 - t) + (signal[hi] ?? 0) * t;
  };
  for (const cssSigma of [1, 3, 6, 8, 10, 12, 18, 24, 32]) {
    const cell = frostCell(cssSigma);
    const scaled = cssSigma / cell;
    const taps = frostTaps(cssSigma);
    const weights = gaussianWeights(scaled);
    const linear = gaussianLinearKernel(scaled, taps);
    expect(linear.pairs).toBe(Math.ceil(taps / 2));

    let discreteTotal = 1;
    for (let t = 1; t <= taps; t += 1) discreteTotal += 2 * (weights[t - 1] ?? 0);
    for (let x = 0; x < n; x += 1) {
      let discrete = signal[x] ?? 0;
      for (let t = 1; t <= taps; t += 1) {
        const w = weights[t - 1] ?? 0;
        const ahead = signal[Math.min(n - 1, x + t)] ?? 0;
        const behind = signal[Math.max(0, x - t)] ?? 0;
        discrete += (ahead + behind) * w;
      }
      discrete /= discreteTotal;

      let fast = (signal[x] ?? 0) * linear.center;
      for (let p = 0; p < linear.pairs; p += 1) {
        const offset = linear.kernel[p * 2] ?? 0;
        const weight = linear.kernel[p * 2 + 1] ?? 0;
        fast += (sampleLinear(x + offset) + sampleLinear(x - offset)) * weight;
      }
      expect(Math.abs(fast - discrete)).toBeLessThan(1e-6);
    }
  }
});

test("FrostCache invalidates scratch targets every compute and blurred target only on fresh blur", () => {
  const recording = recordingGl();
  const cache = new FrostCache(recording.gl);
  const target = { texture: {}, framebuffer: {}, width: 800, height: 600 };
  const view = { width: 800, height: 600 };
  const source = (sig: string) => ({
    target,
    signature: sig,
    valid: [[0, 0, 800, 600] as Box],
  });

  recording.calls.length = 0;
  // Fresh blur: scratch.down + scratch.across + entry.blurred all invalidated (3 calls).
  cache.ensure("page", source("a"), 8, 1.4, [[100, 100, 200, 150]], view);
  expect(recording.named("invalidateFramebuffer")).toHaveLength(3);

  recording.calls.length = 0;
  // Incremental strip update: only scratch.down + scratch.across invalidated (2 calls),
  // preserving previously blurred tiles in entry.blurred.
  cache.ensure("page", source("a"), 8, 1.4, [[200, 100, 300, 150]], view);
  expect(recording.named("invalidateFramebuffer")).toHaveLength(2);

  recording.calls.length = 0;
  // New backdrop signature resets entry.valid -> entry.blurred invalidated again (3 calls).
  cache.ensure("page", source("b"), 8, 1.4, [[200, 100, 300, 150]], view);
  expect(recording.named("invalidateFramebuffer")).toHaveLength(3);
  cache.dispose();
});

test("GlassPass skips dead uniform/texture calls and deduplicates lens expansion", () => {
  const deadUniforms = new Set([
    "uFrost",
    "uFrosted",
    "uInvFrostGamma",
    "uLocalToFrost",
    "uLabels",
    "uLabeled",
    "uLabelMap",
    "uSelectionColor",
    "uBodyEnd",
    "uLensEnd",
    "uPillEnd",
    "uLensKind",
    "uFace",
    "uSharp",
    "uTint",
    "uShadow",
    "uParams",
  ]);
  const locations = new Map<unknown, string>();
  const recording = recordingGl({
    getUniformLocation: (_program: never, name: never) => {
      if (deadUniforms.has(name)) return null;
      const loc = {};
      locations.set(loc, name);
      return loc;
    },
  });
  const glass = new GlassPass(recording.gl);
  recording.calls.length = 0;

  const thumb = makeShape({ role: "thumb", lift: 0.8, expansion: 0.9 });
  const backdrop = {};
  glass.draw(makeDraw([thumb], { backdrop }));
  glass.draw(makeDraw([thumb], { backdrop }));

  // Only backdrop texture bound (uFrost and uLabels are dead/null in thumb variant).
  expect(recording.named("bindTexture")).toHaveLength(1);
  // Zero null-location uniform calls crossed the WebGL boundary.
  for (const method of [
    "uniform1i",
    "uniform1f",
    "uniform2f",
    "uniform3f",
    "uniform4f",
    "uniform1fv",
    "uniform4fv",
  ]) {
    for (const call of recording.named(method)) {
      expect(call.args[0]).not.toBeNull();
    }
  }
  // uLensExpansion uploaded once for identical expansion across both draws.
  const expansions = recording
    .named("uniform1f")
    .filter((call) => locations.get(call.args[0]) === "uLensExpansion");
  expect(expansions).toHaveLength(1);
  glass.dispose();
});

test("GlassPass.drawCast uploads uBodyBounds for multi-body shadows even when uInterior is stripped", () => {
  const locations = new Map<unknown, string>();
  const recording = recordingGl({
    getUniformLocation: (_program: never, name: never) => {
      if (name === "uInterior") return null;
      const loc = {};
      locations.set(loc, name);
      return loc;
    },
  });
  const glass = new GlassPass(recording.gl);
  recording.calls.length = 0;
  const a = makeShape({ rect: { x: 0, y: 0, width: 40, height: 40 } });
  const b = makeShape({ rect: { x: 60, y: 0, width: 40, height: 40 } });
  glass.drawCast(makeDraw([a, b]));
  const bounds = recording
    .named("uniform4f")
    .filter((call) => locations.get(call.args[0]) === "uBodyBounds");
  expect(bounds).toHaveLength(1);
  expect(bounds[0]?.args.slice(1)).toEqual([0, 0, 100, 40]);
  glass.dispose();
});

test("GlassPass.drawTab invalidates its offscreen bar target before rendering", () => {
  const recording = recordingGl();
  const glass = new GlassPass(recording.gl);
  recording.calls.length = 0;
  const tab = makeShape({
    role: "lens",
    lift: 1,
    selectionLens: "tab",
    rect: { x: 10, y: 0, width: 40, height: 40 },
  });
  glass.draw(makeDraw([makeShape(), tab]));
  expect(recording.named("invalidateFramebuffer")).toHaveLength(1);
  glass.dispose();
});

test("BackdropMeter invalidates its 64x1 target before measuring", () => {
  const recording = recordingGl();
  const meter = new BackdropMeter(recording.gl);
  recording.calls.length = 0;
  meter.measure(1, {}, [0, 0, 100, 50], { width: 800, height: 600 });
  meter.flush();
  expect(recording.named("invalidateFramebuffer")).toHaveLength(1);
  meter.dispose();
});

test("DataTexture sets unpack pixelStorei defaults once per GL context", () => {
  const recording = recordingGl();
  const a = new DataTexture(recording.gl, 16, 4);
  const b = new DataTexture(recording.gl, 16, 5);
  const buf = new Float32Array(16);
  a.upload(buf, 4);
  a.upload(buf, 4);
  b.upload(buf, 4);
  expect(recording.named("pixelStorei")).toHaveLength(2);
  a.dispose();
  b.dispose();
});

test("DisplayList.scrollOffsets resolves nested scrollers accurately across frames", () => {
  const list = new DisplayList();
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const atlas = {} as never;
  list.apply(
    {
      reset: true,
      scrollers: [
        { id: 1, parent: 0 },
        { id: 2, parent: 1 },
      ],
      clips: [],
      upsert: [],
      remove: [],
      bitmaps: [],
      releaseBitmaps: [],
      backdrop: [0, 0, 0, 0],
    },
    atlas,
  );
  const first = list.scrollOffsets(Float32Array.of(0, 10, 20, 1, 5, 15, 2, -2, 3));
  // Content shifts opposite to scroll position, accumulating parent deltas.
  expect(Array.from(first)).toEqual([-10, -20, 0, 0, -15, -35, 0, 0, -13, -38, 0, 0]);
  const second = list.scrollOffsets(Float32Array.of(1, 0, 10));
  expect(Array.from(second)).toEqual([0, 0, 0, 0, 0, -10, 0, 0, 0, -10, 0, 0]);
});

test("DisplayList.pageMovers returns sorted scrollers and flat keys matching clip/box visibility", () => {
  const list = new DisplayList();
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const atlas = {} as never;
  list.apply(
    {
      reset: true,
      scrollers: [
        { id: 10, parent: 0 },
        { id: 20, parent: 0 },
      ],
      clips: [{ id: 1, scroller: 20, rect: { x: 0, y: 0, width: 100, height: 100 }, radii: [0, 0, 0, 0], parent: 0 }],
      upsert: [
        {
          kind: "box",
          key: 100,
          owner: 0,
          order: 1,
          scroller: 10,
          clip: 0,
          opacity: 1,
          rect: { x: 10, y: 10, width: 50, height: 50 },
          radii: [0, 0, 0, 0],
          fill: [1, 0, 0, 1],
          border: [0, 0, 0, 0],
          borderColor: [0, 0, 0, 0],
          shadows: [],
        },
        {
          kind: "box",
          key: 200,
          owner: 0,
          order: 2,
          scroller: 20,
          clip: 1,
          opacity: 1,
          rect: { x: 500, y: 500, width: 50, height: 50 },
          radii: [0, 0, 0, 0],
          fill: [0, 1, 0, 1],
          border: [0, 0, 0, 0],
          borderColor: [0, 0, 0, 0],
          shadows: [],
        },
      ],
      remove: [],
      bitmaps: [],
      releaseBitmaps: [],
      backdrop: [0, 0, 0, 0],
    },
    atlas,
  );
  const offsets = list.scrollOffsets(Float32Array.of(10, 0, 0, 20, 0, 0));
  const near = list.pageMovers([0, 0, 80, 80], [0, 0, 800, 600], offsets);
  expect(near.scrollers).toHaveLength(1);
  expect(list.scrollerId(near.scrollers[0] ?? 0)).toBe(10);
  // Item 100 fills [10,10,60,60] which does not cover [0,0,80,80], so flat is empty.
  expect(near.flat).toHaveLength(0);
  // Querying inside item 100 detects it as a flat cover with no scroller dependency.
  const inside = list.pageMovers([20, 20, 40, 40], [0, 0, 800, 600], offsets);
  expect(inside.flat).toEqual([100]);
  expect(inside.scrollers).toHaveLength(0);
});

test("in-place region helpers preserve exact union, merge and coverage semantics", () => {
  let region: Box[] = [];
  region = withBox(region, [0, 0, 50, 50]);
  region = withBox(region, [40, 0, 100, 50]);
  region = withBox(region, [500, 500, 550, 550]);
  expect(region).toHaveLength(2);
  expect(covers(region, [10, 10, 90, 40])).toBe(true);
  expect(covers(region, [200, 200, 250, 250])).toBe(false);

  const top = joinExact([[0, 0, 50, 40]], [50, 0, 100, 40]);
  expect(top).toEqual([[0, 0, 100, 40]]);
  const exact = joinExact(top, [0, 40, 100, 80]);
  expect(exact).toEqual([[0, 0, 100, 80]]);

  const painted = withPainted(
    [
      [0, 0, 40, 40],
      [200, 200, 240, 240],
    ],
    [[0, 0, 60, 60]],
  );
  expect(painted).toEqual([
    [200, 200, 240, 240],
    [0, 0, 60, 60],
  ]);
});

test("FrostCache compiles frost shaders lazily on first blur and aborts pending on early dispose", () => {
  const recording = recordingGl();
  const cache = new FrostCache(recording.gl);
  // Clear-glass-only scenes never compile frost programs.
  expect(recording.named("linkProgram")).toHaveLength(0);
  cache.dispose();
  expect(recording.named("deleteProgram")).toHaveLength(0);

  // Pending programs started on a parallel driver are aborted cleanly if disposed before first blur.
  recording.calls.length = 0;
  const pending = FrostCache.begin(recording.gl);
  const parallel = new FrostCache(recording.gl, pending);
  expect(recording.named("linkProgram")).toHaveLength(2);
  expect(recording.named("getProgramParameter")).toHaveLength(0);
  parallel.dispose();
  expect(recording.named("deleteProgram")).toHaveLength(2);
  expect(recording.named("deleteShader")).toHaveLength(4);
});

test("BackdropMeter defers shader compilation on synchronous drivers and snapshots viewport dims", () => {
  const recording = recordingGl();
  const meter = new BackdropMeter(recording.gl);
  // Synchronous driver (getExtension returns null): meter shader is not compiled at startup.
  expect(recording.named("linkProgram")).toHaveLength(0);

  const viewport = { width: 800, height: 600 };
  meter.measure(1, {}, [0, 0, 100, 50], viewport);
  expect(recording.named("linkProgram")).toHaveLength(1);
  meter.flush();
  meter.collect();

  // Queue a second measurement inside the readback gap, then mutate the caller's viewport buffer.
  const waitingViewport = { width: 1000, height: 700 };
  meter.measure(2, {}, [0, 0, 100, 50], waitingViewport);
  waitingViewport.width = 320;
  waitingViewport.height = 240;

  // Verify stored waiting dimensions weren't corrupted by the caller mutating its scratch object.
  const realNow = performance.now.bind(performance);
  Object.defineProperty(performance, "now", { value: () => realNow() + 250, configurable: true });
  try {
    recording.calls.length = 0;
    meter.collect();
    const vpCall = recording
      .named("uniform2f")
      .find((call) => recording.uniformName(call.args[0]) === "uViewport");
    expect(vpCall?.args.slice(1)).toEqual([1000, 700]);
  } finally {
    Object.defineProperty(performance, "now", { value: realNow, configurable: true });
    meter.dispose();
  }
});
