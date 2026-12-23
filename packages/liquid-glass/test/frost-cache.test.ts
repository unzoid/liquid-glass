import { expect, test } from "vite-plus/test";
import {
  FrostCache,
  frostCell,
  frostReach,
  gaussianLinearKernel,
  gaussianWeights,
  uncovered,
} from "../src/render/frost";
import { joinExact, withPainted, type Box } from "../src/render/rect";
import { recordingGl } from "./gl-stub";

const VIEW = { width: 800, height: 600 };

function setup() {
  const recording = recordingGl();
  const cache = new FrostCache(recording.gl);
  const target = { texture: {}, framebuffer: {}, width: 800, height: 600 };
  const source = (signature: string) => ({
    target,
    signature,
    valid: [[0, 0, 800, 600] as Box],
  });
  /** The scissor of each pass drawn since the last call: [x, y, width, height]. */
  const passes = () => {
    const out: number[][] = [];
    let scissor: number[] = [];
    for (const call of recording.calls) {
      if (call.name === "scissor") scissor = call.args as number[];
      if (call.name === "drawArrays") out.push(scissor);
    }
    recording.calls.length = 0;
    return out;
  };
  return { recording, cache, source, passes };
}

// Sigma 8 CSS px: 3.2 px cells, 7 taps, a 250 × 188 cell texture.
test("glass moving inside what was frosted blurs nothing, and moving out blurs only the new strip", () => {
  const { cache, source, passes } = setup();
  const page = source("a");
  cache.ensure("page", page, 8, 1.4, [[100, 100, 200, 150]], VIEW);
  // Downsample, across, down: the need and its 64 px margin, in cells.
  expect(passes().at(-1)).toEqual([11, 11, 72, 56]);
  cache.ensure("page", page, 8, 1.4, [[101, 100, 201, 150]], VIEW);
  expect(passes()).toHaveLength(0);
  // 100 px to the right: only the cells past what was blurred.
  cache.ensure("page", page, 8, 1.4, [[200, 100, 300, 150]], VIEW);
  const strip = passes();
  expect(strip).toHaveLength(3);
  expect(strip.at(-1)).toEqual([83, 11, 31, 56]);
  // Back where it started, and anywhere between: all still held.
  cache.ensure("page", page, 8, 1.4, [[100, 100, 200, 150]], VIEW);
  cache.ensure("page", page, 8, 1.4, [[150, 100, 250, 150]], VIEW);
  expect(passes()).toHaveLength(0);
});

test("changing backdrops keep bilinear neighbours and resume prefetching once still", () => {
  const { cache, source, passes } = setup();
  const blur = (signature: string, x: number) => {
    cache.ensure("page", source(signature), 8, 1.4, [[x, 100, x + 100, 150]], VIEW);
    return passes();
  };
  blur("a", 100);
  for (const signature of ["b", "c"]) {
    // The read covers columns 31..62 and rows 31..46. One more on each side for
    // bilinear interpolation, then seven taps on each axis for the Gaussian.
    expect(blur(signature, 100)).toEqual([
      [23, 23, 48, 32],
      [30, 23, 34, 32],
      [30, 30, 34, 18],
    ]);
  }
  expect(blur("c", 100)).toHaveLength(0);
  // Column 63 was the apron. Moving into it must also prepare column 64.
  expect(blur("c", 103).length).toBeGreaterThan(0);
  expect(blur("c", 130)).toHaveLength(0);
});

test("glass far apart shares one frost texture, blurred only around each", () => {
  const { recording, cache, source, passes } = setup();
  const near: Box = [100, 100, 200, 150];
  const far: Box = [600, 450, 700, 500];
  const first = cache.ensure("page", source("a"), 8, 1.4, [near, far], VIEW);
  // One frost texture, plus the downsample and across scratch.
  expect(recording.named("createTexture")).toHaveLength(3);
  const drawn = passes();
  expect(drawn).toHaveLength(6);
  const blurred = drawn.slice(-2);
  expect(blurred).toEqual([
    [11, 11, 72, 56],
    [167, 120, 72, 57],
  ]);
  // The two clusters moving apart or together keep the same texture.
  const again = cache.ensure("page", source("a"), 8, 1.4, [far], VIEW);
  expect(again.texture).toBe(first.texture);
  expect(passes()).toHaveLength(0);
});

test("frost batches by target and downsamples overlapping kernels once without filling gaps", () => {
  const { recording, cache, source, passes } = setup();
  const left: Box = [100, 100, 200, 150];
  const right: Box = [220, 100, 320, 150];
  cache.ensure("page", source("a"), 8, 1.4, [left], VIEW);
  passes();
  cache.ensure("page", source("b"), 8, 1.4, [left, right], VIEW);
  expect(recording.named("bindFramebuffer")).toHaveLength(3);
  // Source pixels changed, but both programs still hold their kernel parameters.
  expect(recording.named("uniform2fv")).toHaveLength(0);
  expect(recording.named("uniform1i")).toHaveLength(0);
  expect(recording.named("uniform1f")).toHaveLength(0);
  expect(passes()).toEqual([
    [23, 23, 85, 32],
    [30, 23, 34, 32],
    [67, 23, 34, 32],
    [30, 30, 34, 18],
    [67, 30, 34, 18],
  ]);
  // Only the downsample bridged the gap. It still needs both blur passes.
  cache.ensure("page", source("b"), 8, 1.4, [[206, 110, 211, 121]], VIEW);
  expect(passes().length).toBeGreaterThan(0);
});

