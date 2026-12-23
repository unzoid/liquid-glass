import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Ref, RefCallback } from "react";
import type { Appearance, Radii, Rect, Shape } from "../protocol";
import type { GlassScene, GlassSurfaceHandle, GlassTone, SurfaceOptions } from "../scene/scene";
import type { DragPadHandlers } from "../scene/ios/drag-pad";
import type { PressFrame } from "../motion/press";
import type { Ahead } from "../scene/ios/forecast";
import { writeInline, type GlidePlan, type GlideStyle } from "../scene/ios/glide";
import { panelAnimationId } from "../scene/ios/panel";
import type { TelemetryReport } from "../scene/telemetry";
// Types only: the engine is loaded on demand by `<GlassScene>`, never with the React entry.
import type * as EngineModule from "./engine";

export type Engine = typeof EngineModule;

export interface SceneContextValue {
  /** Null until the engine has loaded. */
  readonly scene: GlassScene | null;
  /** The loaded engine, set together with `scene`. */
  readonly engine: Engine | null;
  /**
   * CSS appearance while the engine is loading or if its import failed.
   */
  readonly fallback: Appearance | null;
  /** The scene's root element, where popups render over the page. */
  readonly root: HTMLElement | null;
}

export const SceneContext = createContext<SceneContextValue | null>(null);
/** Fixed menu portals that must move with their containing popover. */
export const PopoverPortals = createContext<Set<HTMLElement> | null>(null);
export const SurfaceContext = createContext<GlassSurfaceHandle | null>(null);

/**
 * Glass inside a `GlassGroup` is drawn by the group: every member's shapes go into the group's
 * one surface, so neighbouring pieces melt into each other as they near (smooth-min).
 */
export interface GroupJoin {
  join(element: HTMLElement, options: SurfaceOptions): GlassSurfaceHandle;
}

export const GroupContext = createContext<GroupJoin | null>(null);

/**
 * A menu takes over the exact stretched shape shown on the trigger's last frame.
 */
export const pressBodies = new WeakMap<Element, Rect>();

/** The rest of that press on iOS, for content that moves with it (see `GlassScene.glide`). */
export const pressAhead = new WeakMap<Element, Ahead<PressFrame>>();

/** Layout effect on the client, regular effect on the server to avoid SSR warnings. */
export const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

/** Safely capture a pointer without throwing in synthetic events or detached-node races. */
export function capturePointer(element: Element, pointerId: number): void {
  try {
    element.setPointerCapture?.(pointerId);
  } catch {
    // Pointer may have already ended or been synthetic.
  }
}

/** A touch's click follows its release in a later task: how long it may take, ms. */
const CLICK_WAIT_MS = 500;

/**
 * Tells the click that ends a pointer press, which the release already acted on, from a
 * keyboard or assistive one. `mark` it on release; `consume` is then true for one click.
 */
export function useClickGuard(): { mark(): void; consume(): boolean } {
  const releasedAt = useRef(-Infinity);
  return useMemo(
    () => ({
      mark() {
        releasedAt.current = performance.now();
      },
      consume() {
        const follows = performance.now() - releasedAt.current < CLICK_WAIT_MS;
        releasedAt.current = -Infinity;
        return follows;
      },
    }),
    [],
  );
}

let motionQuery: MediaQueryList | null | undefined;

/** Whether the person asked for reduced motion; read when motion starts, so it follows changes. */
export const prefersReducedMotion = (): boolean => {
  if (typeof matchMedia !== "function") return false;
  if (motionQuery === undefined)
    motionQuery = matchMedia("(prefers-reduced-motion: reduce)") ?? null;
  return motionQuery?.matches ?? false;
};

/** Whether this component is inside a `<GlassScene>`, even while the engine is still loading. */
export const useHasGlassScene = (): boolean => useContext(SceneContext) !== null;

/** The nearest `<GlassScene>`'s scene, or null before it has mounted (and outside one). */
export const useGlassScene = (): GlassScene | null => useContext(SceneContext)?.scene ?? null;

