import { expect, test } from "vite-plus/test";
import type { FrameMessage, Material, Shape, SurfaceFrame } from "../src/protocol";
import type { GL } from "../src/render/gl";
import { Renderer } from "../src/render/renderer";
import { reachesViewport } from "../src/scene/surface";

const VIEW = { width: 800, height: 600 };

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

function body(width: number, height: number, overrides: Partial<Shape> = {}): Shape {
  return {
    role: "body",
    rect: { x: 0, y: 0, width, height },
    radii: [12, 12, 12, 12],
    lift: 0,
    magnify: 1,
    alpha: 1,
    merge: 0,
    tint: null,
    light: 0,
    ...overrides,
  };
}

function surface(id: number, x: number, y: number, bleed = 20, scale = 1): SurfaceFrame {
  return {
    id,
    rank: id,
    screen: { x, y, width: 100 * scale, height: 40 * scale },
    size: { width: 100, height: 40 },
    shapes: [body(100, 40)],
    material,
    opacity: 1,
    bleed: [bleed, bleed, bleed, bleed],
    labelsInGlass: false,
  };
}

/**
 * A WebGL2 context that draws nothing: enough for the renderer to plan and present, so a test
 * can see which placeholders it copies into.
 */
function stubGl(): GL {
  const constants = new Map<string, number>();
  const constant = (name: string): number => {
    let value = constants.get(name);
    if (value === undefined) {
      value = 0x1000 + constants.size;
      constants.set(name, value);
    }
    return value;
  };
  const object = () => ({});
  const methods: Record<string, (...args: never[]) => unknown> = {
    getParameter: (name: number) => {
      if (name === constant("MAX_TEXTURE_SIZE")) return 4096;
      if (name === constant("MAX_VIEWPORT_DIMS")) return Int32Array.of(4096, 4096);
      if (name === constant("VIEWPORT")) return Int32Array.of(0, 0, 256, 256);
      return null;
    },
    isContextLost: () => false,
    getProgramParameter: () => true,
    getShaderParameter: () => true,
    getShaderInfoLog: () => "",
    getProgramInfoLog: () => "",
    getSyncParameter: () => constant("SIGNALED"),
    checkFramebufferStatus: () => constant("FRAMEBUFFER_COMPLETE"),
    getError: () => constant("NO_ERROR"),
    getExtension: () => null,
    getAttribLocation: () => 0,
    createProgram: object,
    createShader: object,
    createBuffer: object,
    createTexture: object,
    createFramebuffer: object,
    createVertexArray: object,
    createRenderbuffer: object,
    getUniformLocation: object,
    fenceSync: object,
  };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return new Proxy(
    {},
    {
      get(_, name) {
        if (typeof name !== "string") return undefined;
        if (/^[A-Z0-9_]+$/.test(name)) return constant(name);
        return methods[name] ?? (() => undefined);
      },
    },
  ) as GL;
}

interface Placeholder {
  readonly canvas: OffscreenCanvas;
  /** Each copy into it: source x, y, width, height, then destination x, y, width, height. */
  readonly copies: number[][];
}

function placeholder(): Placeholder {
  const copies: number[][] = [];
  const context = {
    globalCompositeOperation: "source-over",
    clearRect() {},
    drawImage(_image: unknown, ...box: number[]) {
      copies.push(box);
    },
  };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const canvas = { width: 0, height: 0, getContext: () => context } as unknown as OffscreenCanvas;
  return { canvas, copies };
}

function setup(ids: number[]) {
  let snapshots = 0;
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const canvas = {
    width: 256,
    height: 256,
    transferToImageBitmap() {
      snapshots += 1;
      return { close() {} };
    },
  } as unknown as OffscreenCanvas;
  const renderer = new Renderer(canvas, stubGl(), false);
  const placeholders = new Map<number, Placeholder>();
  for (const id of ids) {
    const slot = placeholder();
    placeholders.set(id, slot);
    renderer.attach(id, slot.canvas);
  }
  let sequence = 0;
  const render = (surfaces: SurfaceFrame[]) => {
    sequence += 1;
    const frame: FrameMessage = {
      type: "frame",
      sequence,
      time: sequence * 16,
      viewport: { ...VIEW, dpr: 1 },
      scroll: new Float32Array(0),
      surfaces,
      offscreen: [],
    };
    for (const slot of placeholders.values()) slot.copies.length = 0;
    return renderer.render(frame);
  };
  const copies = (id: number) => placeholders.get(id)?.copies ?? [];
  return { renderer, render, copies, snapshots: () => snapshots };
}

/** Whether a copy fills the placeholder: from its origin, at its full size. */
function whole(copy: number[] | undefined, width: number, height: number): boolean {
  if (!copy) return false;
  const [, , w, h, dx, dy, dw, dh] = copy;
  return dx === 0 && dy === 0 && w === width && h === height && dw === width && dh === height;
}

test("glass off screen is not drawn, and a frame with nothing new on screen draws nothing", () => {
  const { render, copies, snapshots } = setup([1, 2]);
  const onScreen = surface(1, 10, 10);
  const below = surface(2, 10, 5000);
  expect(render([onScreen, below]).surfaces).toBe(1);
  expect(copies(1)).toHaveLength(1);
  expect(copies(2)).toHaveLength(0);
  expect(snapshots()).toBe(1);
  // Nothing changed on screen: no snapshot of the GL canvas, no copies.
  expect(render([onScreen, below]).surfaces).toBe(0);
  expect(copies(1)).toHaveLength(0);
  expect(snapshots()).toBe(1);
  // The glass below moving further off screen changes nothing either.
  expect(render([onScreen, surface(2, 10, 6000)]).surfaces).toBe(0);
  expect(snapshots()).toBe(1);
});