test("frosts of one size share their scratch targets; only the blurred texture is their own", () => {
  const { recording, cache, source } = setup();
  const need: Box[] = [[100, 100, 200, 150]];
  cache.ensure("page", source("a"), 8, 1.4, need, VIEW);
  expect(recording.named("createTexture")).toHaveLength(3);
  // Same sigma (so the same cells), other gamma: one more texture.
  cache.ensure("page", source("a"), 8, 0.8, need, VIEW);
  expect(recording.named("createTexture")).toHaveLength(4);
  // Another sigma has other cells: its own scratch too.
  cache.ensure("page", source("a"), 12, 1.4, need, VIEW);
  expect(recording.named("createTexture")).toHaveLength(7);
  // Unused for long enough, everything goes.
  for (let frame = 0; frame < 121; frame += 1) cache.beginFrame();
  cache.sweep();
  expect(recording.named("deleteTexture")).toHaveLength(7);
});

test("downsampling selects the full bilinear grid for each cell size, up to 8 by 8", () => {
  const { recording, cache, source } = setup();
  // Sigma 10 gives a four CSS pixel cell. Cross each two-texel threshold by
  // a fraction of a texel, including the cap on very dense targets.
  let grid: unknown;
  for (let taps = 1; taps <= 8; taps += 1) {
    for (const width of [(taps - 1) * 400 + 1, taps * 400, taps * 400 + 1]) {
      const page = source(`${taps}-${width}`);
      recording.calls.length = 0;
      cache.ensure(
        "page",
        { ...page, target: { ...page.target, width } },
        10,
        1.4,
        [[100, 100, 200, 150]],
        VIEW,
      );
      const uploaded = recording
        .named("uniform1i")
        .find((call) => recording.uniformName(call.args[0]) === "uTaps");
      if (uploaded) grid = uploaded.args[1];
      expect(grid).toBe(Math.min(8, Math.ceil(width / 400)));
    }
  }
});

test("the blur's weights are worked out once per frost, as the shader did per pixel", () => {
  const { recording, cache, source } = setup();
  cache.ensure("page", source("a"), 8, 1.4, [[100, 100, 200, 150]], VIEW);
  const upload = recording
    .named("uniform2fv")
    .find((call) => recording.uniformName(call.args[0]) === "uKernel");
  const center = recording
    .named("uniform1f")
    .find((call) => recording.uniformName(call.args[0]) === "uCenterWeight");
  const kernel = gaussianLinearKernel(8 / 3.2, 7);
  expect(upload?.args[1]).toEqual(kernel.kernel);
  expect(center?.args[1]).toBeCloseTo(kernel.center, 6);
  const weights = gaussianWeights(8 / 3.2);
  for (let tap = 1; tap <= 16; tap += 1)
    expect(weights[tap - 1]).toBeCloseTo(Math.exp((-0.5 * tap * tap) / 6.25), 6);
});

test("the cells no box holds are exactly what is left uncovered, and joins never grow a region", () => {
  let seed = 11;
  const random = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor((seed / 2147483648) * n);
  };
  const randomBox = (): Box => {
    const x = random(20);
    const y = random(20);
    return [x, y, x + 1 + random(12), y + 1 + random(12)];
  };
  const inside = (box: Box, x: number, y: number) =>
    x >= box[0] && x < box[2] && y >= box[1] && y < box[3];
  for (let round = 0; round < 200; round += 1) {
    let held: Box[] = [];
    for (let count = random(5); count > 0; count -= 1)
      for (const piece of uncovered(held, randomBox())) held = joinExact(held, piece);
    const box = randomBox();
    const pieces = uncovered(held, box);
    for (let x = 0; x < 34; x += 1) {
      for (let y = 0; y < 34; y += 1) {
        const wanted = inside(box, x, y) && !held.some((h) => inside(h, x, y));
        const covering = pieces.filter((piece) => inside(piece, x, y)).length;
        expect(covering).toBe(wanted ? 1 : 0);
        // Held boxes stay disjoint: no cell is claimed twice, so none is claimed unblurred.
        expect(held.filter((h) => inside(h, x, y)).length).toBeLessThanOrEqual(1);
      }
    }
  }
});