/** The loaded engine (motion machines and helpers), or null before it has loaded. */
export const useGlassEngine = (): Engine | null => useContext(SceneContext)?.engine ?? null;

/** The surface this component is inside, or null. */
export const useGlassSurfaceContext = (): GlassSurfaceHandle | null => useContext(SurfaceContext);

/**
 * The scene's latest telemetry report, refreshed at the scene's report interval. Null until the
 * first report; reports only come while the scene's `telemetry` is on.
 */
export function useGlassTelemetry(): TelemetryReport | null {
  const scene = useGlassScene();
  const [report, setReport] = useState<TelemetryReport | null>(null);
  useEffect(() => scene?.telemetry.subscribe(setReport), [scene]);
  return report;
}

/** Make `element` a glass surface of the nearest scene while both exist. */
export function useGlassSurface(options: SurfaceOptions): {
  ref: RefCallback<HTMLElement>;
  element: HTMLElement | null;
  surface: GlassSurfaceHandle | null;
} {
  const context = useContext(SceneContext);
  const scene = context?.scene ?? null;
  const fallback = context?.fallback ?? null;
  // Inside a `GlassGroup`, the group draws this glass: it joins the group instead of the scene.
  const group = useContext(GroupContext);
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [surface, setSurface] = useState<GlassSurfaceHandle | null>(null);
  const latest = useRef(options);
  useIsomorphicLayoutEffect(() => {
    latest.current = options;
  });
  // The scene surface just made, with the options it was made with: the update that follows
  // its first render is skipped when nothing changed in between.
  const created = useRef<{ handle: GlassSurfaceHandle; options: SurfaceOptions } | null>(null);

  useIsomorphicLayoutEffect(() => {
    if (!element) return;
    if (!group && !scene) return;
    const handle = group
      ? group.join(element, latest.current)
      : (scene as GlassScene).addSurface(element, latest.current);
    // A group's member is still updated: that is how the group learns its options.
    created.current = group ? null : { handle, options: latest.current };
    setSurface(handle);
    return () => {
      handle.remove();
      setSurface(null);
    };
  }, [scene, element, group]);

  const {
    radius,
    smoothing,
    material,
    tint,
    labelsInGlass,
    bleed,
    body,
    overhang,
    overhangY,
    lensHeight,
    floating,
    shadowLift,
    appearance,
    adaptive,
    specular,
    steady,
  } = options;

  // Without an engine there is no scene to mark the fallback, so mark it here.
  useIsomorphicLayoutEffect(() => {
    if (!fallback || !element || body === false) return;
    element.setAttribute("data-lg-fallback", "");
    element.setAttribute("data-lg-appearance", appearance ?? fallback);
    return () => {
      element.removeAttribute("data-lg-fallback");
      element.removeAttribute("data-lg-appearance");
    };
  }, [fallback, element, appearance, body]);

  const radiusKey = radiusKeyOf(radius);
  useIsomorphicLayoutEffect(() => {
    if (!surface) return;
    const fresh = created.current;
    created.current = null;
    if (fresh?.handle === surface && sameSurfaceOptions(fresh.options, latest.current)) return;
    surface.update(latest.current);
    // `radiusKey` stands in for `radius`, which may be a fresh array every render.
  }, [
    surface,
    radiusKey,
    smoothing,
    material,
    tint,
    labelsInGlass,
    bleed,
    body,
    overhang,
    overhangY,
    lensHeight,
    floating,
    shadowLift,
    appearance,
    adaptive,
    specular,
    steady,
  ]);

  const ref = useCallback((node: HTMLElement | null) => setElement(node), []);
  return { ref, element, surface };
}

const radiusKeyOf = (radius: SurfaceOptions["radius"]) =>
  Array.isArray(radius) ? radius.join(",") : radius;

