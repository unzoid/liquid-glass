import { fastFor } from "../rate";

/** Damping ratio (1 never overshoots) and response in seconds, as SwiftUI describes springs. */
export interface SpringSpec {
  readonly damping: number;
  readonly response: number;
}

/** Offset from the target `t` seconds after starting at offset 1 with `velocity` per second. */
function offsetAt({ damping, response }: SpringSpec, t: number, x0 = 1, v0 = 0): [number, number] {
  const omega = (2 * Math.PI) / response;
  if (damping >= 1) {
    const b = v0 + omega * x0;
    const e = Math.exp(-omega * t);
    return [(x0 + b * t) * e, (b - omega * (x0 + b * t)) * e];
  }
  const wd = omega * Math.sqrt(1 - damping * damping);
  const e = Math.exp(-damping * omega * t);
  const b = (v0 + damping * omega * x0) / wd;
  const cos = Math.cos(wd * t);
  const sin = Math.sin(wd * t);
  return [
    e * (x0 * cos + b * sin),
    e * ((b * wd - damping * omega * x0) * cos - (x0 * wd + damping * omega * b) * sin),
  ];
}

/** The same spring for CSS: a `linear()` easing and how long it runs. */
export function springCss(spec: SpringSpec): { easing: string; duration: string } {
  const seconds = Math.min(1.4, (Math.log(1000) / (spec.damping * 2 * Math.PI)) * spec.response);
  const steps = Math.ceil(seconds * 40);
  const points = Array.from({ length: steps + 1 }, (_, i) =>
    i === steps ? "1" : (1 - offsetAt(spec, (i / steps) * seconds)[0]).toFixed(4),
  );
  return { easing: `linear(${points.join(",")})`, duration: `${Math.round(seconds * 1000)}ms` };
}

/** What an element looks like at one moment. Only what the compositor can move by itself. */
export interface Look {
  readonly transform?: string;
  readonly opacity?: number;
  readonly visibility?: "visible" | "hidden";
}
export type Looks = readonly (readonly [element: HTMLElement | null, look: Look])[];
type Numbers<K extends string> = Record<K, number>;

export interface Stage<K extends string> {
  /** The numbers as they are on screen right now. */
  now(): Numbers<K>;
  /** Follow a finger: put these here now, and forget any motion they had. */
  set(values: Partial<Numbers<K>>): void;
  /**
   * Spring to these, carrying their current speed or the one given, per second. Resolves once
   * they arrive, and never if something else moves them first.
   */
  to(targets: Partial<Numbers<K>>, spec: SpringSpec, speed?: Partial<Numbers<K>>): Promise<void>;
  /** Draw again: what the numbers stand for changed. */
  draw(): void;
  stop(): void;
}

interface Spring {
  readonly spec: SpringSpec;
  readonly target: number;
  readonly from: number;
  readonly speed: number;
}

/** Fine enough that the straight lines between two samples never show. */
const STEP = 1 / 120;
const LONGEST = 2.5;

/**
 * A few numbers that pose elements together, moved by a finger or by springs. A spring's whole
 * course is known when it starts, so it is handed over as one animation: Safari runs script at
 * 60 Hz on an iPhone, but plays animations at the display's 120.
 */
