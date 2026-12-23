import {
  abortProgram,
  beginProgram,
  createTarget,
  deleteTarget,
  finishProgram,
  drawState,
  type GL,
  invalidateColor,
  type PendingProgram,
  type Target,
  uniforms,
} from "./gl";
import {
  expand,
  holding,
  intersect,
  intersects,
  isEmpty,
  joinExact,
  type Box,
  type Region,
} from "./rect";
import blurFragment from "./shaders/frost-blur.frag.glsl?raw";
import downFragment from "./shaders/frost-down.frag.glsl?raw";
import fullscreenVertex from "./shaders/fullscreen.vert.glsl?raw";

/**
 * Frost is a blurred copy of a backdrop, computed on a grid of small cells and only where
 * frosted glass reads it: average each 4 px cell (in a gamma that favours light or dark
 * detail), then a separable Gaussian of the frost's full sigma over the cells, read
 * bilinearly by the glass. The cells are a quarter of the sigma or less, so the Gaussian
 * spans several of them and no cell shows. It stays valid until its backdrop changes, so glass
 * gliding over a still page reuses it, and a margin around what was needed lets small moves
 * reuse it too.
 */

/** Extra CSS px frosted around what glass needs, so small moves don't recompute. */
const MARGIN = 64;
/** Largest cell, CSS px; the downsample reads up to 8 × 8 bilinear taps per cell. */
const MAX_CELL = 4;
/** Cells per sigma, at least: the Gaussian spans 2.5 cells per sigma at the largest cell. */
const CELLS_PER_SIGMA = 2.5;
/** Most taps to either side of the separable Gaussian (the shader's loop bound). */
const MAX_TAPS = 16;
/** Linearly paired taps (2 discrete taps per hardware bilinear fetch). */
const MAX_PAIRS = MAX_TAPS / 2;

/**
 * The cell size, CSS px, for a frost of `sigma`. A frost too wide for the Gaussian's taps at the
 * largest cell takes larger cells, so the taps still span 2.5
 * sigma to either side.
 */
export function frostCell(sigma: number): number {
  const cell = Math.min(MAX_CELL, Math.max(1, sigma / CELLS_PER_SIGMA));
  return Math.max(cell, (2.5 * sigma) / MAX_TAPS);
}

export function frostTaps(sigma: number): number {
  return Math.min(MAX_TAPS, Math.ceil((2.5 * sigma) / frostCell(sigma)));
}

/**
 * Extra CSS px the backdrop must be painted past a glass read so every cell of the read can
 * blur inside `safeCells` without touching unpainted pixels, even at fractional positions.
 */
export function frostReach(sigma: number): number {
  if (sigma <= 0) return 0;
  const cell = frostCell(sigma);
  return (frostTaps(sigma) + 2) * cell + 2;
}

export interface FrostSource {
  readonly target: Target;
  /** Changes whenever the backdrop's content changes. */
  readonly signature: string;
  /** Where the backdrop is valid, CSS px. */
  readonly valid: Region;
}

export interface Frost {
  readonly texture: WebGLTexture;
  /** Multiply a screen CSS position by this to get the frost texture's uv. */
  readonly uvScale: readonly [number, number];
  readonly gamma: number;
}

export interface LinearKernel {
  readonly center: number;
  readonly pairs: number;
  /** Packed [offset0, weight0, offset1, weight1, ...] for `uKernel` (normalized). */
  readonly kernel: Float32Array;
}

interface Entry {
  readonly cell: number;
  readonly sigma: number;
  readonly taps: number;
  /** Pre-normalized bilinear tap pairs matching `gaussianWeights(sigma)`. */
  readonly linear: LinearKernel;
  readonly gamma: number;
  readonly width: number;
  readonly height: number;
  readonly blurred: Target;
  readonly frost: Frost;
  signature: string;
  /** Where `blurred` holds the frost of `signature`, in cells: exactly what was blurred. */
  valid: Box[];
  usedAt: number;
}

/**
 * The downsampled cells and the first blur pass: written and read within one `compute`, so every
 * entry of a size shares them.
 */