/** The options `GlassSurfaceHandle.update` reads, besides `radius`. */
const optionKeys = [
  "smoothing",
  "material",
  "tint",
  "labelsInGlass",
  "bleed",
  "body",
  "overhang",
  "overhangY",
  "lensHeight",
  "floating",
  "shadowLift",
  "appearance",
  "adaptive",
  "specular",
  "steady",
] as const;

/** Whether updating a surface made with `a` to `b` would change nothing. */
export function sameSurfaceOptions(a: SurfaceOptions, b: SurfaceOptions): boolean {
  if (radiusKeyOf(a.radius) !== radiusKeyOf(b.radius)) return false;
  for (const key of optionKeys) if (!Object.is(a[key], b[key])) return false;
  return true;
}

/**
 * The tone of the surface this component is inside (or of `surface`): "dark" glass wants light
 * labels, "light" glass dark ones. It follows what is behind small glass. Null outside a surface and before the engine has loaded.
 */
export function useGlassTone(surface?: GlassSurfaceHandle | null): GlassTone | null {
  const context = useContext(SurfaceContext);
  const target = surface === undefined ? context : surface;
  const [tone, setTone] = useState<GlassTone | null>(target?.tone ?? null);
  useEffect(() => {
    setTone(target?.tone ?? null);
    return target?.onTone(setTone);
  }, [target]);
  return tone;
}

function attachRef<T>(ref: NonNullable<Ref<T>>, node: T): () => void {
  if (typeof ref === "function") {
    const cleanup = ref(node);
    return typeof cleanup === "function" ? cleanup : () => ref(null);
  }
  ref.current = node;
  return () => {
    ref.current = null;
  };
}

/**
 * Several refs as one, keeping React 19 ref cleanups working.
 * Returns a stable callback so a changing sibling ref (such as an inline user ref) never
 * detaches and re-attaches unchanged refs like the surface ref.
 */
export function useMergedRef<T>(...refs: (Ref<T> | undefined)[]): RefCallback<T> {
  const initialRefs = useRef(refs);
  const state = useRef<{
    node: T | null;
    pending: (Ref<T> | undefined)[];
    attached: Map<Ref<T>, () => void>;
  } | null>(null);

  useIsomorphicLayoutEffect(() => {
    let current = state.current;
    if (current === null) {
      current = { node: null, pending: refs, attached: new Map() };
      state.current = current;
      return;
    }
    current.pending = refs;
    const node = current.node;
    if (node === null) return;
    let expected = 0;
    let allAttached = true;
    for (let i = 0; i < refs.length; i += 1) {
      const ref = refs[i];
      if (!ref) continue;
      if (current.attached.has(ref)) expected += 1;
      else allAttached = false;
    }
    if (allAttached && expected === current.attached.size) return;
    for (const [ref, cleanup] of current.attached) {
      if (!refs.includes(ref)) {
        current.attached.delete(ref);
        cleanup();
      }
    }
    for (let i = 0; i < refs.length; i += 1) {
      const ref = refs[i];
      if (ref && !current.attached.has(ref)) {
        current.attached.set(ref, attachRef(ref, node));
      }
    }
  });

  return useCallback<RefCallback<T>>((node: T | null) => {
    let current = state.current;
    if (current === null) {
      current = { node: null, pending: initialRefs.current, attached: new Map() };
      state.current = current;
    }
    if (node === null) {
      current.node = null;
      for (const cleanup of current.attached.values()) cleanup();
      current.attached.clear();
      return;
    }
    if (current.node !== null && current.node !== node) {
      for (const cleanup of current.attached.values()) cleanup();
      current.attached.clear();
    }
    current.node = node;
    const list = current.pending;
    for (let i = 0; i < list.length; i += 1) {
      const ref = list[i];
      if (ref && !current.attached.has(ref)) {
        current.attached.set(ref, attachRef(ref, node));
      }
    }
    return () => {
      current.node = null;
      for (const cleanup of current.attached.values()) cleanup();
      current.attached.clear();
    };
  }, []);
}