test("glass whose shadow alone reaches the viewport is drawn", () => {
  const { render, copies } = setup([1, 2]);
  // The box ends 10 px above the viewport; its 20 px bleed reaches into it. (Other glass reads
  // the page, so there is a page to draw over.)
  render([surface(1, 10, -50), surface(2, 300, 300)]);
  expect(copies(1)).toHaveLength(1);
});

test("glass coming back on screen is drawn whole on its first frame there", () => {
  const { render, copies } = setup([1]);
  render([surface(1, 10, 10)]);
  expect(whole(copies(1)[0], 140, 80)).toBe(true);
  // Scrolled away (the renderer culls it), then back where it was: drawn whole again.
  render([surface(1, 10, 5000)]);
  expect(copies(1)).toHaveLength(0);
  render([surface(1, 10, 10)]);
  expect(copies(1)).toHaveLength(1);
  expect(whole(copies(1)[0], 140, 80)).toBe(true);
});

test("glass the page stops sending is drawn whole when it is sent again", () => {
  const { render, copies } = setup([1, 2]);
  const glass = surface(1, 10, 10);
  render([glass, surface(2, 300, 10)]);
  render([surface(2, 300, 10)]);
  expect(copies(1)).toHaveLength(0);
  // Unchanged since it was last drawn, and still drawn again in full.
  render([glass, surface(2, 300, 10)]);
  expect(copies(1)).toHaveLength(1);
  expect(whole(copies(1)[0], 140, 80)).toBe(true);
  expect(copies(2)).toHaveLength(0);
});

test("a surface the renderer draws always reaches the viewport by the page's test", () => {
  let seed = 7;
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  for (let index = 0; index < 300; index += 1) {
    const scale = 0.5 + random() * 1.5;
    const bleed = Math.round(random() * 40);
    const x = -400 + random() * (VIEW.width + 800);
    const y = -400 + random() * (VIEW.height + 800);
    const glass = surface(1, x, y, bleed, scale);
    const lens = random() < 0.5;
    const shapes = lens
      ? [
          body(100, 40),
          {
            ...body(60, 60, { role: "lens", magnify: 0.6 }),
            rect: { x: -40, y: -40, width: 60, height: 60 },
          },
        ]
      : glass.shapes;
    const frost = random() < 0.5 ? random() * 30 : 0;
    const frame: SurfaceFrame = { ...glass, shapes, material: { ...material, frost } };
    const { render, copies } = setup([1, 2]);
    render([frame, surface(2, 350, 280)]);
    if (copies(1).length > 0)
      expect(
        reachesViewport(frame.screen, frame.size, frame.bleed, frame.shapes, frost, VIEW),
      ).toBe(true);
  }
});

test("the page's viewport test counts the bleed, the scale, shapes past the box and frost", () => {
  const size = { width: 100, height: 40 };
  const shapes = [body(100, 40)];
  const at = (x: number, y: number, scale = 1) => ({
    x,
    y,
    width: 100 * scale,
    height: 40 * scale,
  });
  const bleed = [20, 20, 20, 20] as const;
  expect(reachesViewport(at(10, 10), size, bleed, shapes, 0, VIEW)).toBe(true);
  expect(reachesViewport(at(10, 5000), size, bleed, shapes, 0, VIEW)).toBe(false);
  // A glass body reads past its bleed. Isolate bleed with a resting thumb.
  const thumb = [body(100, 40, { role: "thumb" })];
  expect(reachesViewport(at(10, -50), size, bleed, thumb, 0, VIEW)).toBe(true);
  expect(reachesViewport(at(10, -50), size, [0, 0, 0, 0], thumb, 0, VIEW)).toBe(false);
  // Scaled down by half, the same bleed covers half the distance.
  expect(reachesViewport(at(10, -35, 0.5), size, bleed, thumb, 0, VIEW)).toBe(false);
  expect(reachesViewport(at(10, -25, 0.5), size, bleed, thumb, 0, VIEW)).toBe(true);
  // A lens reaching 100 px past the box's right edge into the viewport from the left.
  const lens: Shape = {
    ...body(100, 40, { role: "lens" }),
    rect: { x: 100, y: 0, width: 100, height: 40 },
  };
  expect(reachesViewport(at(-180, 10), size, [0, 0, 0, 0], [lens], 0, VIEW)).toBe(true);
  expect(reachesViewport(at(-180, 10), size, [0, 0, 0, 0], shapes, 0, VIEW)).toBe(false);
  // A reflection reaches 60 px out, scaled with the body. Frost adds its own reach.
  expect(reachesViewport(at(10, -95), size, [0, 0, 0, 0], shapes, 0, VIEW)).toBe(true);
  expect(reachesViewport(at(10, -55, 0.5), size, [0, 0, 0, 0], shapes, 0, VIEW)).toBe(false);
  expect(reachesViewport(at(10, -120), size, [0, 0, 0, 0], shapes, 0, VIEW)).toBe(false);
  expect(reachesViewport(at(10, -120), size, [0, 0, 0, 0], shapes, 10, VIEW)).toBe(true);
});

test("renderer.reset() clears scene state so a pooled worker serves a new scene cleanly", () => {
  const { renderer, render, copies } = setup([1]);
  expect(render([surface(1, 10, 10)]).surfaces).toBe(1);
  expect(copies(1)).toHaveLength(1);
  renderer.reset();
  // Re-attach fresh surface id 1 after reset: draws whole again with zero stale signatures.
  const next = placeholder();
  renderer.attach(1, next.canvas);
  expect(render([surface(1, 10, 10)]).surfaces).toBe(1);
  expect(whole(next.copies[0], 140, 80)).toBe(true);
});