interface Scratch {
  readonly down: Target;
  readonly across: Target;
}

/** More separate boxes than this in an entry's validity and it is blurred afresh. */
const MAX_VALID_BOXES = 12;

const DOWN_UNIFORMS = ["uSource", "uSourceSize", "uCell", "uTaps", "uGamma"] as const;
const BLUR_UNIFORMS = [
  "uSource",
  "uInvSize",
  "uStep",
  "uCenterWeight",
  "uPairs",
  "uKernel",
] as const;

export class FrostCache {
  private down: WebGLProgram | null = null;
  private blur: WebGLProgram | null = null;
  private uDown: Record<(typeof DOWN_UNIFORMS)[number], WebGLUniformLocation | null> | null = null;
  private uBlur: Record<(typeof BLUR_UNIFORMS)[number], WebGLUniformLocation | null> | null = null;
  private pending: { down: PendingProgram; blur: PendingProgram } | null;
  private readonly entries = new Map<string, Entry>();
  private readonly scratch = new Map<string, Scratch>();
  private frame = 0;
  private blurSigma = Number.NaN;
  private blurTaps = -1;

  static begin(gl: GL): { down: PendingProgram; blur: PendingProgram } {
    return {
      down: beginProgram(gl, "frost downsample", fullscreenVertex, downFragment),
      blur: beginProgram(gl, "frost blur", fullscreenVertex, blurFragment),
    };
  }

  constructor(
    private readonly gl: GL,
    pending?: { down: PendingProgram; blur: PendingProgram } | null,
  ) {
    // Keep pending programs unfinished until the first frosted surface actually blurs, so
    // clear-glass scenes never pay frost shader compile/link time at startup.
    this.pending = pending ?? null;
  }

  private ensurePrograms(): {
    down: WebGLProgram;
    blur: WebGLProgram;
    uDown: Record<(typeof DOWN_UNIFORMS)[number], WebGLUniformLocation | null>;
    uBlur: Record<(typeof BLUR_UNIFORMS)[number], WebGLUniformLocation | null>;
  } {
    if (this.down && this.blur && this.uDown && this.uBlur) {
      return { down: this.down, blur: this.blur, uDown: this.uDown, uBlur: this.uBlur };
    }
    const gl = this.gl;
    const started = this.pending ?? FrostCache.begin(gl);
    this.pending = null;
    const down = finishProgram(gl, started.down);
    const blur = finishProgram(gl, started.blur);
    const uDown = uniforms(gl, down, DOWN_UNIFORMS);
    const uBlur = uniforms(gl, blur, BLUR_UNIFORMS);
    drawState(gl).use(down);
    gl.uniform1i(uDown.uSource, 0);
    drawState(gl).use(blur);
    gl.uniform1i(uBlur.uSource, 0);
    this.down = down;
    this.blur = blur;
    this.uDown = uDown;
    this.uBlur = uBlur;
    return { down, blur, uDown, uBlur };
  }

  beginFrame(): void {
    this.frame += 1;
  }