export function mergeRefs<T>(...refs: (Ref<T> | undefined)[]): RefCallback<T> {
  return (node: T | null) => {
    const cleanups: (() => void)[] = [];
    for (const ref of refs) {
      if (!ref) continue;
      if (typeof ref === "function") {
        const cleanup = ref(node);
        cleanups.push(typeof cleanup === "function" ? cleanup : () => ref(null));
      } else {
        ref.current = node;
        cleanups.push(() => {
          ref.current = null;
        });
      }
    }
    return () => {
      for (const cleanup of cleanups) cleanup();
    };
  };
}

/** A value that is either controlled by props or kept here, with one change callback. */
export function useControllable<T>(
  value: T | undefined,
  defaultValue: T,
  onChange: ((value: T) => void) | undefined,
): [T, (next: T) => void] {
  const [own, setOwn] = useState(defaultValue);
  const controlled = value !== undefined;
  const current = controlled ? value : own;
  // The latest value, so two changes in one event compare against the first, not a stale render.
  const latest = useRef(current);
  const change = useRef(onChange);
  useIsomorphicLayoutEffect(() => {
    latest.current = current;
    change.current = onChange;
  });
  const set = useCallback(
    (next: T) => {
      if (Object.is(next, latest.current)) return;
      latest.current = next;
      if (!controlled) setOwn(next);
      change.current?.(next);
    },
    [controlled],
  );
  return [current, set];
}

/** One frame of a surface's motion: its shapes and whether it is still moving. */
export type MotionStep = (
  now: number,
  dt: number,
  surface: GlassSurfaceHandle,
) => { shapes: Shape[]; moving: boolean };

/**
 * When a motion step may be skipped. "still": after a frame that isn't moving, until `wake()`,
 * a re-render (a new step), or a change to the surface's size or corners. "layout": the same,
 * and also every frame something may have moved the layout the step reads.
 */
export type MotionSkip = "still" | "layout";

/**
 * A surface's motion as a scene `animate` callback. Shapes are only re-sent when they change.
 * While asleep (see `MotionSkip`) a frame costs a few comparisons: no step, no shapes.
 */
export function createSurfaceMotion(
  surface: GlassSurfaceHandle,
  layer: string,
  current: () => MotionStep,
  sameShapes: (a: readonly Shape[], b: readonly Shape[]) => boolean,
  sleep: ((now: number) => boolean) | null,
): { frame(now: number, dt: number): boolean; wake(): void } {
  let last: readonly Shape[] = [];
  let asleep = false;
  let sleptStep: MotionStep | null = null;
  let sleptSize: GlassSurfaceHandle["size"] | null = null;
  let sleptRadii: Radii | null = null;
  return {
    frame(now, dt) {
      const step = current();
      if (asleep) {
        if (
          step === sleptStep &&
          surface.size === sleptSize &&
          surface.radii === sleptRadii &&
          !sleep?.(now)
        )
          return false;
        asleep = false;
      }
      const result = step(now, dt, surface);
      if (!sameShapes(result.shapes, last)) {
        last = result.shapes;
        surface.setShapes(result.shapes, layer);
      }
      if (sleep && !result.moving) {
        asleep = true;
        sleptStep = step;
        sleptSize = surface.size;
        sleptRadii = surface.radii;
      }
      return result.moving;
    },
    wake() {
      asleep = false;
    },
  };
}

/**
 * Drive a surface's shapes from a motion machine every frame. `step` returns the shapes for this
 * frame and whether it is still moving; shapes are only re-sent when they change. With `skip`,
 * call the returned `wake` (instead of `scene.requestFrame`) whenever input changes the motion.
 */