export function createStage<K extends string>(
  initial: Numbers<K>,
  pose: (values: Numbers<K>) => Looks,
): Stage<K> {
  const keys = Object.keys(initial) as K[];
  const rest: Numbers<K> = { ...initial };
  const springs = new Map<K, Spring>();
  let playing: Animation[] = [];
  let waiting: { keys: readonly K[]; resolve: () => void }[] = [];
  let queued = false;

  /** Seconds into the motion on screen. */
  const elapsed = () => (queued ? 0 : Number(playing[0]?.currentTime ?? 0) / 1000);
  const at = (seconds: number): Numbers<K> => {
    const values = { ...rest };
    for (const [key, { spec, target, from, speed }] of springs)
      values[key] = target + offsetAt(spec, seconds, from, speed)[0];
    return values;
  };
  const show = (values: Numbers<K>) => {
    for (const [element, look] of pose(values)) {
      if (!element) continue;
      const { style } = element;
      if (look.transform !== undefined && style.transform !== look.transform)
        style.transform = look.transform;
      if (look.opacity !== undefined) {
        const nextOpacity = String(look.opacity);
        if (style.opacity !== nextOpacity) style.opacity = nextOpacity;
      }
      if (look.visibility !== undefined && style.visibility !== look.visibility)
        style.visibility = look.visibility;
    }
  };
  const cancel = () => {
    const old = playing;
    playing = [];
    for (const animation of old) {
      animation.onfinish = null;
      animation.cancel();
    }
  };
  /** Take every spring as it is now for its new start, so any of them can be changed. */
  const rebase = () => {
    if (!springs.size) return;
    const seconds = elapsed();
    if (seconds > 0)
      for (const [key, spring] of springs) {
        const [from, speed] = offsetAt(spring.spec, seconds, spring.from, spring.speed);
        springs.set(key, { ...spring, from, speed });
      }
  };
  const finish = () => {
    for (const [key, spring] of springs) rest[key] = spring.target;
    springs.clear();
    playing = [];
    const done = waiting;
    waiting = [];
    show(rest);
    for (const { resolve } of done) resolve();
  };

  const play = () => {
    queued = false;
    if (!springs.size) {
      cancel();
      show(rest);
      return;
    }
    const active = Array.from(springs, ([key, { spec, target, from, speed }]) => {
      const omega = (2 * Math.PI) / spec.response;
      const damped = spec.damping < 1;
      const wd = damped ? omega * Math.sqrt(1 - spec.damping * spec.damping) : 0;
      const b = damped ? (speed + spec.damping * omega * from) / wd : speed + omega * from;
      const small = Math.max(0.0005, Math.abs(from) * 0.001);
      return {
        key,
        damping: spec.damping,
        damped,
        omega,
        wd,
        b,
        target,
        from,
        small,
        paceSmall: small * 20,
      };
    });
    const tracks = new Map<
      HTMLElement,
      { frames: Keyframe[]; first: Keyframe | null; moved: boolean; seen: boolean }
    >();
    const values: Numbers<K> = { ...rest };
    let seconds = 0;
    for (let last = false; !last; seconds += STEP) {
      let allSettled = seconds > LONGEST;
      if (!allSettled) {
        allSettled = true;
        for (let i = 0; i < active.length; i++) {
          const s = active[i]!;
          let offset: number;
          let pace: number;
          if (s.damped) {
            const e = Math.exp(-s.damping * s.omega * seconds);
            const cos = Math.cos(s.wd * seconds);
            const sin = Math.sin(s.wd * seconds);
            offset = e * (s.from * cos + s.b * sin);
            pace =
              e *
              ((s.b * s.wd - s.damping * s.omega * s.from) * cos -
                (s.from * s.wd + s.damping * s.omega * s.b) * sin);
          } else {
            const e = Math.exp(-s.omega * seconds);
            const x = s.from + s.b * seconds;
            offset = x * e;
            pace = (s.b - s.omega * x) * e;
          }
          values[s.key] = s.target + offset;
          if (Math.abs(offset) >= s.small || Math.abs(pace) >= s.paceSmall) allSettled = false;
        }
      }
      last = allSettled;
      if (last) for (let i = 0; i < active.length; i++) values[active[i]!.key] = active[i]!.target;
      for (const [element, { visibility, ...look }] of pose(values)) {
        if (!element) continue;
        let track = tracks.get(element);
        if (!track) {
          track = { frames: [], first: look, moved: false, seen: false };
          tracks.set(element, track);
        } else if (
          !track.moved &&
          (look.transform !== track.first!.transform || look.opacity !== track.first!.opacity)
        ) {
          track.moved = true;
        }
        track.frames.push(look);
        track.seen ||= visibility !== "hidden";
      }
    }
    const old = playing;
    playing = [];
    for (const [element, { frames, first, moved, seen }] of tracks) {
      const { style } = element;
      // Hidden only if it stays out of sight all the way.
      if (seen && style.visibility !== "visible") style.visibility = "visible";
      if (!moved && first) {
        // Nothing to play, but an older animation may still hold it elsewhere.
        if (first.transform !== undefined && style.transform !== String(first.transform))
          style.transform = String(first.transform);
        if (first.opacity !== undefined) {
          const nextOpacity = String(first.opacity);
          if (style.opacity !== nextOpacity) style.opacity = nextOpacity;
        }
        continue;
      }
      // At rest it is where the motion ends; the animation covers that until then.
      const end = frames.at(-1)!;
      playing.push(element.animate(frames, { duration: (seconds - STEP) * 1000 }));
      if (end.transform !== undefined && style.transform !== String(end.transform))
        style.transform = String(end.transform);
      if (end.opacity !== undefined) {
        const nextOpacity = String(end.opacity);
        if (style.opacity !== nextOpacity) style.opacity = nextOpacity;
      }
    }
    for (const animation of old) {
      animation.onfinish = null;
      animation.cancel();
    }
    fastFor(seconds * 1000);
    if (playing[0]) playing[0].onfinish = finish;
    else finish();
  };
  const queue = () => {
    if (queued) return;
    queued = true;
    // Several numbers set off together make one animation.
    queueMicrotask(() => queued && play());
  };
  const forget = (moved: readonly K[]) => {
    waiting = waiting.filter((one) => !one.keys.some((key) => moved.includes(key)));
  };

  return {
    now: () => at(elapsed()),
    set(values) {
      const moved = keys.filter((key) => values[key] !== undefined);
      rebase();
      forget(moved);
      for (const key of moved) {
        springs.delete(key);
        rest[key] = values[key]!;
      }
      if (springs.size) {
        queue();
        return;
      }
      queued = false;
      cancel();
      show(rest);
    },
    to(targets, spec, speed = {}) {
      const moved = keys.filter((key) => targets[key] !== undefined);
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
        this.set(targets);
        return Promise.resolve();
      }
      const before = at(elapsed());
      rebase();
      forget(moved);
      for (const key of moved) {
        const target = targets[key]!;
        springs.set(key, {
          spec,
          target,
          from: before[key] - target,
          speed: speed[key] ?? springs.get(key)?.speed ?? 0,
        });
      }
      queue();
      return new Promise((resolve) => waiting.push({ keys: moved, resolve }));
    },
    draw() {
      if (springs.size) {
        rebase();
        queue();
      } else show(rest);
    },
    stop() {
      queued = false;
      waiting = [];
      Object.assign(rest, at(elapsed()));
      springs.clear();
      cancel();
      show(rest);
    },
  };
}

/** The speed of a finger over its last few samples, px per second. */
export function createTracker() {
  let samples: { t: number; x: number; y: number }[] = [];
  return {
    start(t: number, x: number, y: number) {
      samples = [{ t, x, y }];
    },
    add(t: number, x: number, y: number) {
      samples.push({ t, x, y });
      while (samples.length > 2 && t - samples[0]!.t > 90) samples.shift();
    },
    velocity(now: number): { x: number; y: number } {
      const a = samples[0];
      const b = samples.at(-1);
      if (!a || !b || b.t - a.t < 4 || now - b.t > 80) return { x: 0, y: 0 };
      const dt = (b.t - a.t) / 1000;
      return { x: (b.x - a.x) / dt, y: (b.y - a.y) / dt };
    },
  };
}

/** Where a flick would come to rest, as UIScrollView decelerates. */
export const project = (velocity: number, rate = 0.998) => ((velocity / 1000) * rate) / (1 - rate);

/** Resistance past an edge, as in iOS scroll views. */
export const rubber = (past: number, size: number) =>
  Math.sign(past) * (1 - 1 / ((Math.abs(past) * 0.55) / size + 1)) * size;