  /**
   * Frost of `source` at `sigma` CSS px, valid at least over every box of `need` (screen CSS
   * px). `key` names the source texture; entries are per source, sigma and gamma.
   */
  ensure(
    key: string,
    source: FrostSource,
    sigma: number,
    gamma: number,
    need: Region,
    viewport: { width: number; height: number },
  ): Frost {
    const gl = this.gl;
    const cell = frostCell(sigma);
    const width = Math.max(1, Math.ceil(viewport.width / cell));
    const height = Math.max(1, Math.ceil(viewport.height / cell));
    const id = `${key}|${sigma}|${gamma}`;
    let entry = this.entries.get(id);
    if (entry && (entry.width !== width || entry.height !== height)) {
      this.free(id, entry);
      entry = undefined;
    }
    const changed = entry !== undefined && entry.signature !== source.signature;
    if (!entry) {
      const blurred = createTarget(gl, width, height);
      const scaled = sigma / cell;
      const taps = frostTaps(sigma);
      entry = {
        cell,
        sigma: scaled,
        taps,
        linear: gaussianLinearKernel(scaled, taps),
        gamma,
        width,
        height,
        blurred,
        frost: {
          texture: blurred.texture,
          uvScale: [1 / (cell * width), 1 / (cell * height)],
          gamma,
        },
        signature: "",
        valid: [],
        usedAt: this.frame,
      };
      this.entries.set(id, entry);
    }
    entry.usedAt = this.frame;
    if (changed) entry.valid = [];
    entry.signature = source.signature;
    let freshBlurred = entry.valid.length === 0;
    const pending: Box[] = [];
    for (const box of need) {
      if (isEmpty(box)) continue;
      const cells = toCells(box, cell, entry);
      if (isEmpty(cells)) continue;
      // Bilinear sampling can reach either neighbour of an edge cell. Keep that apron
      // even when a later frame moves within the cells computed on a scrolling frame.
      const read = intersect(expand(cells, 1), [0, 0, width, height]);
      if (!uncovered(entry.valid, read).length) continue;
      // A new signature discards all speculative work. Resume prefetching on a miss
      // against a still backdrop, when nearby cells can actually be reused.
      const wanted = changed ? read : toCells(expand(box, MARGIN), cell, entry);
      const safe = intersect(wanted, safeCells(entry, source, box, viewport));
      if (isEmpty(safe)) continue;
      let pieces = uncovered(entry.valid, safe);
      if (entry.valid.length + pieces.length > MAX_VALID_BOXES) {
        entry.valid = [];
        freshBlurred = true;
        pieces = [safe];
      }
      for (const piece of pieces) {
        pending.push(piece);
        entry.valid = joinExact(entry.valid, piece);
      }
    }
    if (pending.length) this.compute(entry, source, pending, viewport, freshBlurred);
    return entry.frost;
  }

  /** Drop entries no frame has used for a while (their glass went away). */
  sweep(): void {
    for (const [id, entry] of this.entries)
      if (this.frame - entry.usedAt > 120) this.free(id, entry);
  }

  /** Release cached frost targets while keeping compiled shaders for a pooled worker. */
  reset(): void {
    for (const [id, entry] of this.entries) this.free(id, entry);
    this.frame = 0;
    this.blurSigma = Number.NaN;
    this.blurTaps = -1;
  }

  dispose(): void {
    for (const [id, entry] of this.entries) this.free(id, entry);
    if (this.down) this.gl.deleteProgram(this.down);
    if (this.blur) this.gl.deleteProgram(this.blur);
    if (this.pending) {
      abortProgram(this.gl, this.pending.down);
      abortProgram(this.gl, this.pending.blur);
      this.pending = null;
    }
    this.down = null;
    this.blur = null;
    this.uDown = null;
    this.uBlur = null;
  }

