import { expect, test } from "vite-plus/test";
import type { FrameUpdate, Material, Shape, SurfaceUpdate } from "../src/protocol";
import { Renderer } from "../src/render/renderer";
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
  shadow: { x: 0, y: 4, blur: 12, spread: 0, color: [0, 0, 0, 0.2] },
};

const shapes: Shape[] = [
  {
    role: "body",
    rect: { x: 0, y: 0, width: 100, height: 40 },
    radii: [12, 12, 12, 12],
    lift: 0,
    magnify: 1,
    alpha: 1,
    merge: 0,
    tint: null,
    light: 0,
  },
];

function setup(desynchronized = false) {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const canvas = {
    width: 256,
    height: 256,
    transferToImageBitmap: () => ({ close() {} }),
  } as unknown as OffscreenCanvas;
  const recording = recordingGl();
  const renderer = new Renderer(canvas, recording.gl, desynchronized);
  const placeholder = () => {
    const context = { globalCompositeOperation: "", clearRect() {}, drawImage() {} };
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    return { width: 0, height: 0, getContext: () => context } as unknown as OffscreenCanvas;
  };
  renderer.attach(1, placeholder());
  let sequence = 0;
  /** A frame of surface 1 at `x`, with `parts` (material, shapes) only where given. */
  const update = (x: number, parts: Partial<SurfaceUpdate> = {}): FrameUpdate => {
    sequence += 1;
    return {
      type: "frame",
      sequence,
      time: sequence * 16,
      viewport: { width: 800, height: 600, dpr: 1 },
      scroll: new Float32Array(0),
      surfaces: [
        {
          id: 1,
          rank: 1,
          screen: { x, y: 10, width: 100, height: 40 },
          size: { width: 100, height: 40 },
          opacity: 1,
          bleed: [20, 20, 20, 20],
          labelsInGlass: false,
          ...parts,
        },
      ],
      offscreen: [],
    };
  };
  return { renderer, placeholder, update, canvas, recording };
}

test("iOS releases an oversized shared buffer during sustained small draws without resizing for brief dips", () => {
  for (const ios of [true, false]) {
    const { renderer, update, canvas } = setup(ios);
    const draw = (x: number, width: number, height: number) => {
      const rect = { x: 0, y: 0, width, height };
      const frame = update(x, {
        material,
        shapes: shapes.map((shape) => ({ ...shape, rect })),
        size: { width, height },
        screen: { ...rect, x, y: 10 },
      });
      expect(renderer.render(renderer.complete(frame)).surfaces).toBe(1);
    };
    draw(10, 400, 400);
    const large = canvas.width * canvas.height;
    for (let i = 0; i < 6; i++) draw(i, 100, 40);
    expect(canvas.width * canvas.height).toBe(large);
    draw(10, 400, 400);
    for (let i = 0; i < 16; i++) draw(i, 100, 40);
    if (ios) expect(canvas.width * canvas.height).toBeLessThan(large / 4);
    else expect(canvas.width * canvas.height).toBe(large);
  }
});

test("frame tracing lists only redraws and skips collecting IDs by default", () => {
  const { renderer, update } = setup();
  const draw = (frame: FrameUpdate) => renderer.render(renderer.complete(frame));
  expect(draw(update(10, { material, shapes })).redrawn).toBeUndefined();
  expect(draw({ ...update(10), trace: true }).redrawn).toEqual([]);
  expect(draw({ ...update(30), trace: true }).redrawn).toEqual([1]);
  expect(draw(update(50)).redrawn).toBeUndefined();
});

test("a frame without material and shapes draws with the ones last sent", () => {
  const { renderer, update } = setup();
  const first = renderer.complete(update(10, { material, shapes }));
  expect(renderer.render(first).surfaces).toBe(1);
  const next = renderer.complete(update(10));
  expect(next.surfaces[0]?.material).toBe(material);
  expect(next.surfaces[0]?.shapes).toBe(shapes);
  // It is the same frame as before, so there is nothing to draw.
  expect(renderer.render(next).surfaces).toBe(0);
  // Moved, it is drawn again.
  expect(renderer.render(renderer.complete(update(30))).surfaces).toBe(1);
});

test("a change carried by a frame that is replaced before it is drawn still counts", () => {
  const { renderer, update } = setup();
  renderer.complete(update(10, { material, shapes }));
  const dark: Material = { ...material, appearance: "dark" };
  // Never drawn: the worker drops a frame when a newer one arrives first.
  renderer.complete(update(10, { material: dark }));
  const drawn = renderer.complete(update(10));
  expect(drawn.surfaces[0]?.material).toBe(dark);
  expect(drawn.surfaces[0]?.shapes).toBe(shapes);
});