test("frost blurs only cells whose taps stay inside what the backdrop holds, and fills the rest once it does", () => {
  const recording = recordingGl();
  const cache = new FrostCache(recording.gl);
  const view = { width: 1200, height: 800 };
  const target = { texture: {}, framebuffer: {}, width: 1200, height: 800 };
  const cell = 3.2;
  /** Each pass's scissor in CSS px, as [left, top, right, bottom]. */
  const drawn = () => {
    const out: Box[][] = [];
    let scissor: number[] = [];
    let pass: Box[] = [];
    for (const call of recording.calls) {
      if (call.name === "scissor") scissor = call.args as number[];
      if (call.name !== "drawArrays") continue;
      const [x, y, w, h] = scissor as [number, number, number, number];
      pass.push([x * cell, y * cell, (x + w) * cell, (y + h) * cell]);
      if (pass.length === 3) {
        out.push(pass);
        pass = [];
      }
    }
    recording.calls.length = 0;
    return out;
  };
  const inside = (outer: Box, inner: Box) =>
    inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3];
  const blursRow = (passes: Box[][], y: number) =>
    passes.some(([, , blurred]) => blurred[1] <= y && y < blurred[3]);

  const first: Box = [250, 50, 450, 250];
  cache.ensure(
    "page",
    { target, signature: "a", valid: [first] },
    8,
    1.4,
    [[300, 100, 400, 200]],
    view,
  );
  const before = drawn();
  expect(before.length).toBeGreaterThan(0);
  // The downsample reads every cell a blurred cell's taps reach: none of them past the backdrop.
  for (const [down] of before) expect(inside(first, down)).toBe(true);
  // Cells near the bottom edge would read past it: left for when the backdrop holds more.
  expect(blursRow(before, 240)).toBe(false);

  const grown: Box = [250, 50, 450, 400];
  cache.ensure(
    "page",
    { target, signature: "a", valid: [grown] },
    8,
    1.4,
    [[300, 100, 400, 280]],
    view,
  );
  const after = drawn();
  for (const [down] of after) expect(inside(grown, down)).toBe(true);
  // The band frame 0 could not blur (its taps reached past y = 250) is blurred now.
  expect(blursRow(after, 240)).toBe(true);
});

test("a painted region holds exactly the pixels painted: overlapping paints never claim their L's corner", () => {
  // Two overlapping paints make an L; their bounding box's far corner was never painted.
  const l = withPainted(withPainted([], [[0, 0, 100, 40]]), [[0, 0, 40, 100]]);
  expect(l.some((box) => box[2] > 40 && box[3] > 40)).toBe(false);
  let seed = 7;
  const random = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor((seed / 2147483648) * n);
  };
  const inside = (box: Box, x: number, y: number) =>
    x >= box[0] && x < box[2] && y >= box[1] && y < box[3];
  for (let round = 0; round < 200; round += 1) {
    const paints: Box[] = [];
    let region: Box[] = [];
    for (let count = 1 + random(6); count > 0; count -= 1) {
      const x = random(20);
      const y = random(20);
      const batch: Box[] = [[x, y, x + 1 + random(12), y + 1 + random(12)]];
      paints.push(...batch);
      region = withPainted(region, batch);
    }
    for (let x = 0; x < 34; x += 1)
      for (let y = 0; y < 34; y += 1)
        expect(region.some((box) => inside(box, x, y))).toBe(
          paints.some((box) => inside(box, x, y)),
        );
  }
});

test("blurring chooses the painted box that covers the full kernel reach, never leaving an unblurred edge band", () => {
  const recording = recordingGl();
  const cache = new FrostCache(recording.gl);
  const target = {
    framebuffer: {} as WebGLFramebuffer,
    texture: {} as WebGLTexture,
    width: 1200,
    height: 800,
  };
  const view = { width: 1200, height: 800 };
  for (const sigma of [3, 6, 8, 10, 12, 18, 24]) {
    recording.calls.length = 0;
    const cell = frostCell(sigma);
    const reach = frostReach(sigma);
    const need: Box = [503.5, 80.5, 760.25, 720.75];
    // An older painted box still covers raw `need` on the left (only 3.5 px of slack), while a
    // newer box covers the full blur reach around `need`.
    const older: Box = [500, 50, 820, 760];
    const newer: Box = [need[0] - reach, need[1] - reach, need[2] + reach, need[3] + reach];

    cache.ensure(
      "page",
      { target, signature: `v-${sigma}`, valid: [older, newer] },
      sigma,
      0.8,
      [need],
      view,
    );
    const blurred: Box[] = [];
    let step = 0;
    let last: Box = [0, 0, 0, 0];
    for (const call of recording.calls) {
      if (call.name === "scissor") {
        const [x, y, w, h] = call.args as number[];
        last = [x * cell, y * cell, (x + w) * cell, (y + h) * cell];
      } else if (call.name === "drawArrays") {
        step += 1;
        if (step % 3 === 0) blurred.push(last);
      }
    }
    expect(blurred.length).toBeGreaterThan(0);
    // Every pixel of `need` — including all four edge bands — must be written into `entry.blurred`.
    const coversAll = blurred.some(
      (b) => b[0] <= need[0] && b[1] <= need[1] && b[2] >= need[2] && b[3] >= need[3],
    );
    expect(coversAll).toBe(true);
  }
});
