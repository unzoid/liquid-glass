import type { Radii, Rect, Shape } from "../protocol";
import { clamp, fitRadii, scaleRadii } from "../core/geometry";
import { createSpring, springSet, springTo, stepSpring, type Spring } from "../core/spring";
import { press as config } from "./constants";
import { shape } from "./shape";

const LIGHT_ON = { response: 0.1, dampingRatio: 1 } as const;
const LIGHT_OFF = { response: 0.5, dampingRatio: 1 } as const;

function pullAmount(p: number, start: number, length: number, limit: number, threshold: number) {
  const travel = p - start;
  const inside = clamp(p, 0, length) - clamp(start, 0, length);
  return (
    Math.sign(travel) *
    Math.min(limit / Math.max(1, length), (Math.abs(travel) - 0.75 * Math.abs(inside)) / threshold)
  );
}

function settleAxis(axis: Spring, unit: number) {
  if (Math.abs(axis.value - axis.target) * unit < 0.01 && Math.abs(axis.velocity) * unit < 0.2)
    springSet(axis, axis.target);
}

export interface PressOptions {
  /** Scale at full press. Default: from the button's dimensions. */
  readonly scale?: number;
  /** Limit the pull on actions sharing a larger surface. */
  readonly pullLimit?: number;
  readonly reducedMotion?: () => boolean;
}

export interface PressFrame {
  readonly body: Rect;
  readonly scale: number;
  /** Corner scale including the pull. Defaults to the uniform press scale. */
  readonly radiusScale?: number;
  readonly light: number;
  readonly moving: boolean;
}

export interface PressMachine {
  /** The button's own size, in its px. */
  size(width: number, height: number): void;
  press(point?: { x: number; y: number }): void;
  /** Where the finger is now, in the button's px. */
  move(point: { x: number; y: number }): void;
  release(): void;
  advance(dt: number): PressFrame;
  readonly pressed: boolean;
}

// FlexInteraction's automatic variant interpolates lift by the short side,
// spring response by the long side. Compact buttons use the ultra-small preset.
function flexSize(width: number, height: number) {
  const long = Math.max(width, height);
  const compact = long < 120;
  const t = compact ? 0 : clamp((Math.min(width, height) - 44) / 116, 0, 1);
  const spring = compact ? 0 : clamp((long - 44) / 116, 0, 1);
  return {
    scale: long > 0 ? 1 + (16 - 12 * t) / long : 1,
    threshold: compact ? 2000 : 6000 + 18000 * t,
    tracking: { response: 0.262 + 0.052 * spring, dampingRatio: 0.625 },
    release: { response: 0.4 - 0.04 * spring, dampingRatio: 0.375 + 0.225 * spring },
  };
}

export function pressScale(width: number, height = 0): number {
  return flexSize(width, height).scale;
}

export function createPressMachine(options: PressOptions = {}): PressMachine {
  let width = 0,
    height = 0;
  let spec = flexSize(width, height);
  let held = false,
    sampled = false;
  let originX = 0,
    originY = 0;
  const growth = createSpring(1);
  const x = createSpring(),
    y = createSpring(),
    strain = createSpring(),
    light = createSpring();
  const limit = options.pullLimit ?? config.pullLimit;
  const reduced = () => options.reducedMotion?.() ?? false;
  function target(active: boolean, px = originX, py = originY) {
    const spring = active ? spec.tracking : spec.release;
    const dx = pullAmount(px, originX, width, limit, spec.threshold);
    const dy = pullAmount(py, originY, height, limit, spec.threshold);
    springTo(growth, active ? (options.scale ?? spec.scale) : 1, spring);
    springTo(x, dx * width, spring);
    springTo(y, dy * height, spring);
    springTo(strain, Math.abs(dx) - Math.abs(dy), spring);
    springTo(light, Number(active), active ? LIGHT_ON : LIGHT_OFF);
  }
  return {
    get pressed() {
      return held;
    },
    size(w, h) {
      if (width === w && height === h) return;
      width = w;
      height = h;
      spec = flexSize(w, h);
      if (held) target(true);
    },
    press(point) {
      originX = point ? point.x : width / 2;
      originY = point ? point.y : height / 2;
      sampled = false;
      held = true;
      target(true);
    },
    move(point) {
      if (held && !reduced()) target(true, point.x, point.y);
    },
    release() {
      if (!held) return;
      held = false;
      if (sampled || reduced()) target(false);
    },
    advance(dt) {
      if (reduced()) {
        springSet(growth, 1);
        springSet(x, 0);
        springSet(y, 0);
        springSet(strain, 0);
        springSet(light, Number(held));
      } else {
        stepSpring(growth, dt);
        stepSpring(x, dt);
        stepSpring(y, dt);
        stepSpring(strain, dt);
        stepSpring(light, dt);
        if (!sampled && dt > 0) {
          sampled = true;
          if (!held && light.target) target(false);
        }
      }
      // Measure the tail in screen pixels so the focus ring and the worker
      // return to rest together, even on a large surface.
      if (!held && sampled) {
        const extent = Math.max(width, height);
        settleAxis(x, 1);
        settleAxis(y, 1);
        settleAxis(growth, extent);
        settleAxis(strain, extent);
      }
      const scale = growth.value;
      const sx = Math.max(0.01, scale + strain.value);
      const sy = Math.max(0.01, scale - strain.value);
      const bw = width * sx;
      const bh = height * sy;
      const body: Rect = {
        x: width / 2 + x.value * sx - bw / 2,
        y: height / 2 + y.value * sy - bh / 2,
        width: bw,
        height: bh,
      };
      const short = Math.min(width, height);
      return {
        body,
        scale,
        radiusScale: short > 0 ? Math.min(bw, bh) / short : 1,
        light: light.value,
        moving: growth.active || x.active || y.active || strain.active || light.active,
      };
    },
  };
}

/** Scale the resting corners with the stretched body, keeping adjacent corners within each edge. */
export const pressShapes = (frame: PressFrame, radii: Radii): Shape[] => [
  shape(
    "body",
    frame.body,
    fitRadii(scaleRadii(radii, frame.radiusScale ?? frame.scale), frame.body),
    {
      light: frame.light,
      stretchLabels: true,
    },
  ),
];
