import { expect, test } from "vite-plus/test";
import type { Material, Shape, SurfaceFrame } from "../src/protocol";
import {
  arrangeShapes,
  GlassPass,
  GlassVariant,
  readBounds,
  variantOf,
  warmOrder,
  type GlassDraw,
} from "../src/render/glass";
import { recordingGl } from "./gl-stub";

const material: Material = {
  kind: "regular",
  appearance: "light",
  frost: 0,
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

function shape(x: number, tint: Shape["tint"] = null): Shape {
  return {
    role: "body",
    rect: { x, y: 0, width: 40, height: 40 },
    radii: [12, 12, 12, 12],
    lift: 0,
    magnify: 1,
    alpha: 1,
    merge: 0,
    tint,
    light: 0,
  };
}

function draw(shapes: Shape[], backdrop: object, surfaceMaterial = material): GlassDraw {
  const surface: SurfaceFrame = {
    id: 1,
    rank: 1,
    screen: { x: 0, y: 0, width: 100, height: 40 },
    size: { width: 100, height: 40 },
    shapes,
    material: surfaceMaterial,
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
    fragToLocal: [1, -1, 0, 256],
    pixel: 1,
    backdrop,
    viewport: { width: 800, height: 600 },
    frost: null,
    labels: null,
    blend: false,
    opacity: 1,
  };
}

test("a lifted selection reserves the backdrop sampled beyond its refracted edge", () => {
  const lens: Shape = {
    ...shape(0),
    role: "lens",
    lift: 1,
    rect: { x: 0, y: 0, width: 116, height: 72 },
  };
  const [left, top, right, bottom] = readBounds(draw([lens], {}).set);
  const reach = 72 * (0.055 + 0.046);
  expect(left).toBeLessThan(-reach);
  expect(top).toBeLessThan(-reach);
  expect(right).toBeGreaterThan(116 + reach);
  expect(bottom).toBeGreaterThan(72 + reach);
  expect(readBounds(draw([{ ...lens, role: "slider" }], {}).set)).toEqual([-4, -4, 120, 76]);
});

test("glass reserves the outward reflection rays without clipping large refractions", () => {
  const body = shape(0);
  expect(readBounds(draw([body], {}).set)).toEqual([-64, -64, 104, 104]);
  const large = { ...body, rect: { x: 0, y: 0, width: 400, height: 320 } };
  expect(readBounds(draw([large], {}).set)).toEqual([-84, -84, 484, 404]);
});

test("switch displacement during release reserves only the thumb's own reads", () => {
  const body = shape(0);
  const thumb: Shape = { ...body, role: "thumb", lift: 0.5, expansion: 0.2 };
  const margin = 4 + (50 - 41 * 0.2) * 0.5;
  expect(readBounds(draw([thumb], {}).set)).toEqual([-margin, -margin, 40 + margin, 40 + margin]);
});

test("a batch of glass sets shared state once and uploads only the shapes drawn", () => {
  const recording = recordingGl();
  const glass = new GlassPass(recording.gl);
  const samplers = () =>
    recording
      .named("uniform1i")
      .map((call) => recording.uniformName(call.args[0]))
      .filter((name) => name === "uBackdrop" || name === "uFrost" || name === "uLabels");
  // The samplers' units are set when the program is made.
  expect(samplers()).toEqual(["uBackdrop", "uFrost", "uLabels"]);
  recording.calls.length = 0;
  const page = {};
  glass.beginBatch();
  glass.draw(draw([shape(0, [1, 0, 0, 0.5])], page));
  glass.draw(draw([shape(50)], page));
  glass.draw(draw([shape(10)], page));
  glass.endBatch();
  expect(samplers()).toEqual([]);
  expect(recording.named("useProgram")).toHaveLength(1);
  expect(recording.named("bindFramebuffer")).toHaveLength(1);
  expect(recording.named("viewport")).toHaveLength(1);
  expect(recording.named("enable")).toHaveLength(1);
  expect(recording.named("drawArrays")).toHaveLength(3);
  // Backdrop, an empty frost and empty labels, bound once each.
  expect(recording.named("bindTexture")).toHaveLength(3);
  const tints = recording
    .named("uniform4fv")
    .filter((call) => recording.uniformName(call.args[0]) === "uShapeTint");
  expect(tints.map((call) => call.args[3])).toEqual([4, 4, 4]);
  // A shape without a tint after one with: its slot is cleared, not left as it was.
  const last = tints.at(-1)?.args[1] as Float32Array;
  expect(Array.from(last.subarray(0, 4))).toEqual([0, 0, 0, 0]);
  // The batch leaves blending off, as a single draw does.
  expect(recording.named("disable").at(-1)?.args).toEqual([recording.gl.BLEND]);

  // Multi-body draws also batch together and upload only their shape count.
  recording.calls.length = 0;
  glass.beginBatch();
  glass.draw(draw([shape(0), shape(50)], page));
  glass.draw(draw([shape(0), shape(30), shape(60)], page));
  glass.endBatch();
  const multiTints = recording
    .named("uniform4fv")
    .filter((call) => recording.uniformName(call.args[0]) === "uShapeTint");
  expect(multiTints.map((call) => call.args[3])).toEqual([8, 12]);
});

test("a batch sets a material once for surfaces whose materials are equal copies", () => {
  const recording = recordingGl();
  const glass = new GlassPass(recording.gl);
  recording.calls.length = 0;
  const page = {};
  // The material's optics are dark, bezel, pull and falloff.
  const bezels = () =>
    recording
      .named("uniform4f")
      .filter((call) => recording.uniformName(call.args[0]) === "uOptics")
      .map((call) => call.args[2]);
  glass.beginBatch();
  glass.draw(draw([shape(0)], page, structuredClone(material)));
  glass.draw(draw([shape(50)], page, structuredClone(material)));
  glass.draw(draw([shape(0)], page, { ...material, bezel: 20 }));
  glass.draw(draw([shape(50)], page, { ...material, dim: 0.5, bezel: 20 }));
  glass.endBatch();
  expect(bezels()).toEqual([12, 20, 20]);
  expect(recording.named("drawArrays")).toHaveLength(4);
  // A new batch knows nothing of what the last one set.
  glass.beginBatch();
  glass.draw(draw([shape(0)], page, structuredClone(material)));
  glass.endBatch();
  expect(bezels()).toEqual([12, 20, 20, 12]);
});

test("draws outside a batch set everything each time", () => {
  const recording = recordingGl();
  const glass = new GlassPass(recording.gl);
  recording.calls.length = 0;
  const page = {};
  glass.draw(draw([shape(0)], page));
  glass.draw(draw([shape(0)], page));
  expect(recording.named("useProgram")).toHaveLength(2);
  expect(recording.named("bindFramebuffer")).toHaveLength(2);
  expect(recording.named("bindTexture")).toHaveLength(6);
});

/**
 * A driver with `KHR_parallel_shader_compile`: links finish only when the test says so, and
 * programs are known by the variant their fragment shader defines.
 */
function parallelGl(options: { failing?: string } = {}) {
  const COMPLETION = 0x91b1;
  const sources = new Map<object, string>();
  const variants = new Map<object, string>();
  const done = new Set<string>();
  const recording = recordingGl({
    getExtension: (name: never) =>
      name === "KHR_parallel_shader_compile" ? { COMPLETION_STATUS_KHR: COMPLETION } : null,
    shaderSource: (shader: never, source: never) => {
      sources.set(shader, source);
    },
    attachShader: (program: never, shader: never) => {
      const define = /#define (GLASS_\w+)/.exec(sources.get(shader) ?? "")?.[1];
      if (define) variants.set(program, define);
    },
    getProgramParameter: (program: never, name: never) => {
      const variant = variants.get(program) ?? "";
      if (name === COMPLETION) return variant === "GLASS_SINGLE" || done.has(variant);
      return variant !== options.failing;
    },
  });
  const statusChecks = () =>
    recording.named("getProgramParameter").filter((call) => call.args[1] !== COMPLETION);
  const linked = () =>
    recording.named("linkProgram").map((call) => variants.get(call.args[0] as object));
  const used = () =>
    recording.named("useProgram").map((call) => variants.get(call.args[0] as object));
  return { recording, done, statusChecks, linked, used };
}

test("startup links only the single-body variant; the rest link in the background after it", () => {
  const { recording, done, statusChecks, linked } = parallelGl();
  const pending = GlassPass.begin(recording.gl);
  // Startup kicks off only the lightweight single-body shader without stalling on LINK_STATUS.
  expect(linked()).toEqual(["GLASS_SINGLE"]);
  expect(statusChecks()).toHaveLength(0);
  const glass = new GlassPass(recording.gl, pending);
  expect(statusChecks()).toHaveLength(1);

  // A menu's morph (several bodies) links first, then a settled menu's highlight, then the
  // general variant. Nothing waits for any of them.
  const order = warmOrder([]);
  expect(glass.warmNext(order)).toBe(true);
  expect(linked()).toEqual(["GLASS_SINGLE", "GLASS_MULTI"]);
  expect(glass.settle()).toBe(true);
  expect(glass.isLinked(GlassVariant.Multi)).toBe(false);
  expect(statusChecks()).toHaveLength(1);

  done.add("GLASS_MULTI");
  expect(glass.settle()).toBe(false);
  expect(glass.isLinked(GlassVariant.Multi)).toBe(true);
  expect(statusChecks()).toHaveLength(2);

  // The first open draws with the linked program: no new link, no wait.
  glass.draw(draw([shape(0), shape(50)], {}));
  expect(linked()).toHaveLength(2);
  expect(statusChecks()).toHaveLength(2);

  expect(glass.warmNext(order)).toBe(true);
  expect(glass.warmNext(order)).toBe(true);
  expect(linked()).toEqual(["GLASS_SINGLE", "GLASS_MULTI", "GLASS_PILLS", "GLASS_EXTENDED"]);
  // Everything asked for has started.
  expect(glass.warmNext(order)).toBe(false);

  // Disposing releases the programs still linking and their shaders.
  recording.calls.length = 0;
  glass.dispose();
  expect(recording.named("deleteProgram")).toHaveLength(4);
  expect(recording.named("deleteShader")).toHaveLength(4);
});

test("a set whose variant is still linking draws with the general variant instead of waiting", () => {
  const { recording, done, statusChecks, used } = parallelGl();
  const glass = new GlassPass(recording.gl);
  glass.warmNext([GlassVariant.Extended]);
  done.add("GLASS_EXTENDED");
  glass.settle();
  recording.calls.length = 0;

  const pill: Shape = { ...shape(0), role: "pill" };
  const job = draw([shape(0), pill], {});
  glass.prepare(job.set);
  glass.draw(job);
  // `Pills` started linking; the frame drew with `Extended` and checked no link status.
  expect(statusChecks()).toHaveLength(0);
  expect(used().at(-1)).toBe("GLASS_EXTENDED");

  done.add("GLASS_PILLS");
  glass.draw(job);
  expect(statusChecks()).toHaveLength(1);
  expect(used().at(-1)).toBe("GLASS_PILLS");
  glass.dispose();
});

test("a variant that fails to link ahead of use fails only the frame that draws with it", () => {
  const { recording, done } = parallelGl({ failing: "GLASS_MULTI" });
  const glass = new GlassPass(recording.gl);
  glass.warmNext([GlassVariant.Multi]);
  done.add("GLASS_MULTI");
  expect(() => glass.settle()).not.toThrow();
  // It isn't started again, and the scene draws on while it doesn't need it.
  expect(glass.warmNext([GlassVariant.Multi])).toBe(false);
  expect(() => glass.draw(draw([shape(0)], {}))).not.toThrow();
  expect(() => glass.draw(draw([shape(0), shape(50)], {}))).toThrow(/did not link/);
  glass.dispose();
});

test("where links can't be watched, each warm step links one variant to the end", () => {
  const recording = recordingGl();
  const glass = new GlassPass(recording.gl);
  recording.calls.length = 0;
  const order = warmOrder(["lens"]);
  // Bar and Pills share the compact program there.
  expect(glass.warmNext(order)).toBe(true);
  expect(recording.named("linkProgram")).toHaveLength(1);
  expect(recording.named("getProgramParameter")).toHaveLength(1);
  expect(glass.isLinked(GlassVariant.Bar)).toBe(true);
  expect(glass.isLinked(GlassVariant.Pills)).toBe(true);
  expect(glass.warmNext(order)).toBe(true);
  expect(glass.isLinked(GlassVariant.TabDispersion)).toBe(true);
  expect(glass.warmNext(order)).toBe(true);
  expect(glass.isLinked(GlassVariant.Multi)).toBe(true);
  expect(glass.warmNext(order)).toBe(true);
  expect(glass.warmNext(order)).toBe(false);
  expect(recording.named("linkProgram")).toHaveLength(4);
  glass.dispose();
});

test("warm order puts what mounted controls show first, then menus and the general variant", () => {
  expect(warmOrder([])).toEqual([GlassVariant.Multi, GlassVariant.Pills, GlassVariant.Extended]);
  expect(warmOrder(["thumb"])).toEqual([
    GlassVariant.Switch,
    GlassVariant.Slider,
    GlassVariant.Multi,
    GlassVariant.Pills,
    GlassVariant.Extended,
  ]);
  expect(warmOrder(["lens", "thumb"])).toEqual([
    GlassVariant.Bar,
    GlassVariant.Pills,
    GlassVariant.TabDispersion,
    GlassVariant.Switch,
    GlassVariant.Slider,
    GlassVariant.Multi,
    GlassVariant.Extended,
  ]);
});

test("synchronous drivers reuse the resting bar program on first drag", () => {
  const recording = recordingGl();
  const glass = new GlassPass(recording.gl);
  recording.calls.length = 0;
  const body = shape(0);
  const pill: Shape = { ...shape(5), role: "pill" };
  const lens: Shape = { ...shape(10), role: "lens" };
  for (const shapes of [
    [body, pill],
    [body, lens, pill],
    [body, lens],
  ]) {
    const job = draw(shapes, {});
    glass.prepare(job.set);
    glass.draw(job);
  }
  expect(recording.named("linkProgram")).toHaveLength(1);
  glass.dispose();
});

test("lifted tabs and segments share a dispersion texture while plain lenses skip the pass", () => {
  const recording = recordingGl();
  const glass = new GlassPass(recording.gl);
  const lens: Shape = { ...shape(10), role: "lens", lift: 1 };
  const segment: Shape = { ...lens, selectionLens: "segment" };
  const tab: Shape = { ...lens, selectionLens: "tab", magnify: 1.15 };
  glass.beginBatch();
  for (const selection of [tab, segment, { ...segment, lift: 0 }, lens]) {
    glass.draw({ ...draw([shape(0), selection], {}), fragToLocal: [1, -1, 0, 40] });
  }
  glass.endBatch();
  const kinds = recording
    .named("uniform1i")
    .filter((call) => recording.uniformName(call.args[0]) === "uLensKind")
    .map((call) => call.args[1]);
  expect(kinds).toEqual([3, 0]);
  const segmentLighting = recording
    .named("uniform1i")
    .filter((call) => recording.uniformName(call.args[0]) === "uSegment")
    .map((call) => call.args[1]);
  expect(segmentLighting).toEqual([0, 1]);
  // Two passes per lifted selection, one each for the resting and plain lenses.
  expect(recording.named("drawArrays")).toHaveLength(6);
  expect(recording.named("texStorage2D")).toHaveLength(1);
  expect(recording.named("readPixels")).toHaveLength(0);
  expect(recording.named("createFramebuffer")).toHaveLength(1);
  glass.dispose();
  expect(recording.named("deleteFramebuffer")).toHaveLength(1);
});

test("the dispersion rim uses the lifted selection's corners and smoothing from the glass pass", () => {
  const recording = recordingGl();
  const glass = new GlassPass(recording.gl);
  const lens: Shape = {
    ...shape(10),
    role: "lens",
    lift: 1,
    selectionLens: "tab",
    rect: { x: 10.25, y: 1, width: 75, height: 38 },
    radii: [19, 19, 19, 19],
    smoothing: 0.75,
  };
  glass.draw({ ...draw([shape(0), lens], {}), fragToLocal: [1, -1, 0, 40] });
  for (const name of ["uBox", "uRadii", "uSplits", "uSmoothing"]) {
    const size = name === "uSmoothing" ? 1 : 4;
    const uploads = recording
      .named(size === 1 ? "uniform1fv" : "uniform4fv")
      .filter((call) => recording.uniformName(call.args[0]) === name);
    expect(uploads).toHaveLength(2);
    const [base, rim] = uploads;
    expect(rim?.args[1]).toBe(base?.args[1]);
    // The base sees the whole bar. The rim reads only the second shape.
    expect(base?.args.slice(2)).toEqual([0, 2 * size]);
    expect(rim?.args.slice(2)).toEqual([size, size]);
  }
  glass.dispose();
});

test("the dispersion pass follows each selection's light direction, shine and sheen", () => {
  const recording = recordingGl();
  const glass = new GlassPass(recording.gl);
  const lens: Shape = { ...shape(10), role: "lens", lift: 1, selectionLens: "tab" };
  glass.beginBatch();
  for (const style of [{ ...material, lightAngle: 0, shine: 0.2, sheen: 0.08 }, material]) {
    glass.draw({ ...draw([shape(0), lens], {}, style), fragToLocal: [1, -1, 0, 40] });
  }
  glass.endBatch();
  // The refraction and dispersion programs must agree on the material for each draw.
  const values = (method: string, uniform: string) =>
    recording
      .named(method)
      .filter((call) => recording.uniformName(call.args[0]) === uniform)
      .map((call) => call.args.slice(1));
  expect(values("uniform2f", "uLight")).toEqual([
    [1, 0],
    [1, 0],
    [0, -1],
    [0, -1],
  ]);
  const lighting = values("uniform4f", "uLighting");
  expect(lighting).toHaveLength(4);
  expect(lighting[1]).toEqual(lighting[0]);
  expect(lighting[1]?.slice(0, 2)).toEqual([0.2, 0.08]);
  expect(lighting[3]).toEqual(lighting[2]);
  expect(lighting[3]?.slice(0, 2)).toEqual([material.shine, material.sheen]);
  glass.dispose();
});

test("a clipped tab samples across tile boundaries and applies opacity only on resolve", () => {
  const recording = recordingGl();
  const glass = new GlassPass(recording.gl);
  const tab: Shape = { ...shape(10), role: "lens", lift: 1, selectionLens: "tab" };
  const job = draw([shape(0), tab], {});
  glass.draw({
    ...job,
    scissor: [30, 10, 60, 35],
    fragToLocal: [1, -1, 0, 40],
    opacity: 0.6,
    blend: true,
  });
  const values = (method: string, uniform: string) =>
    recording
      .named(method)
      .filter((call) => recording.uniformName(call.args[0]) === uniform)
      .map((call) => call.args.slice(1));
  // The lens ends at x=50. Only the other three edges need four extra pixels.
  expect(values("uniform2f", "uOrigin")).toEqual([[26, 6]]);
  expect(values("uniform4f", "uFragToLocal")).toEqual([
    [1, -1, 26, 34],
    [1, -1, 0, 40],
  ]);
  expect(values("uniform1f", "uOpacity")).toEqual([[1], [0.6]]);
  expect(recording.named("scissor").map((call) => call.args)).toEqual([
    [0, 0, 34, 33],
    [30, 10, 30, 25],
  ]);
  // A tile missing the lens entirely needs just the base draw.
  glass.draw({ ...job, scissor: [65, 0, 100, 40], fragToLocal: [1, 1, 0, 0] });
  expect(recording.named("drawArrays")).toHaveLength(3);
  glass.dispose();
});

test("first-frame variants start linking together and are reused on draw", () => {
  const recording = recordingGl();
  const glass = new GlassPass(recording.gl);
  recording.calls.length = 0;
  const slider = draw([{ ...shape(0), role: "slider" }], {});
  const thumb = draw([{ ...shape(0), role: "thumb" }], {});
  for (const job of [slider, thumb, slider]) glass.prepare(job.set);
  expect(recording.named("linkProgram")).toHaveLength(2);
  expect(recording.named("getProgramParameter")).toHaveLength(0);
  glass.draw(slider);
  glass.draw(thumb);
  expect(recording.named("linkProgram")).toHaveLength(2);
  expect(recording.named("getProgramParameter")).toHaveLength(2);
  glass.dispose();
});

test("variantOf selects the smallest specialized shader for every shape composition", () => {
  const page = {};
  const body = shape(0);
  const pill: Shape = { ...shape(0), role: "pill" };
  const lens: Shape = { ...shape(0), role: "lens" };
  const slider: Shape = { ...shape(0), role: "slider" };
  const thumb: Shape = { ...shape(0), role: "thumb" };
  expect(variantOf(draw([body], page).set)).toBe(GlassVariant.Single);
  expect(variantOf(draw([body, pill], page).set)).toBe(GlassVariant.Pills);
  expect(variantOf(draw([slider], page).set)).toBe(GlassVariant.Slider);
  expect(variantOf(draw([thumb], page).set)).toBe(GlassVariant.Switch);
  expect(variantOf(draw([body, lens, pill], page).set)).toBe(GlassVariant.Bar);
  expect(variantOf(draw([body, shape(50)], page).set)).toBe(GlassVariant.Multi);
  expect(variantOf(draw([body, shape(50), lens], page).set)).toBe(GlassVariant.Extended);
});

test("selection ink and label coordinates follow the bar without leaking into other draws", () => {
  const recording = recordingGl();
  const glass = new GlassPass(recording.gl);
  const labels = { texture: {}, map: [0.01, 0.025, 0, 0] as const };
  const page = {};
  const bar: Shape = {
    ...shape(0),
    rect: { x: -5, y: -2, width: 110, height: 44 },
    selectionColor: [0, 0.6, 1, 1],
  };
  const pill: Shape = { ...shape(0), role: "pill" };
  glass.beginBatch();
  glass.draw({ ...draw([bar, pill], page), labels });
  glass.draw({ ...draw([shape(0), pill], page), labels });
  glass.endBatch();
  const values = (call: string, uniform: string) =>
    recording
      .named(call)
      .filter((entry) => recording.uniformName(entry.args[0]) === uniform)
      .map((entry) => entry.args.slice(1));
  expect(values("uniform1i", "uLabeled")).toEqual([[2], [1]]);
  expect(values("uniform4f", "uSelectionColor")).toEqual([[0, 0.6, 1, 1]]);
  const [scaled, rest] = values("uniform4f", "uLabelMap");
  expect(scaled?.[0]).toBeCloseTo(1 / 110, 6);
  expect(scaled?.[1]).toBeCloseTo(1 / 44, 6);
  expect(scaled?.[2]).toBeCloseTo(5 / 110, 6);
  expect(scaled?.[3]).toBeCloseTo(2 / 44, 6);
  expect(rest).toEqual(labels.map);
});