  /**
   * Finish each target for the entire region before switching framebuffers. The two
   * scratch textures have no readers outside this batch, and overlapping kernels
   * need exactly the same intermediate texels wherever they meet.
   */
  private compute(
    entry: Entry,
    source: FrostSource,
    cells: Region,
    viewport: { width: number; height: number },
    freshBlurred: boolean,
  ): void {
    const gl = this.gl;
    const { down: downProg, blur: blurProg, uDown, uBlur } = this.ensurePrograms();
    const scratch = this.scratchFor(entry.width, entry.height);
    const c = entry.cell;
    const bounds: Box = [0, 0, entry.width, entry.height];
    const down = kernelRegion(cells, entry.taps, entry.taps, bounds);
    const across = kernelRegion(cells, 0, entry.taps, bounds);

    const state = drawState(gl);
    state.blend(false);
    state.viewport(0, 0, entry.width, entry.height);

    state.use(downProg);
    state.framebuffer(scratch.down.framebuffer);
    invalidateColor(gl);
    state.texture(0, source.target.texture);
    state.uniform2f(uDown.uSourceSize, source.target.width, source.target.height);
    const texelsPerCell = (c * source.target.width) / viewport.width;
    state.uniform1f(uDown.uCell, texelsPerCell);
    // Enough bilinear samples to touch every source texel of a cell, at most 8 × 8.
    state.uniform1i(uDown.uTaps, Math.min(8, Math.max(1, Math.ceil(texelsPerCell / 2))));
    state.uniform1f(uDown.uGamma, entry.gamma);
    drawRegion(gl, down);

    const invW = 1 / entry.width;
    const invH = 1 / entry.height;
    const { center, pairs, kernel } = entry.linear;
    state.use(blurProg);
    state.uniform2f(uBlur.uInvSize, invW, invH);
    state.uniform1f(uBlur.uCenterWeight, center);
    state.uniform1i(uBlur.uPairs, pairs);
    if (this.blurSigma !== entry.sigma || this.blurTaps !== entry.taps) {
      gl.uniform2fv(uBlur.uKernel, kernel, 0, pairs * 2);
      this.blurSigma = entry.sigma;
      this.blurTaps = entry.taps;
    }

    state.framebuffer(scratch.across.framebuffer);
    invalidateColor(gl);
    state.texture(0, scratch.down.texture);
    state.uniform2f(uBlur.uStep, invW, 0);
    drawRegion(gl, across);

    state.framebuffer(entry.blurred.framebuffer);
    if (freshBlurred) invalidateColor(gl);
    state.texture(0, scratch.across.texture);
    state.uniform2f(uBlur.uStep, 0, invH);
    drawRegion(gl, cells);
  }

  private scratchFor(width: number, height: number): Scratch {
    const id = `${width}x${height}`;
    let scratch = this.scratch.get(id);
    if (!scratch) {
      scratch = {
        down: createTarget(this.gl, width, height),
        across: createTarget(this.gl, width, height),
      };
      this.scratch.set(id, scratch);
    }
    return scratch;
  }

  private free(id: string, entry: Entry): void {
    deleteTarget(this.gl, entry.blurred);
    this.entries.delete(id);
    for (const other of this.entries.values())
      if (other.width === entry.width && other.height === entry.height) return;
    const size = `${entry.width}x${entry.height}`;
    const scratch = this.scratch.get(size);
    if (!scratch) return;
    deleteTarget(this.gl, scratch.down);
    deleteTarget(this.gl, scratch.across);
    this.scratch.delete(size);
  }
}

/**
 * The blur's weights for taps 1..MAX_TAPS: exp(-0.5 tap² / sigma²), each step rounded to float
 * as the shader computed them per pixel before.
 */
export function gaussianWeights(sigma: number): Float32Array {
  const weights = new Float32Array(MAX_TAPS);
  const s = Math.fround(Math.max(sigma, 0.01));
  const variance = Math.fround(s * s);
  for (let tap = 1; tap <= MAX_TAPS; tap += 1) {
    const exponent = Math.fround(Math.fround(-0.5 * tap * tap) / variance);
    weights[tap - 1] = Math.exp(exponent);
  }
  return weights;
}

/**
 * Pair adjacent discrete Gaussian taps into pre-normalized hardware linear-filter samples:
 * `weight * lerp(tex[2k-1], tex[2k], offset - (2k-1)) == w[2k-1]*tex[2k-1] + w[2k]*tex[2k]`.
 * Mathematically identical to the discrete kernel at every interior and clamped-edge texel.
 */
export function gaussianLinearKernel(sigma: number, taps: number): LinearKernel {
  const weights = gaussianWeights(sigma);
  const clamped = Math.min(MAX_TAPS, Math.max(0, taps));
  let total = 1;
  for (let tap = 1; tap <= clamped; tap += 1) total += 2 * (weights[tap - 1] ?? 0);
  const invTotal = 1 / total;
  const kernel = new Float32Array(MAX_PAIRS * 2);
  let pairs = 0;
  for (let tap = 1; tap <= clamped; tap += 2) {
    const w1 = (weights[tap - 1] ?? 0) * invTotal;
    if (tap + 1 <= clamped) {
      const w2 = (weights[tap] ?? 0) * invTotal;
      const combined = w1 + w2;
      kernel[pairs * 2] = combined > 0 ? (tap * w1 + (tap + 1) * w2) / combined : tap;
      kernel[pairs * 2 + 1] = combined;
    } else {
      kernel[pairs * 2] = tap;
      kernel[pairs * 2 + 1] = w1;
    }
    pairs += 1;
  }
  return { center: invTotal, pairs, kernel };
}