export function useSurfaceMotion(
  surface: GlassSurfaceHandle | null,
  layer: string,
  step: MotionStep,
  skip?: MotionSkip,
  options?: {
    readonly movesLayout?: boolean;
    readonly anchor?: Element | null;
    readonly trackLayout?: () => boolean;
    readonly wakeIf?: () => boolean;
  },
): () => void {
  const context = useContext(SceneContext);
  const scene = context?.scene ?? null;
  const engine = context?.engine ?? null;
  const movesLayout = options?.movesLayout ?? false;
  const anchor = options?.anchor;
  const trackLayout = options?.trackLayout;
  const wakeIf = options?.wakeIf;
  const latest = useRef(step);
  const trackLayoutRef = useRef(trackLayout);
  const wakeIfRef = useRef(wakeIf);
  useIsomorphicLayoutEffect(() => {
    latest.current = step;
    trackLayoutRef.current = trackLayout;
    wakeIfRef.current = wakeIf;
  });
  const motion = useRef<{ wake(): void } | null>(null);
  useIsomorphicLayoutEffect(() => {
    if (!scene || !engine || !surface) return;
    const doc = surface.element.ownerDocument;
    let lastBody: Rect | undefined;
    const sleep =
      skip === "layout"
        ? (now: number) => {
            if (trackLayoutRef.current && !trackLayoutRef.current()) return false;
            const body = anchor ? pressBodies.get(anchor) : undefined;
            const changed = lastBody !== body;
            lastBody = body;
            return changed || scene.layoutChanged || animationsRunningAt(now, doc);
          }
        : skip === "still"
          ? () => wakeIfRef.current?.() ?? false
          : null;
    const run = createSurfaceMotion(surface, layer, () => latest.current, engine.sameShapes, sleep);
    motion.current = run;
    const stop = scene.animate(run.frame, { movesLayout });
    return () => {
      stop();
      motion.current = null;
      surface.setShapes([], layer);
    };
  }, [scene, engine, surface, layer, skip, movesLayout, anchor]);
  return useCallback(() => {
    motion.current?.wake();
    scene?.requestFrame();
  }, [scene]);
}

let animationsDoc: Document | null = null;
let animationsAt = Number.NaN;
let animationsRunning = false;

const isOtherRunningAnimation = (animation: Animation) =>
  animation.playState === "running" && animation.id !== panelAnimationId;

/**
 * Whether any animation or transition runs in `doc`, looked up once per frame (`now`): one may
 * be moving what glass is placed against, where the scene doesn't look (inside a surface).
 */
export function animationsRunningAt(now: number, doc: Document): boolean {
  if (now !== animationsAt || doc !== animationsDoc) {
    animationsAt = now;
    animationsDoc = doc;
    animationsRunning =
      typeof doc.getAnimations === "function" &&
      doc.getAnimations().some(isOtherRunningAnimation);
  }
  return animationsRunning;
}

const faceInsets = new Map<HTMLElement, string>();
const flushFaces = () => {
  for (const [face, inset] of faceInsets) if (face.style.inset !== inset) face.style.inset = inset;
  faceInsets.clear();
};

/**
 * The knob grows with the lens while it fades, as the library's thumbs always did, so a small
 * knob never shows inside a bigger lens. Written once the frame's callbacks are done, after the
 * scene has measured: the face is never measured, and its new box is laid out with the paint
 * instead of being forced in the middle of the frame.
 */
export function fitFace(
  face: HTMLElement | null,
  size: { width: number; height: number },
  shapes: readonly Shape[],
): void {
  if (!face) return;
  const rect = shapes[0]?.rect;
  const inset = rect
    ? `${rect.y}px ${size.width - rect.x - rect.width}px ${size.height - rect.y - rect.height}px ${rect.x}px`
    : "0px";
  if (faceInsets.size === 0) queueMicrotask(flushFaces);
  faceInsets.set(face, inset);
}

export interface ContainerBasis {
  readonly left: number;
  readonly top: number;
  readonly sx: number;
  readonly sy: number;
}