test("what was sent survives a lost context, and a detached surface forgets it", () => {
  const { renderer, placeholder, update } = setup();
  renderer.complete(update(10, { material, shapes }));
  renderer.lose();
  renderer.restore(recordingGl().gl);
  const restored = renderer.complete(update(10));
  expect(restored.surfaces[0]?.material).toBe(material);
  expect(renderer.render(restored).surfaces).toBe(1);
  renderer.detach(1);
  renderer.attach(1, placeholder());
  // Attached again, it has to be sent whole before it can be drawn.
  expect(renderer.complete(update(10)).surfaces).toHaveLength(0);
  expect(renderer.complete(update(10, { material, shapes })).surfaces).toHaveLength(1);
});

test("scrolling back where it was is a change, however the offsets are kept", () => {
  const { renderer, update } = setup();
  const scrolled = (y: number) => ({ ...update(10), scroll: Float32Array.of(0, 0, y) });
  renderer.complete(update(10, { material, shapes }));
  // The page scrolls under glass that stays where it is.
  renderer.display({
    reset: false,
    scrollers: [],
    clips: [],
    upsert: [
      {
        kind: "box",
        key: 1,
        owner: 0,
        order: 1,
        scroller: 0,
        clip: 0,
        opacity: 1,
        rect: { x: 0, y: 0, width: 200, height: 60 },
        radii: [0, 0, 0, 0],
        fill: [1, 0, 0, 1],
        border: [0, 0, 0, 0],
        borderColor: [0, 0, 0, 0],
        shadows: [],
      },
    ],
    remove: [],
    bitmaps: [],
    releaseBitmaps: [],
    backdrop: [1, 1, 1, 1],
  });
  const drawn = (y: number) => renderer.render(renderer.complete(scrolled(y))).surfaces;
  expect(drawn(10)).toBe(1);
  expect(drawn(10)).toBe(0);
  expect(drawn(20)).toBe(1);
  expect(drawn(20)).toBe(0);
  expect(drawn(10)).toBe(1);
});

test("startup never waits for a link where links can be watched, and warms variants after", () => {
  const COMPLETION = 0x91b1;
  const sources = new Map<object, string>();
  const names = new Map<object, string>();
  const done = new Set<string>();
  const recording = recordingGl({
    getExtension: (name: never) =>
      name === "KHR_parallel_shader_compile" ? { COMPLETION_STATUS_KHR: COMPLETION } : null,
    shaderSource: (shader: never, source: never) => {
      sources.set(shader, source);
    },
    attachShader: (program: never, shader: never) => {
      const source = sources.get(shader) ?? "";
      const name =
        /#define (GLASS_\w+)/.exec(source)?.[1] ??
        (source.includes("uBoxes") ? "measure" : (names.get(program) ?? `program${names.size}`));
      names.set(program, name);
    },
    getProgramParameter: (program: never, name: never) =>
      name === COMPLETION ? done.has(names.get(program) ?? "") || done.has("*") : true,
  });
  const statusChecks = () =>
    recording.named("getProgramParameter").filter((call) => call.args[1] !== COMPLETION);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const canvas = { width: 256, height: 256 } as unknown as OffscreenCanvas;
  const renderer = new Renderer(canvas, recording.gl, false);
  expect(recording.named("linkProgram")).toHaveLength(5);
  expect(renderer.start()).toBe(false);
  expect(renderer.lost).toBe(true);
  expect(renderer.startPending).toBe(true);
  expect(statusChecks()).toHaveLength(0);

  // Everything but the meter links: the renderer can draw; frost and the meter finish lazily.
  for (const program of names.values()) if (program !== "measure") done.add(program);
  expect(renderer.start()).toBe(true);
  expect(renderer.lost).toBe(false);
  expect(renderer.startPending).toBe(false);
  expect(statusChecks()).toHaveLength(2);
  expect(renderer.linksInBackground).toBe(true);

  // A scene with a switch links its thumbs first; each step only starts or takes in a link.
  const linked = () => recording.named("linkProgram").length;
  expect(renderer.warm(["thumb"])).toBe(true);
  expect(linked()).toBe(6);
  expect(renderer.warm(["thumb"])).toBe(true);
  expect(linked()).toBe(6);
  done.add("*");
  for (let step = 0; step < 20 && renderer.warm(["thumb"]); step += 1);
  // The optional shadow program warms last.
  expect(linked()).toBe(11);
  expect(renderer.warm(["thumb"])).toBe(false);
  renderer.dispose();
});

test("pooling and restoring the same WebGL context both forget the old blend state", () => {
  const { renderer, recording, placeholder, update } = setup();
  const draw = () => renderer.render(renderer.complete(update(10, { material, shapes })));
  const disables = () =>
    recording.named("disable").filter((call) => call.args[0] === recording.gl.BLEND).length;
  draw();
  expect(disables()).toBeGreaterThan(0);
  renderer.reset();
  renderer.attach(1, placeholder());
  recording.calls.length = 0;
  draw();
  expect(disables()).toBeGreaterThan(0);
  recording.calls.length = 0;
  renderer.lose();
  renderer.restore(recording.gl);
  draw();
  expect(disables()).toBeGreaterThan(0);
});