/**
 * The cells whose blur reads only backdrop the source holds around `need`: `compute` downsamples
 * `taps` cells past each blurred one, so they stay that far inside the held box. A side on the
 * viewport's edge is exempt, as the texture clamps there.
 */
function safeCells(
  entry: Entry,
  source: FrostSource,
  need: Box,
  viewport: { width: number; height: number },
): Box {
  const c = entry.cell;
  const t = entry.taps;
  const cells = toCells(need, c, entry);
  // Look up the painted box that holds the full blur kernel around `need`, not just `need`
  // itself, so an older narrower paint can't clip an edge band out of `need`.
  const required = intersect(
    [(cells[0] - t) * c, (cells[1] - t) * c, (cells[2] + t) * c, (cells[3] + t) * c],
    [0, 0, viewport.width, viewport.height],
  );
  const held = holding(source.valid, required);
  if (isEmpty(held)) return [0, 0, 0, 0];
  return [
    held[0] > 0 ? Math.ceil(held[0] / c) + t : 0,
    held[1] > 0 ? Math.ceil(held[1] / c) + t : 0,
    held[2] < viewport.width ? Math.floor(held[2] / c) - t : entry.width,
    held[3] < viewport.height ? Math.floor(held[3] / c) - t : entry.height,
  ];
}

/** The cells of the entry a CSS box touches. */
function toCells(box: Box, cell: number, entry: { width: number; height: number }): Box {
  return intersect(
    [
      Math.floor(box[0] / cell),
      Math.floor(box[1] / cell),
      Math.ceil(box[2] / cell),
      Math.ceil(box[3] / cell),
    ],
    [0, 0, entry.width, entry.height],
  );
}

/** The parts of `box` no box of `region` holds, as disjoint boxes. */
export function uncovered(region: readonly Box[], box: Box): Box[] {
  let rest: Box[] = [box];
  for (const held of region) {
    if (!rest.length) break;
    const next: Box[] = [];
    for (const piece of rest) subtract(piece, held, next);
    rest = next;
  }
  return rest;
}

/** `box` less `cut`, pushed onto `out` as up to four boxes: above, below, left, right. */
function subtract(box: Box, cut: Box, out: Box[]): void {
  if (!intersects(box, cut)) {
    out.push(box);
    return;
  }
  const [x0, y0, x1, y1] = box;
  const top = Math.max(y0, cut[1]);
  const bottom = Math.min(y1, cut[3]);
  if (cut[1] > y0) out.push([x0, y0, x1, cut[1]]);
  if (cut[3] < y1) out.push([x0, cut[3], x1, y1]);
  if (cut[0] > x0) out.push([x0, top, cut[0], bottom]);
  if (cut[2] < x1) out.push([cut[2], top, x1, bottom]);
}

/** Include every tap this pass feeds, sharing the overlap of neighbouring strips. */
function kernelRegion(cells: Region, x: number, y: number, bounds: Box): Region {
  let region: Box[] = [];
  for (const [left, top, right, bottom] of cells) {
    const box = intersect([left - x, top - y, right + x, bottom + y], bounds);
    // Bound the cost of subtracting strips on very fragmented pages. Computing a
    // scratch texel twice is harmless, since all the inputs are identical.
    if (!region.length || region.length >= MAX_VALID_BOXES) region.push(box);
    else for (const piece of uncovered(region, box)) region = joinExact(region, piece);
  }
  return region;
}

function drawRegion(gl: GL, region: Region): void {
  for (const [left, top, right, bottom] of region) {
    drawState(gl).scissor(left, top, right - left, bottom - top);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