/** Read a container's border box and inverse scale once for batch child measurements. */
export function containerBasis(container: HTMLElement): ContainerBasis {
  const b = container.getBoundingClientRect();
  return {
    left: b.left,
    top: b.top,
    sx: container.offsetWidth / (b.width || 1),
    sy: container.offsetHeight / (b.height || 1),
  };
}

/** An element's border box in a container's px, using a pre-measured `ContainerBasis`. */
export function rectInBasis(element: Element, basis: ContainerBasis): Rect {
  const a = element.getBoundingClientRect();
  return {
    x: (a.left - basis.left) * basis.sx,
    y: (a.top - basis.top) * basis.sy,
    width: a.width * basis.sx,
    height: a.height * basis.sy,
  };
}

/** A pointer event's position in a container's px, using a pre-measured `ContainerBasis`. */
export function pointInBasis(
  event: { clientX: number; clientY: number },
  basis: ContainerBasis,
): { x: number; y: number } {
  return {
    x: (event.clientX - basis.left) * basis.sx,
    y: (event.clientY - basis.top) * basis.sy,
  };
}

/** An element's border box in another element's px (before either's transforms). */
export function rectIn(element: Element, container: HTMLElement): Rect {
  return rectInBasis(element, containerBasis(container));
}

/** A pointer event's position in an element's px (before its transforms). */
export function pointIn(
  event: { clientX: number; clientY: number },
  element: HTMLElement,
): { x: number; y: number } {
  return pointInBasis(event, containerBasis(element));
}

/** Call both handlers: the component's own and the one passed in props. */
export function chain<E>(
  own: (event: E) => void,
  theirs: ((event: E) => void) | undefined,
): (event: E) => void {
  if (!theirs) return own;
  return (event) => {
    theirs(event);
    own(event);
  };
}

/**
 * On iOS, lay a 120 Hz controller (an invisible endless scroller) over `element` for touches.
 * Mouse and pen input still reaches the element's own pointer handlers. Returns whether a pad
 * is in place, so touch pointer events can be left to it.
 */
export function useDragPad(
  scene: GlassScene | null,
  element: HTMLElement | null,
  handlers: DragPadHandlers,
  enabled = true,
): boolean {
  const latest = useRef(handlers);
  useIsomorphicLayoutEffect(() => {
    latest.current = handlers;
  });
  const [active, setActive] = useState(false);
  useIsomorphicLayoutEffect(() => {
    if (!scene || !element || !enabled) return;
    const pad = scene.createDragPad(element, {
      down: (point) => latest.current.down(point),
      move: (point) => latest.current.move(point),
      up: (commit) => latest.current.up(commit),
    });
    if (!pad) return;
    element.setAttribute("data-lg-padded", "");
    setActive(true);
    return () => {
      pad.destroy();
      element.removeAttribute("data-lg-padded");
      setActive(false);
    };
  }, [scene, element, enabled]);
  return active;
}

/**
 * `GlassScene.glide` for components that also run without a scene: there, the styles written
 * inline.
 */
export function glideStyle(
  scene: GlassScene | null,
  element: HTMLElement,
  style: GlideStyle | null,
  plan?: GlidePlan,
): void {
  if (scene) scene.glide(element, style, plan);
  else if (style) writeInline(element, style);
}

export function runMotion(
  scene: ReturnType<typeof useGlassScene>,
  tick: (now: number) => boolean,
  movesLayout = false,
) {
  if (scene && !scene.error) {
    let stopped = false;
    const stop = scene.animate(
      (now) => {
        if (stopped) return false;
        const moving = tick(now);
        if (!moving) {
          stopped = true;
          stop();
        }
        return moving;
      },
      { movesLayout },
    );
    return () => {
      stopped = true;
      stop();
    };
  }
  let stopped = false;
  let frame = requestAnimationFrame(step);
  function step(now: number) {
    if (stopped) return;
    if (tick(now) && !stopped) frame = requestAnimationFrame(step);
  }
  return () => {
    stopped = true;
    cancelAnimationFrame(frame);
  };
}
