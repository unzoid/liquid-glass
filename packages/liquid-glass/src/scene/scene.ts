/**
 * The glass scene: owns the render worker's client, the DOM capture, telemetry and the frame
 * loop, and turns the app's glass elements into one `frame` message per tick.
 *
 * A frame: run motion callbacks (they may write styles), then read: measure the surfaces that
 * might have moved, flush pending capture patches, read scroll offsets; then post one message.
 * Layout is never written between the reads and the post; canvas placement changes are applied
 * after posting.
 */

import type {
  Appearance,
  Material,
  MaterialKind,
  PreparedMotion,
  Radii,
  Rect,
  Rgba,
  Shape,
  SurfacePlace,
  SurfaceUpdate,
} from "../protocol";
import type { Capture, CaptureHost } from "../capture";
import { parseColor, resolveColor } from "../core/color";
import {
  adaptMaterial,
  hear,
  settle,
  type AdaptInput,
  type AdaptState,
  initialAdapt,
  isSmall,
  mixMaterials,
  readingLevels,
  stepAdapt,
  tintTone,
} from "../core/adapt";
import { materialReach, resolveMaterial } from "../core/material";
import type { TintAmount } from "../core/material";
import type { RadiusSpec } from "../core/geometry";
import { capsuleRadii, fromDomRect, resolveRadii } from "../core/geometry";
import type { RenderClient } from "../render/client";
import { createActivity } from "./activity";
import { isRevealStyle, panelBoxes, panelChildBox } from "./ios/panel";
import { supportsIOSPacing, isAppleTouchDevice } from "./ios/detect";
import { createDragPad } from "./ios/drag-pad";
import type { DragPad, DragPadHandlers } from "./ios/drag-pad";
import { createGlide, inlineGlide } from "./ios/glide";
import type { GlidePlan, GlideStyle } from "./ios/glide";
import { createDisplayRate } from "./ios/rate";
import { createRoomWatch, restingRoom, room } from "./ios/room";
import type { RoomWatch } from "./ios/room";
import { createPacer } from "./pacer";
import { rankSurfaces, transformOnlyChange } from "./stacking";
import { freshClass, injectStyles, internalScroll } from "./styles";
import {
  clipsContent,
  computedRadii,
  createSurfaceCanvas,
  deliveredBox,
  isSurfaceVisible,
  opacityProduct,
  placeCanvas,
  reachesViewport,
  resetSiblingStyles,
  siblingStyles,
} from "./surface";
import type { Bleed, CanvasHost } from "./surface";
import { TelemetryCounter, createTelemetry } from "./telemetry";
import { RESTING_ANGLE, approachAngle, lightAngle, subscribeLight } from "./light";
import type { Telemetry } from "./telemetry";

export interface GlassSceneOptions {
  /** The element whose content glass refracts. Default: `document.body`. */
  readonly root?: HTMLElement;
  /** Default material for surfaces. Default: "regular". */
  readonly material?: MaterialKind;
  /** Default: follows `prefers-color-scheme`. */
  readonly appearance?: Appearance | "auto";
  /**
   * How tinted regular glass is: "clear" shows more of what is behind, "tinted" frosts it more, or a
   * number from 0 (clear) to 1 (tinted). Default: "default" (0.5). Clear
   * glass (`material: "clear"`, meant for controls over media) doesn't change with it.
   */
  readonly tintAmount?: TintAmount;
  /**
   * CSS color drawn where the page is transparent (an app over a see-through window).
   * Default: the first opaque background from the root up, else white or black by appearance.
   */
  readonly backdrop?: string;
  /** Count frames and timings and report them to `telemetry.subscribe`. Default: false. */
  readonly telemetry?: boolean;
  /**
   * Adapt glass to what is behind it: small regular glass flips between
   * light and dark, shadows deepen over text, clear glass dims bright content, and each surface
   * reports the tone its labels should take (`data-lg-tone`, `onTone`). Default: true.
   */
  readonly adaptive?: boolean;
  /**
   * Every surface's default for `specular`: highlights that follow the pointer, or the device's
   * tilt. Default: false.
   */
  readonly specular?: boolean;
}

export interface SurfaceOptions {
  /** Corners: "capsule", one radius, or each corner. Default: the element's border-radius. */
  readonly radius?: RadiusSpec;
  /**
   * How the corners curve, for the body and every shape on the surface that doesn't set its own:
   * 0 for circular arcs, 1 for continuous corners. Default: 1.
   */
  readonly smoothing?: number;
  /** Default: the scene's material. */
  readonly material?: MaterialKind;
  /** CSS color laid over the glass; alpha is its strength. */
  readonly tint?: string | null;
  /**
   * Draw the surface's own text and icons in the glass (their DOM copies turn transparent), so
   * a lens passing over them magnifies them. Default: false.
   */
  readonly labelsInGlass?: boolean;
  /**
   * How far the canvas reaches outside the element on each side, px. Default: room for the
   * material's shadow, plus `overhang`, plus the ring of a `lensHeight` lens.
   */
  readonly bleed?: number;
  /** How far shapes may reach outside the element (press growth, a lifted lens), px. */
  readonly overhang?: number;
  /** Room above and below instead of the all-around `overhang`, px. */
  readonly overhangY?: number;
  /** The height of the tallest lifted lens the surface shows, so its shadow ring fits. */
  readonly lensHeight?: number;
  /** Glass floating above content (menus, popovers, dialogs): panel look and deeper shadow. */
  readonly floating?: boolean;
  /**
   * Light or dark glass for this surface whatever the scene's appearance (a media viewer that
   * is always dark). Default: the scene's.
   */
  readonly appearance?: Appearance;
  /**
   * Draw the element's own box as glass. Turn off for surfaces that only show extra shapes
   * (a thumb's lens). Default: true.
   */
  readonly body?: boolean;
  /** Adapt to what is behind (see the scene's `adaptive`). Default: the scene's. */
  readonly adaptive?: boolean;
  /** 0..1: the shadow moving from resting glass's towards floating glass's (see material). */
  readonly shadowLift?: number;
  /**
   * Highlights along the rim that follow the pointer, or the device's tilt where the browser
   * reports it. Default: false.
   */
  readonly specular?: boolean;
  /** The shadow will lift (a menu's button): keep room for a floating shadow from the start. */
  readonly liftable?: boolean;
  /**
   * Keep the canvas in place when a folding surface switches to its smaller resting box.
   */
  readonly steady?: boolean;
}

/**
 * The tone of a surface's glass as resolved against what is behind it: "dark" glass wants light
 * labels, "light" glass dark ones. Small regular glass flips with its backdrop; large regular
 * glass keeps its appearance; clear glass carries light labels except over flat light content.
 */
export type GlassTone = Appearance;

export interface GlassSurfaceHandle {
  readonly id: number;
  readonly element: HTMLElement;
  /** The element's size before transforms, as last measured. */
  readonly size: { readonly width: number; readonly height: number };
  /** The body's resolved corners at its current size. */
  readonly radii: Radii;
  /** How the corners curve (see `SurfaceOptions.smoothing`). */
  readonly smoothing: number;
  /**
   * The tone labels on this surface should take, resolved against what is behind it. Also on
   * the element as `data-lg-tone`, which the library's styles use for the default label color.
   */
  readonly tone: GlassTone;
  /** Called whenever `tone` changes. Returns a function that stops listening. */
  onTone(listener: (tone: GlassTone) => void): () => void;
  /**
   * Extra shapes (lens, pill, thumb) in the surface's px, replacing those previously set under
   * the same `layer`. A shape with role "body" replaces the default body.
   */
  setShapes(shapes: readonly Shape[], layer?: string): void;
  update(options: SurfaceOptions): void;
  remove(): void;
}

export interface GlassScene {
  readonly root: HTMLElement;
  readonly telemetry: Telemetry;
  readonly material: MaterialKind;
  readonly appearance: Appearance;
  /** Whether the person asked for reduced motion. */
  readonly reducedMotion: boolean;
  /** Whether input can come from 120 Hz controllers (iOS, iPadOS). */
  readonly controllers: boolean;
  /** Why glass is unavailable, once the renderer has failed (surfaces then fall back to CSS). */
  readonly error: string | null;
  addSurface(element: HTMLElement, options?: SurfaceOptions): GlassSurfaceHandle;
  surfaceOf(element: Element): GlassSurfaceHandle | null;
  /**
   * Run `callback` every frame, before surfaces are measured; it may write styles. Return true
   * while still moving, which keeps frames coming. Returns a function that stops it.
   * Pass `{ movesLayout: false }` for shape-only animations that do not change any surface's DOM
   * box, so the scene skips re-measuring every other surface on screen each frame.
   */
  animate(
    callback: (now: number, dt: number) => boolean,
    options?: { readonly movesLayout?: boolean },
  ): () => void;
  /** Feed a canvas or video element's frames live. Returns a stop function. */
  addSource(element: HTMLCanvasElement | HTMLVideoElement): () => void;
  /** Recapture an element's subtree (or everything) before the next frame. */
  invalidate(element?: Element): void;
  /** Draw a frame soon (something changed that the scene can't see). */
  requestFrame(): void;
  /**
   * Whether surfaces may have moved since the last frame: a scroll, a resize, a change to the
   * page, an animation that moves glass, or motion still running. Read it from `animate`
   * callbacks: glass placed from the layout only needs to read the layout again then.
   */
  readonly layoutChanged: boolean;
  /**
   * The number of the frame being prepared, and of the newest one on screen for a surface's
   * element (-1 while its canvas waits for a new size). Content moved along with shapes follows
   * `shown`, so it keeps to the glass however far that trails the page.
   */
  frameOf(element: HTMLElement): { readonly next: number; readonly shown: number };
  /**
   * Write motion styles from an `animate` callback. Styles are set inline immediately.
   * With `plan`, the rest of the motion if nothing else happens, iOS plays it in the
   * compositor at the display's rate instead of the page's. Layout reads during playback
   * see the displayed pose. Keep geometry that drives shapes separately. Pass null to
   * cancel playback without clearing the inline styles.
   */
  glide(element: HTMLElement, style: GlideStyle | null, plan?: GlidePlan): void;
  /**
   * Resolves once every visible surface's glass is on screen and settled: the engine has loaded,
   * the capture holds everything under glass, adaptive glass has heard what is behind it, nothing
   * is moving, and the frame showing all of that has been presented. Resolves at once when glass
   * is unavailable (surfaces show their fallback) or the scene is gone. An app can keep its window
   * hidden until then, so the glass is there in its first frame; glass that keeps moving (a CSS
   * animation under it) never settles, so wait for it with a limit.
   */
  drawn(): Promise<void>;
  configure(options: Omit<GlassSceneOptions, "root">): void;
  /**
   * Lay an invisible endless scroller over `host` that reports touch drags at the display's
   * rate. Null where controllers aren't used (anything but iOS): use pointer events there.
   */
  createDragPad(host: HTMLElement, handlers: DragPadHandlers): DragPad | null;
  destroy(): void;
}

/** Corner smoothing as given, in 0..1; continuous (1) when not given. */
const smoothingOf = (smoothing: number | undefined): number =>
  smoothing === undefined || !Number.isFinite(smoothing) ? 1 : Math.min(1, Math.max(0, smoothing));

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

interface SurfaceRecord {
  readonly id: number;
  readonly element: HTMLElement;
  /** Where its glass is drawn. */
  canvas: HTMLCanvasElement;
  readonly options: {
    radius: RadiusSpec | null;
    smoothing: number;
    material: MaterialKind | null;
    /** As given: a CSS color, maybe with `var()`s, resolved on the element every frame. */
    tint: string | null;
    labelsInGlass: boolean;
    bleed: number | null;
    overhang: number;
    overhangY: number | undefined;
    lensHeight: number;
    floating: boolean;
    appearance: Appearance | null;
    body: boolean;
    adaptive: boolean | null;
    shadowLift: number;
    specular: boolean | null;
    steady: boolean;
  };
  /** The specular highlights' axis now, easing towards the light. */
  lightAngle: number;
  /** The material with the highlights' axis, kept while neither it nor the axis changes. */
  specular: { readonly base: Material; readonly material: Material } | null;
  /**
   * The material and shapes the worker holds for this surface (posted last). Both are replaced,
   * never changed, so a frame leaves out the ones that are still the same objects.
   */
  sentMaterial: Material | null;
  sentShapes: readonly Shape[] | null;
  /** Immutable frame snapshots reused while unchanged (never mutated in place). */
  steadyUpdate: SurfaceUpdate | null;
  steadyPlace: SurfacePlace | null;
  /** The shadow has lifted towards a floating one at least once; its room is kept. */
  lifted?: boolean;
  /** Adapting to the backdrop: readings, the resolved tone and the flip in progress. */
  adapt: AdaptState;
  /** The tone last written to `data-lg-tone`. */
  tone: Appearance;
  /**
   * The adapting glass whose tone and flip this surface follows (this frame): the glass it sits
   * on, or the largest glass of the group it adapts with.
   */
  adaptParent: SurfaceRecord | null;
  /** Whether its labels are fading to a new tone (`data-lg-fading` is set). */
  fading: boolean;
  readonly toneListeners: Set<(tone: Appearance) => void>;
  readonly layers: Map<string, readonly Shape[]>;
  shapes: readonly Shape[] | null;
  cssRadii: Radii | null;
  /**
   * Its computed position or overflow may have changed (it was added, resized, restyled, or
   * something above it was): where its canvas lives is read again at the next measure.
   */
  styleDirty: boolean;
  /** The nearest surface element above it, as of the last ranking (see `ranksDirty`). */
  surfaceParent: SurfaceRecord | null;
  radii: Radii;
  size: { width: number; height: number };
  border: { left: number; top: number };
  screen: Rect;
  /** NaN while unread: off screen it isn't needed (see `culled`). */
  opacity: number;
  visible: boolean;
  /** Visible but off screen in the last frame: the worker wasn't told about it. */
  culled: boolean;
  measured: boolean;
  material: Material | null;
  materialKey: string;
  /** What `materialKey` was last built from: when none of it changed, neither did the key. */
  readonly materialInputs: MaterialInputs;
  /** Cached tint color and tone, re-evaluated per frame only when the CSS string is dynamic. */
  readonly tintCache: {
    raw: string | null;
    dynamic: boolean;
    rgba: Rgba | null;
    tone: Appearance | null;
    frame: number;
  };
  /** How far the surface draws past its border box: shadow, overhanging shapes. */
  reach: number;
  reachY: number;
  /** The same without the shadow, for a canvas whose shadow is on another. */
  glassReach: number;
  glassReachY: number;
  /** The reach per side, trimmed where it would make the page scroll further. */
  bleed: Bleed;
  /** The bleed the canvas was last placed with: its box may reach the viewport with it. */
  placedBleed: Bleed;
  /** The canvas it keeps after getting smaller, as a bleed (see `SurfaceOptions.steady`). */
  room: Bleed | null;
  /** The canvas under it with only its shadow, on iOS (see `SurfaceFrame.cast`). */
  cast: { readonly canvas: HTMLCanvasElement; bleed: Bleed; room: Bleed | null } | null;
  /**
   * On iOS, the canvas is to be shown or hidden together with the picture of this frame, in which
   * other glass takes over from it or hands back: sooner or later than that, both would be on
   * screen for a moment, or neither, or the canvas with what was on it long ago.
   */
  turn: { readonly shown: boolean; readonly frame: number } | null;
  /** Whether its canvas needs its full room on iOS. */
  readonly watch: RoomWatch;
  host: CanvasHost;
  /** A sibling canvas's place in the containing block it shares with the surface. */
  offset: { left: number; top: number };
  /** The surface's computed style, kept while its canvas is a sibling (it mirrors it). */
  style: CSSStyleDeclaration | null;
  /** Its live computed style (CSSOM keeps it current), fetched once while it is connected. */
  computedStyle: CSSStyleDeclaration | null;
  /** The `visibilityEpoch` its hidden ancestors were last checked at (see `measure`). */
  visibilityChecked: number;
  /** Where the canvas was last placed, or null when it is to be placed and shown afresh. */
  placed: CanvasPlace | null;
  /**
   * A new size or place for the canvas, waiting for the worker to present the frame drawn at it:
   * written earlier, the browser would stretch the last frame into the new box for a frame or
   * two (a menu's first open, a shadow growing).
   */
  pendingGeometry: {
    boxes: {
      /** The canvas's pixels when the frame for this box has arrived. */
      readonly pixels: { readonly width: number; readonly height: number };
      /** That frame. */
      readonly frame: number;
      readonly box: SurfaceBox;
    }[];
    polls: number;
  } | null;
  enterFrom: number;
  enterPolls: number;
  labelsShown: boolean;
  /** First frame with the requested label mode, for synchronizing the native labels. */
  labelsFrom: number;
  /** Animation frames since the worker showed that one (see `LABELS_OVERLAP`). */
  labelsPolls: number;
  rank: number;
  handle: GlassSurfaceHandle;
}

/** Everything a surface's material key is made of, as read (see `materialOf`). */
interface MaterialInputs {
  kind: MaterialKind | null;
  tintAmount: TintAmount | undefined;
  look: Appearance | null;
  width: number;
  height: number;
  tint: Rgba | null;
  floating: boolean;
  exiting: boolean;
  flipping: boolean;
  mix: number;
  levels: { luma: number; contrast: number; bright: number; detail: number } | null;
  tone: Appearance | null;
  adapts: boolean;
  labels: number;
  shadowLift: number;
}

interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** Where a surface's canvas is, and the one for its shadow. */
interface SurfaceBox extends Box {
  readonly cast: Box | null;
}

interface CanvasPlace {
  readonly host: CanvasHost;
  readonly box: SurfaceBox;
  readonly mirrored: ReturnType<typeof siblingStyles> | null;
}

const sameTint = (a: Rgba | null, b: Rgba | null): boolean =>
  a === b ||
  (a !== null && b !== null && a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3]);

const sameMaterial = (a: Material, b: Material): boolean => {
  if (a === b) return true;
  if (
    a.kind !== b.kind ||
    a.appearance !== b.appearance ||
    a.frost !== b.frost ||
    a.bezel !== b.bezel ||
    a.pull !== b.pull ||
    a.falloff !== b.falloff ||
    a.dispersion !== b.dispersion ||
    a.sharp !== b.sharp ||
    a.rimSharp !== b.rimSharp ||
    a.lift !== b.lift ||
    a.gain !== b.gain ||
    a.curve !== b.curve ||
    a.saturation !== b.saturation ||
    a.shine !== b.shine ||
    a.sheen !== b.sheen ||
    a.hairline !== b.hairline ||
    a.hairlineCap !== b.hairlineCap ||
    a.dim !== b.dim ||
    a.lightAngle !== b.lightAngle ||
    !sameTint(a.tint, b.tint)
  )
    return false;
  const sa = a.shadow;
  const sb = b.shadow;
  return (
    sa === sb ||
    (sa !== null &&
      sb !== null &&
      sa.x === sb.x &&
      sa.y === sb.y &&
      sa.blur === sb.blur &&
      sa.spread === sb.spread &&
      sa.color[0] === sb.color[0] &&
      sa.color[1] === sb.color[1] &&
      sa.color[2] === sb.color[2] &&
      sa.color[3] === sb.color[3])
  );
};

const sameMirror = (
  a: ReturnType<typeof siblingStyles> | null,
  b: ReturnType<typeof siblingStyles> | null,
): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.position === b.position &&
    a.zIndex === b.zIndex &&
    a.transform === b.transform &&
    a.transformOrigin === b.transformOrigin &&
    a.opacity === b.opacity &&
    a.visibility === b.visibility);

const movedBox = <B extends Box | null>(box: B, dx: number, dy: number): B =>
  box && { ...box, left: box.left + dx, top: box.top + dy };

const movedBoxes = (box: SurfaceBox, dx: number, dy: number): SurfaceBox => ({
  ...movedBox(box, dx, dy),
  cast: movedBox(box.cast, dx, dy),
});

const writeBox = (canvas: HTMLCanvasElement, box: Box): void => {
  canvas.style.left = `${box.left}px`;
  canvas.style.top = `${box.top}px`;
  canvas.style.width = `${box.width}px`;
  canvas.style.height = `${box.height}px`;
};

const writeBoxes = (record: SurfaceRecord, box: SurfaceBox): void => {
  writeBox(record.canvas, box);
  if (record.cast && box.cast) writeBox(record.cast.canvas, box.cast);
};

const addBleed = (a: Bleed, b: Bleed): Bleed => [
  a[0] + b[0],
  a[1] + b[1],
  a[2] + b[2],
  a[3] + b[3],
];

/** The room a canvas keeps, if it is enough. Offsets are whole px, so it can be a pixel off. */
const enough4 = (
  roomBleed: Bleed | null,
  top: number,
  right: number,
  bottom: number,
  left: number,
): Bleed | null =>
  roomBleed !== null &&
  roomBleed[0] >= top - 1 &&
  roomBleed[1] >= right - 1 &&
  roomBleed[2] >= bottom - 1 &&
  roomBleed[3] >= left - 1
    ? roomBleed
    : null;

/** The canvas keeps its place on the page while its surface changes by `sides`. */
const keepRoom = (record: SurfaceRecord, sides: Bleed): void => {
  record.room = addBleed(record.room ?? record.placedBleed, sides);
  const { cast } = record;
  if (cast) cast.room = addBleed(cast.room ?? cast.bleed, sides);
};

const showCanvases = (record: SurfaceRecord, shown: boolean): void => {
  const display = shown ? "" : "none";
  record.canvas.style.display = display;
  if (record.cast) record.cast.canvas.style.display = display;
};

const removeCanvases = (record: SurfaceRecord): void => {
  record.canvas.remove();
  record.cast?.canvas.remove();
  record.cast = null;
};

/** A shadow that reaches less than this past the glass, px, stays on the glass's own canvas. */
const CAST_WORTH_PX = 16;

/** Zero-size rect handed to capture for hidden surfaces so it skips them without reading DOM. */
const HIDDEN_RECT: Rect = { x: 0, y: 0, width: 0, height: 0 };

/** Given to `isSurfaceVisible` in place of an element: only the surface's own style is checked. */
const OWN_STYLE_ONLY = {};

/** Opacity is read before the capture's flush unless the surface is this far off screen (px). */
const OPACITY_DEFER_PX = 300;

/**
 * Animation frames a bar keeps its own labels on a phone after the worker says the glass shows
 * them: its picture can take some 50 ms more to reach the screen, and without either the labels
 * blink. The two lie exactly over each other.
 */
const LABELS_OVERLAP = 7;

/**
 * Glass this close (CSS px) to other glass of the same material adapts with it as one group: a
 * bar and the buttons beside it take one tone and one dimming from what is behind all of them,
 * as controls in one place on a screen should. Alone, each would follow its own small patch of
 * the content and the row would break up into light and dark pieces.
 */
const ADAPT_GROUP_GAP = 24;

/** Keep drawing this long after the page last scrolled, so a fling's last frames aren't missed. */
const coastMs = 120;

const BLACK_BACKDROP: Rgba = [0, 0, 0, 1];
const WHITE_BACKDROP: Rgba = [1, 1, 1, 1];
const DEEPEST_LEVELS = { luma: 0, contrast: 1, bright: 0, detail: 1 } as const;
const NO_SHADOW: Pick<Material, "shadow"> = { shadow: null };
const LAYOUT_PHASES = [true, false] as const;

const sameRadiusSpec = (a: RadiusSpec | null, b: RadiusSpec | null): boolean =>
  a === b ||
  (Array.isArray(a) &&
    Array.isArray(b) &&
    a[0] === b[0] &&
    a[1] === b[1] &&
    a[2] === b[2] &&
    a[3] === b[3]);

const transparent = (color: Rgba | null) => !color || color[3] === 0;
const DYNAMIC_COLOR = /var\(|currentcolor|light-dark\(|color-mix\(/i;

interface MediaQueryLike {
  readonly matches: boolean;
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
}

/**
 * Popups whose stylesheet keeps their own preview until the first glass frame: a background on
 * the inner clip that follows the open motion's shape. The CSS fallback body would instead paint
 * (and backdrop-blur) the whole final rect on the frames before glass, at the busiest moment.
 */
const hasOwnPreview = (element: Element): boolean =>
  element.hasAttribute("data-lg-menu-popup") ||
  element.hasAttribute("data-lg-popover") ||
  element.hasAttribute("data-lg-dialog-popup");

/** Frames from one new control of an opening panel to the next, on iOS. */
const ENTER_EVERY = 3;

/** Whether a surface shows the CSS fallback body while waiting for its first glass frame. */
export const previewsFallback = (element: Element, body: boolean): boolean =>
  body && !hasOwnPreview(element);

const FALLBACK_MEDIA: MediaQueryLike = { matches: false };

const safeMatchMedia = (query: string): MediaQueryLike =>
  typeof matchMedia === "function" ? (matchMedia(query) ?? FALLBACK_MEDIA) : FALLBACK_MEDIA;

/** The tone a surface's tint calls for; its variables resolve against the surface's element. */
const tintToneOf = (
  tint: string | null,
  element: Element,
  computed?: CSSStyleDeclaration | null,
): Appearance | null =>
  tint ? tintTone(resolveColor(tint, element, computed ?? undefined)) : null;

/** Cached engine modules once loaded, so later scenes start synchronously without a microtask hop. */
let loadedModules: {
  createRenderClient: typeof import("../render/client").createRenderClient;
  createCapture: typeof import("../capture").createCapture;
} | null = null;

export function primeEngineModules(
  createRenderClient: typeof import("../render/client").createRenderClient,
  createCapture: typeof import("../capture").createCapture,
): void {
  loadedModules = { createRenderClient, createCapture };
}

export function createGlassScene(options: GlassSceneOptions = {}): GlassScene {
  const root = options.root ?? document.body;
  const doc = root.ownerDocument;
  injectStyles(doc);

  const gesture = supportsIOSPacing();
  const telemetry = createTelemetry({ enabled: options.telemetry ?? false });
  telemetry.mark("liquid-glass:scene");

  const colorScheme = safeMatchMedia("(prefers-color-scheme: dark)");
  const motionQuery = safeMatchMedia("(prefers-reduced-motion: reduce)");
  const touchQuery = safeMatchMedia("(pointer: coarse)");
  let appearanceOption = options.appearance ?? "auto";
  let material: MaterialKind = options.material ?? "regular";
  let tintAmount: TintAmount | undefined = options.tintAmount;
  let backdropOption = options.backdrop;
  let adaptiveOption = options.adaptive ?? true;
  let specularOption = options.specular ?? false;
  const specularOf = (record: SurfaceRecord): boolean => record.options.specular ?? specularOption;
  const appearance = (): Appearance =>
    appearanceOption === "auto" ? (colorScheme.matches ? "dark" : "light") : appearanceOption;

  const lookOf = (record: SurfaceRecord): Appearance => record.options.appearance ?? appearance();
  const adaptsOf = (record: SurfaceRecord): boolean => record.options.adaptive ?? adaptiveOption;
  /**
   * Whether a surface flips its tone. Tinted glass keeps its color (its label is drawn for that
   * color), a pinned appearance is pinned, and surfaces without a body (a thumb's lens) have
   * nothing to measure.
   */
  const flipsOf = (record: SurfaceRecord): boolean =>
    (record.options.material ?? material) === "regular" &&
    record.options.appearance === null &&
    record.options.tint === null &&
    record.options.body &&
    isSmall(record.size.width, record.size.height, record.options.floating);
  /** Frame counter for dynamic tint caching (re-resolved at most once per frame per surface). */
  let tintFrame = 0;
  const resolvedTintOf = (
    record: SurfaceRecord,
  ): { readonly rgba: Rgba | null; readonly tone: Appearance | null } => {
    const raw = record.options.tint;
    const cache = record.tintCache;
    if (!raw) {
      if (cache.raw !== null) {
        cache.raw = null;
        cache.dynamic = false;
        cache.rgba = null;
        cache.tone = null;
      }
      return cache;
    }
    if (cache.raw === raw && (!cache.dynamic || cache.frame === tintFrame)) return cache;
    const dynamic = DYNAMIC_COLOR.test(raw);
    const rgba = resolveColor(raw, record.element, record.computedStyle ?? undefined);
    cache.raw = raw;
    cache.dynamic = dynamic;
    cache.rgba = rgba;
    cache.tone = tintTone(rgba);
    cache.frame = tintFrame;
    return cache;
  };
  /** Scratch AdaptInput reused across synchronous calls (never stored by core/adapt). */
  const adaptInputScratch: Mutable<AdaptInput> = {
    kind: "regular",
    appearance: "light",
    flips: false,
    tintTone: null,
  };
  /**
   * How a surface adapts: its material kind, the appearance it would have, whether it flips and
   * the tone its tint calls for.
   */
  const adaptInputOf = (record: SurfaceRecord): AdaptInput => {
    adaptInputScratch.kind = record.options.material ?? material;
    adaptInputScratch.appearance = lookOf(record);
    adaptInputScratch.flips = flipsOf(record);
    adaptInputScratch.tintTone = resolvedTintOf(record).tone;
    return adaptInputScratch;
  };

  /** The backdrop the current capture was started with. */
  let capturedBackdrop: Rgba | null = null;
  /**
   * The backdrop travels with every patch, so a new one means the capture starts over. It is
   * checked every frame because it can come from a theme variable or the root's background,
   * which change without the scene being told (a theme switch).
   */
  const restartCaptureIfBackdropChanged = (force = false) => {
    if (error || destroyed || !capture || !createCapture) return;
    const next = backdrop();
    const same =
      capturedBackdrop !== null &&
      next[0] === capturedBackdrop[0] &&
      next[1] === capturedBackdrop[1] &&
      next[2] === capturedBackdrop[2] &&
      next[3] === capturedBackdrop[3];
    if (same && !force) return;
    capturedBackdrop = next;
    capture.destroy();
    capture = createCapture(root, host, { backdrop: next });
  };

  /**
   * The root and its ancestors as `backdrop` last walked them, each with its live computed style
   * and its background color as last read and parsed: the colors are read every frame, but only
   * a changed one is parsed again.
   */
  const backdropChain: {
    node: Element;
    style: CSSStyleDeclaration;
    text: string;
    color: Rgba | null;
  }[] = [];
  let rootComputedStyle: CSSStyleDeclaration | null = null;
  /** `backdropOption` as parsed, while it has nothing in it that changes with the page. */
  let staticBackdrop: { readonly option: string; readonly color: Rgba | null } | null = null;
  const backdrop = (): Rgba => {
    let given: Rgba | null = null;
    if (backdropOption && staticBackdrop?.option === backdropOption) given = staticBackdrop.color;
    else if (backdropOption) {
      rootComputedStyle ??= getComputedStyle(root);
      given = resolveColor(backdropOption, root, rootComputedStyle);
      if (!DYNAMIC_COLOR.test(backdropOption))
        staticBackdrop = { option: backdropOption, color: given };
    }
    if (given) return given;
    let index = 0;
    for (let node: Element | null = root; node; node = node.parentElement, index += 1) {
      let entry = backdropChain[index];
      if (entry?.node !== node) {
        backdropChain.length = index;
        const style =
          node === root ? (rootComputedStyle ??= getComputedStyle(node)) : getComputedStyle(node);
        entry = { node, style, text: "", color: null };
        backdropChain.push(entry);
      }
      const text = entry.style.backgroundColor;
      if (text !== entry.text) {
        entry.text = text;
        entry.color = parseColor(text);
      }
      const color = entry.color;
      if (color && !transparent(color)) return color;
    }
    return appearance() === "dark" ? BLACK_BACKDROP : WHITE_BACKDROP;
  };

  const surfaces = new Map<HTMLElement, SurfaceRecord>();
  /** Each grouped surface's group, its largest glass first (see `ADAPT_GROUP_GAP`). */
  const adaptGroups = new Map<SurfaceRecord, SurfaceRecord[]>();
  /** Scratch for `groupAdaptiveSurfaces`, kept between frames. */
  const adaptCandidates: SurfaceRecord[] = [];
  const adaptGroupList: SurfaceRecord[][] = [];
  const compareScreenX = (a: SurfaceRecord, b: SurfaceRecord) => a.screen.x - b.screen.x;
  const compareGroupMember = (a: SurfaceRecord, b: SurfaceRecord) =>
    b.screen.width * b.screen.height - a.screen.width * a.screen.height || a.id - b.id;

  /**
   * Group adaptive glass that sits close to glass of the same material and appearance. Glass on
   * other glass follows that glass instead, so it is left out.
   */
  const groupAdaptiveSurfaces = (parentOf: (record: SurfaceRecord) => SurfaceRecord | null) => {
    const candidates = adaptCandidates;
    candidates.length = 0;
    for (const record of surfaces.values()) {
      const { body, floating } = record.options;
      if (!record.visible || !body || floating || !adaptsOf(record) || parentOf(record)) continue;
      if (record.screen.width <= 0 || record.screen.height <= 0) continue;
      candidates.push(record);
    }
    adaptGroups.clear();
    if (candidates.length < 2) {
      candidates.length = 0;
      return;
    }
    // Swept left to right: once a surface starts further right than the gap past another's
    // right edge, it and every one after it are too far from that one.
    candidates.sort(compareScreenX);
    const groupOf = adaptGroups;
    const groups = adaptGroupList;
    for (let i = 0; i < candidates.length; i += 1) {
      const a = candidates[i]!;
      const as = a.screen;
      const aMat = a.options.material ?? material;
      const aLook = lookOf(a);
      const aRight = as.x + as.width;
      const aBottom = as.y + as.height;
      for (let j = i + 1; j < candidates.length; j += 1) {
        const b = candidates[j]!;
        const bs = b.screen;
        if (bs.x - aRight > ADAPT_GROUP_GAP) break;
        if (
          (b.options.material ?? material) !== aMat ||
          lookOf(b) !== aLook ||
          Math.max(as.x - (bs.x + bs.width), bs.x - aRight) > ADAPT_GROUP_GAP ||
          Math.max(as.y - (bs.y + bs.height), bs.y - aBottom) > ADAPT_GROUP_GAP
        )
          continue;
        const ga = groupOf.get(a);
        const gb = groupOf.get(b);
        if (ga && gb) {
          if (ga === gb) continue;
          for (let m = 0; m < gb.length; m += 1) {
            const member = gb[m]!;
            ga.push(member);
            groupOf.set(member, ga);
          }
          gb.length = 0;
        } else if (ga) {
          ga.push(b);
          groupOf.set(b, ga);
        } else if (gb) {
          gb.push(a);
          groupOf.set(a, gb);
        } else {
          const group = [a, b];
          groups.push(group);
          groupOf.set(a, group);
          groupOf.set(b, group);
        }
      }
    }
    for (let i = 0; i < groups.length; i += 1) groups[i]!.sort(compareGroupMember);
    groups.length = 0;
    candidates.length = 0;
  };
  /** Registered animation callbacks mapped to whether they can move a surface's DOM layout. */
  const animations = new Map<(now: number, dt: number) => boolean, boolean>();
  const samplers = new Set<() => void>();
  let nextId = 1;
  let sequence = 0;
  let destroyed = false;
  let error: string | null = null;
  /** Number of surfaces with `measured === false`, so steady frames skip the pre-motion scan. */
  let unmeasuredCount = 0;
  /** Surfaces waiting for enter, label handoff, iOS turn visibility, or pending geometry. */
  const pendingPresent = new Set<SurfaceRecord>();
  /** Scratch sets for `onBackdrop`, cleared immediately after each message. */
  const heardSet = new Set<SurfaceRecord>();
  const settledSet = new Set<SurfaceRecord>();
  /** Scratch return value for `pacer.wants`, destructured synchronously by the pacer. */
  const wantsResult = { draw: false, awake: false };

  // What the next frame must do.
  let dirty = true;
  let measureAll = true;
  let ranksDirty = true;
  /** Something adaptive grouping reads changed other than a measurement (options, appearance). */
  let groupsDirty = true;
  /** Surfaces came, went or changed what they can show (see `preparedMotion`). */
  let motionDirty = true;
  /** What the worker was last told the surfaces can show, as a key. */
  let sentMotion = "";
  let moving = false;
  /** True while an animation that can change DOM layout (not purely WebGL shapes) is moving. */
  let layoutMoving = false;
  /** From the read pass to the end of the capture's flush: measured rects are still current. */
  let rectsLive = false;
  /**
   * Bumped by whatever may hide or show a surface through its ancestors (scrolling, resizing,
   * DOM changes other than script moving glass): `measure` asks the browser again only then.
   */
  let visibilityEpoch = 0;
  /** The viewport as of the last frame, for the cheap off-screen test in `measure`. */
  let lastViewportWidth = window.innerWidth;
  let lastViewportHeight = window.innerHeight;
  let lastViewport: { readonly width: number; readonly height: number; readonly dpr: number } = {
    width: lastViewportWidth,
    height: lastViewportHeight,
    dpr: window.devicePixelRatio || 1,
  };
  let touching = false;
  let lastScrollAt = -Infinity;
  let lastScrollPollAt = -Infinity;
  let lastScroll: Float32Array = new Float32Array(0);
  /** `wants` skipped comparing scroll offsets because a full frame was coming anyway. */
  let scrollUnchecked = false;

  /** Waiting on `drawn()`, and the settled frame that releases them once it's presented. */
  const drawnWaiters: (() => void)[] = [];
  let drawnFrame = 0;
  let presentedFrame = 0;
  /** The last frame that brought a control of an opening panel (see `ENTER_EVERY`). */
  let enteredAt = -Infinity;
  const releaseDrawn = () => {
    drawnFrame = 0;
    if (!destroyed && !error) telemetry.mark("liquid-glass:drawn");
    // The worker says a frame is presented before the browser commits it; one more frame is.
    const waiters = drawnWaiters.splice(0);
    if (waiters.length) requestAnimationFrame(() => waiters.forEach((resolve) => resolve()));
  };

  // ------------------------------------------------------------------------------------------
  // Worker, capture, loop
  // ------------------------------------------------------------------------------------------

  // The capture and the render client (with the worker inlined in it) are most of the library's
  // weight, so they load on demand: importing the library costs a few KB, and the engine arrives
  // once a scene exists. Until then the scene keeps its state (surfaces, shapes, motion) and only
  // skips drawing; `startEngine` hands everything over when both modules are in.
  let client: RenderClient | null = null;
  let capture: Capture | null = null;
  let createCapture: typeof import("../capture").createCapture | null = null;
  /** Sources added before the capture exists, and the stop function each one gets from it. */
  const pendingSources = new Set<{
    element: HTMLCanvasElement | HTMLVideoElement;
    stop: (() => void) | null;
  }>();
  let unsubscribePresented: (() => void) | null = null;
  let unsubscribeBackdrop: (() => void) | null = null;
  const recordsById = new Map<number, SurfaceRecord>();

  const host: CaptureHost = {
    surfaceOf(element) {
      const record = element instanceof HTMLElement ? surfaces.get(element) : undefined;
      return record
        ? {
            id: record.id,
            labelsInGlass: record.options.labelsInGlass,
            body: record.options.body,
            // 0 until ranked (a surface added since the last frame): not known.
            rank: record.rank || undefined,
          }
        : null;
    },
    surfaces: () => surfaces.keys(),
    surfaceRect(element) {
      if (!rectsLive) return null;
      const record = element instanceof HTMLElement ? surfaces.get(element) : undefined;
      if (!record) return null;
      if (!record.visible) return HIDDEN_RECT;
      return record.measured ? record.screen : null;
    },
    scriptedAnimations: () => (root.getRootNode() === doc ? activity.scriptedAnimations() : null),
    onScrolled() {
      lastScrollAt = performance.now();
      measureAll = true;
      scene.requestFrame();
    },
    send(patch, transfer) {
      if (client) client.display(patch, transfer);
      // Nobody will draw them: free the bitmaps now.
      else for (const upload of patch.bitmaps) upload.image.close();
    },
    requestFrame() {
      scene.requestFrame();
    },
    busy: () => moving || layoutMoving || activity.active,
    telemetry,
  };

  const startEngine = (
    createRenderClient: typeof import("../render/client").createRenderClient,
    capturing: typeof import("../capture").createCapture,
  ) => {
    // The scene may have been destroyed, or failed, while the modules were loading.
    if (destroyed || error) return;
    telemetry.mark("liquid-glass:engine");
    createCapture = capturing;
    client = createRenderClient({
      pictures: isAppleTouchDevice(),
      telemetry,
      // Deferred: the client may fail while it is being created, before it is assigned.
      onError: (message) => queueMicrotask(() => fail(message)),
      onLost: () => {
        cancelGeometryPoll();
        drawnFrame = 0;
        pendingPresent.clear();
        for (const record of surfaces.values()) {
          record.enterFrom = 0;
          record.enterPolls = 0;
          record.labelsFrom = 0;
          record.labelsShown = false;
          record.pendingGeometry = record.turn = null;
          showCanvases(record, false);
          record.placed = null;
          record.element.removeAttribute("data-lg-entered");
          record.element.removeAttribute("data-lg-labels");
          record.element.toggleAttribute(
            "data-lg-fallback",
            previewsFallback(record.element, record.options.body),
          );
        }
      },
      onReady: () => {
        if (destroyed || error) return;
        dirty = true;
        pacer.drawNow();
      },
    });
    unsubscribePresented = client.onPresented(onPresented);
    unsubscribeBackdrop = client.onBackdrop((readings) => {
      telemetry.mark("liquid-glass:first-reading");
      tintFrame += 1;
      let changed = false;
      heardSet.clear();
      for (let i = 0; i < readings.length; i += 1) {
        const reading = readings[i]!;
        const record = recordsById.get(reading.id);
        if (!record) continue;
        record.adapt = hear(record.adapt, adaptInputOf(record), readingLevels(reading));
        heardSet.add(record);
      }
      // A group acts on what all of it hears, weighted by area. Readings wobble as content moves
      // under the glass; a change nobody could see would still redraw the whole surface and its
      // shadow every frame, so `settle` drops it.
      settledSet.clear();
      for (const record of heardSet) {
        const members = adaptGroups.get(record);
        if (!members || members.length <= 1) {
          const levels = record.adapt.heard;
          if (!levels || settledSet.has(record)) continue;
          settledSet.add(record);
          const next = settle(record.adapt, adaptInputOf(record), levels);
          record.adapt = next.state;
          if (next.changed) changed = true;
          continue;
        }
        let total = 0;
        let luma = 0;
        let contrast = 0;
        let bright = 0;
        let detail = 0;
        for (let i = 0; i < members.length; i += 1) {
          const member = members[i]!;
          const heardLevels = member.adapt.heard;
          if (!heardLevels) continue;
          const weight = member.screen.width * member.screen.height;
          if (!(weight > 0)) continue;
          total += weight;
          luma += heardLevels.luma * weight;
          contrast += heardLevels.contrast * weight;
          bright += heardLevels.bright * weight;
          detail += heardLevels.detail * weight;
        }
        if (total <= 0) continue;
        const inv = 1 / total;
        const levels = {
          luma: luma * inv,
          contrast: contrast * inv,
          bright: bright * inv,
          detail: detail * inv,
        };
        for (let i = 0; i < members.length; i += 1) {
          const member = members[i]!;
          if (settledSet.has(member)) continue;
          settledSet.add(member);
          const next = settle(member.adapt, adaptInputOf(member), levels);
          member.adapt = next.state;
          if (next.changed) changed = true;
        }
      }
      heardSet.clear();
      settledSet.clear();
      if (changed) scene.requestFrame();
    });
    for (const record of surfaces.values()) client.attach(record.id, record.canvas);
    // The first capture walks the whole root, so invalidations made before it need no replay.
    capturedBackdrop = backdrop();
    capture = createCapture(root, host, { backdrop: capturedBackdrop });
    for (const source of pendingSources) source.stop = capture.addSource(source.element);
    dirty = true;
    measureAll = true;
    ranksDirty = true;
    motionDirty = true;
    sentMotion = "";
    // The first frame is drawn at once: the page is laid out already, and waiting for the next
    // display frame would only show the glass a frame later.
    if (client.inFlight() < 2) pacer.drawNow();
  };

  let immediateScheduled = false;
  const scheduleImmediateDraw = () => {
    if (immediateScheduled || destroyed || error) return;
    immediateScheduled = true;
    queueMicrotask(() => {
      immediateScheduled = false;
      if (destroyed || error || !dirty || !client || !capture) return;
      if (client.inFlight() < 2) pacer.drawNow();
    });
  };

  // Content moved by script is painted with the page, unevenly there: the compositor plays it back.
  const glide =
    gesture && doc.defaultView
      ? createGlide(doc.defaultView, (element) => {
          if (destroyed || error || element.closest("[data-lg-ignore]")) return;
          measureAll = true;
          scene.invalidate(element);
        })
      : inlineGlide;
  /** The time of the tick whose motion is being stepped, NaN between ticks. */
  let motionAt = NaN;
  // A scroll-driven animation of a non-composited property: keeps WebKit sending fresh scroll
  // positions to the main thread while the URL bar resizes.
  const fresh = gesture ? doc.createElement("div") : null;
  if (fresh) {
    fresh.className = freshClass;
    fresh.setAttribute("aria-hidden", "true");
    fresh.setAttribute("data-lg-ignore", "");
    doc.body.append(fresh);
  }
  const rate = gesture ? createDisplayRate(doc.body) : null;

  const activity = createActivity(doc, () => {
    measureAll = true;
    scene.requestFrame();
  });

  const pacer = createPacer({
    gesture,
    telemetry,
    sample() {
      for (const read of samplers) read();
    },
    wants(now) {
      // Input and spring motion still drive real DOM controls without a renderer.
      if (error) {
        wantsResult.draw = dirty || moving;
        wantsResult.awake = touching;
        return wantsResult;
      }
      // The scroll offsets are read every tick on iOS (scroll events arrive late in a fling) and
      // while touching, and periodically while idle as a fallback. A frame that is coming
      // anyway and measures everything learns nothing from them here; `draw` notes the scroll itself.
      if ((dirty || moving) && (measureAll || layoutMoving)) {
        scrollUnchecked = true;
        wantsResult.draw = true;
        wantsResult.awake = true;
        return wantsResult;
      }
      const knownActive = activity.peek();
      if ((dirty || moving || knownActive) && (measureAll || layoutMoving || knownActive)) {
        scrollUnchecked = true;
      } else if (gesture || touching || now - lastScrollPollAt >= 80) {
        lastScrollPollAt = now;
        scrollUnchecked = false;
        if (capture?.scrolledFrom(lastScroll)) {
          dirty = true;
          measureAll = true;
          lastScrollAt = now;
        }
      } else {
        scrollUnchecked = true;
      }
      const wantDraw = dirty || moving || knownActive || activity.check(true);
      wantsResult.draw = wantDraw;
      wantsResult.awake = wantDraw || touching || now - lastScrollAt < coastMs;
      return wantsResult;
    },
    inFlight: () => client?.inFlight() ?? 0,
    draw(now, dt) {
      const posted = draw(now, dt);
      if (posted) rate?.hold();
      return posted;
    },
    step(now, dt) {
      stepMotion(now, dt);
      // The frame that shows where motion got to is still owed.
      dirty = true;
    },
    park() {
      rate?.release();
      moving = false;
      layoutMoving = false;
    },
  });

  /**
   * Resized canvases take their new box on the frame their new picture shows: the canvas's size
   * changes the moment the worker's frame at that size reaches the page, and this checks it
   * every animation frame (giving up after a few, so a lost frame can't strand a canvas). Where
   * the page puts the pictures up itself, it does so at once: box and picture change together.
   */
  let geometryPoll = 0;
  const cancelGeometryPoll = () => {
    if (!geometryPoll) return;
    cancelAnimationFrame(geometryPoll);
    geometryPoll = 0;
  };
  /** Give a resized canvas the box of the picture it has. Whether a later one is on its way. */
  const takeBox = (record: SurfaceRecord, patience: number): boolean => {
    const pending = record.pendingGeometry;
    if (!pending) return false;
    // During a continuous resize the worker can stay one or more sizes behind.
    // Apply the box it actually delivered, keeping later sizes in flight.
    const { boxes } = pending;
    const index =
      pending.polls > patience
        ? boxes.length - 1
        : deliveredBox(record.canvas, boxes, presentedFrame, window.devicePixelRatio || 1);
    if (index >= 0) {
      writeBoxes(record, boxes[index]!.box);
      boxes.splice(0, index + 1);
      pending.polls = 0;
    }
    if (boxes.length) return true;
    record.pendingGeometry = null;
    return false;
  };
  const isPresentSettled = (record: SurfaceRecord): boolean =>
    record.pendingGeometry === null &&
    record.turn === null &&
    record.enterFrom <= 0 &&
    (record.labelsShown === record.options.labelsInGlass || record.labelsFrom === 0);

  const pollGeometry = () => {
    geometryPoll = 0;
    if (destroyed || error) return;
    let waiting = false;
    // A phone can take longer than a desktop's lost frame to deliver a resized picture, and the
    // old one would be squeezed into the new box.
    const patience = touchQuery.matches ? 40 : 12;
    for (const record of pendingPresent) {
      if (record.enterFrom > 0 && presentedFrame >= record.enterFrom) {
        record.enterPolls += 1;
        if (!reveal(record) && record.enterPolls < 12) waiting = true;
      } else if (overlapping(record)) {
        record.labelsPolls += 1;
        if (!reveal(record)) waiting = true;
      }
      if (record.pendingGeometry) record.pendingGeometry.polls += 1;
      if (takeBox(record, patience)) waiting = true;
      if (isPresentSettled(record)) pendingPresent.delete(record);
    }
    if (waiting) geometryPoll = requestAnimationFrame(pollGeometry);
    else if (drawnFrame !== 0 && presentedFrame >= drawnFrame) releaseDrawn();
  };

  /**
   * Whether the frame just posted shows everything as it is, with nothing left to settle: the
   * capture holds the page as it is now, adaptive glass has heard what's behind it, and nothing is
   * moving. A redraw asked for meanwhile doesn't count against it; it may change nothing visible.
   */
  const settledNow = (): boolean => {
    if (!client || !capture || moving || activity.active || !capture.settled()) return false;
    // A canvas waiting to take a new size or place still changes on screen.
    for (const record of surfaces.values())
      if (record.pendingGeometry || record.turn || (gesture && panelBoxes.has(record.element)))
        return false;
    // Glass off screen hears nothing until it is back, and shows nothing meanwhile.
    for (const record of surfaces.values())
      if (record.visible && !record.culled && adaptsOf(record) && record.adapt.shown === null)
        return false;
    return true;
  };

  /** Whether glass at rest shows its labels now, and the page's own ones stay a little longer. */
  const overlapping = (record: SurfaceRecord): boolean =>
    record.options.steady &&
    record.options.labelsInGlass &&
    !record.labelsShown &&
    record.labelsFrom > 0 &&
    presentedFrame >= record.labelsFrom &&
    record.labelsPolls < LABELS_OVERLAP &&
    touchQuery.matches;

  // A worker message can beat the placeholder commit by several display frames.
  // Never trade readable labels for an empty canvas in that interval.
  function reveal(record: SurfaceRecord): boolean {
    if (record.enterFrom > 0 && presentedFrame >= record.enterFrom) {
      if (record.canvas.width === 1 && record.canvas.height === 1) return false;
      record.enterFrom = -1;
      record.element.removeAttribute("data-lg-fallback");
      record.element.setAttribute("data-lg-entered", "");
      // The fallback can style descendants (selection ink and the selected pill).
      // Internal data-lg-* changes are deliberately ignored by the capture observer.
      if (record.options.labelsInGlass) capture?.invalidate(record.element);
    }
    if (overlapping(record)) return false;
    if (
      record.labelsShown !== record.options.labelsInGlass &&
      record.labelsFrom > 0 &&
      presentedFrame >= record.labelsFrom
    ) {
      record.labelsShown = record.options.labelsInGlass;
      record.element.toggleAttribute("data-lg-labels", record.labelsShown);
      record.element.removeAttribute("data-lg-ink");
    }
    return true;
  }

  function onPresented(presented: number) {
    telemetry.mark("liquid-glass:first-present");
    presentedFrame = presented;
    if (pendingPresent.size > 0) {
      for (const record of pendingPresent) {
        if (gesture && record.pendingGeometry) takeBox(record, Infinity);
        if (record.turn && presented >= record.turn.frame) {
          showCanvases(record, record.turn.shown);
          record.turn = null;
        }
        if (!reveal(record) && (record.enterPolls < 12 || overlapping(record)) && !geometryPoll)
          geometryPoll = requestAnimationFrame(pollGeometry);
        if (isPresentSettled(record)) pendingPresent.delete(record);
      }
    }
    // Canvases resized by this frame take their new box once it reaches them (see pollGeometry).
    if (drawnFrame !== 0 && presented >= drawnFrame && !geometryPoll) releaseDrawn();
  }

  // ------------------------------------------------------------------------------------------
  // Observers
  // ------------------------------------------------------------------------------------------

  const ours = (node: Node | null) =>
    node instanceof Element &&
    (node.hasAttribute("data-lg-canvas") || node.closest("[data-lg-ignore]") !== null);

  const mutations = new MutationObserver((records) => {
    let relevant = false;
    let restyled = false;
    let lastTarget: Node | null = null;
    let lastOurs = false;
    for (let i = 0; i < records.length; i += 1) {
      const record = records[i]!;
      const target = record.target;
      let isOurs: boolean;
      if (target === lastTarget) {
        isOurs = lastOurs;
      } else {
        lastTarget = target;
        isOurs = lastOurs = ours(target);
      }
      if (isOurs || isRevealStyle(record)) continue;
      // Press elevation changes the order of independent canvases too.
      // Shared group members only reorder their DOM labels.
      if (record.attributeName === "data-lg-press" && target instanceof HTMLElement) {
        const surface = surfaces.get(target);
        if (surface) {
          ranksDirty = true;
          surface.styleDirty = true;
          relevant = true;
        }
        continue;
      }
      if (record.type === "attributes" && (record.attributeName?.startsWith("data-lg-") ?? false))
        continue;
      // These two leaves paint under the fixed thumb. Capture tracks their
      // transforms, but neither can move a surface or change its size.
      if (
        gesture &&
        record.attributeName === "style" &&
        target instanceof HTMLElement &&
        (target.hasAttribute("data-lg-slider-fill") ||
          target.hasAttribute("data-lg-slider-track")) &&
        transformOnlyChange(record.oldValue, target.getAttribute("style"))
      )
        continue;
      relevant = true;
      if (record.type === "childList") {
        visibilityEpoch += 1;
        ranksDirty = true;
        restyled = true;
      } else if (target instanceof HTMLElement) {
        // Glass moved by script: it is measured again, but nothing else about it changed.
        if (
          record.attributeName === "style" &&
          transformOnlyChange(record.oldValue, target.getAttribute("style"))
        )
          continue;
        visibilityEpoch += 1;
        const surface = surfaces.get(target);
        if (surface) {
          surface.cssRadii = null;
          surface.styleDirty = true;
        } else if (
          !restyled &&
          surfaces.size > 0 &&
          target.childElementCount !== 0 &&
          target.querySelector("[data-lg-surface]")
        ) {
          // Only a change on something that contains surfaces can restack or restyle them.
          ranksDirty = true;
          restyled = true;
        }
      } else visibilityEpoch += 1;
    }
    if (!relevant) return;
    activity.hint();
    if (restyled) for (const surface of surfaces.values()) surface.styleDirty = true;
    measureAll = true;
    scene.requestFrame();
  });
  mutations.observe(root, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeOldValue: true,
  });

  const resizeWrites: (() => void)[] = [];
  const resizes =
    typeof ResizeObserver !== "undefined"
      ? new ResizeObserver((entries) => {
          visibilityEpoch += 1;
          // Batch all offsetLeft/offsetTop reads across resized surfaces before writing styles.
          for (let i = 0; i < entries.length; i += 1) {
            const entry = entries[i]!;
            const record =
              entry.target instanceof HTMLElement ? surfaces.get(entry.target) : undefined;
            if (record) {
              record.cssRadii = null;
              record.styleDirty = true;
              // Before the new layout is painted; the next frame may be a few away.
              holdPicture(record, (write) => resizeWrites.push(write));
            }
          }
          if (resizeWrites.length > 0) {
            for (let i = 0; i < resizeWrites.length; i += 1) resizeWrites[i]!();
            resizeWrites.length = 0;
          }
          measureAll = true;
          scene.requestFrame();
        })
      : null;
  resizes?.observe(root);

  // What the scene is in can move or scale it with nothing in the scene itself changing.
  let widthOnScreen = root.getBoundingClientRect().width;
  const ancestors = new MutationObserver(() => {
    const { width } = root.getBoundingClientRect();
    // Labels are drawn for the size they have on screen.
    if (width !== widthOnScreen) capture?.invalidate();
    widthOnScreen = width;
    visibilityEpoch += 1;
    measureAll = true;
    scene.requestFrame();
  });
  for (let el = root.parentElement; el; el = el.parentElement)
    ancestors.observe(el, { attributes: true });

  const abort = new AbortController();
  const passive = { passive: true, capture: true, signal: abort.signal } as const;
  const hasAutoStateEvent = typeof ContentVisibilityAutoStateChangeEvent !== "undefined";
  const onScroll = (event: Event) => {
    if (internalScroll(event)) return;
    // Where `contentvisibilityautostatechange` is supported, scroll alone cannot hide a visible
    // surface silently without firing that event; skipping the epoch bump avoids calling
    // `checkVisibility()` on every surface on every scroll frame.
    if (!hasAutoStateEvent) visibilityEpoch += 1;
    lastScrollAt = performance.now();
    measureAll = true;
    scene.requestFrame();
  };
  const onResize = () => {
    visibilityEpoch += 1;
    lastScrollAt = performance.now();
    measureAll = true;
    scene.requestFrame();
  };
  window.addEventListener("scroll", onScroll, passive);
  // What else can hide or show glass through an ancestor's `content-visibility` with nothing in
  // the DOM changing: nearing the viewport (`auto`), a pseudo-class (`:checked`, `:focus-within`,
  // `:target`, `:open`), or a transition or animation ending on its final value.
  const bumpVisibility = () => {
    visibilityEpoch += 1;
  };
  for (const type of [
    "contentvisibilityautostatechange",
    "change",
    "focusin",
    "focusout",
    "hashchange",
    "toggle",
    "transitionend",
    "transitioncancel",
    "animationend",
    "animationcancel",
  ])
    window.addEventListener(type, bumpVisibility, passive);
  window.addEventListener("resize", onResize, passive);
  window.visualViewport?.addEventListener("resize", onResize, passive);
  window.visualViewport?.addEventListener("scroll", onScroll, passive);
  window.addEventListener(
    "touchstart",
    () => {
      touching = true;
      pacer.wake();
    },
    passive,
  );
  const touchEnd = (event: TouchEvent) => {
    if (event.touches.length > 0) return;
    touching = false;
    pacer.wake();
  };
  window.addEventListener("touchend", touchEnd, passive);
  window.addEventListener("touchcancel", touchEnd, passive);
  const onScheme = () => {
    if (appearanceOption !== "auto") return;
    for (const record of surfaces.values())
      record.element.setAttribute("data-lg-appearance", lookOf(record));
    groupsDirty = true;
    scene.requestFrame();
  };
  colorScheme.addEventListener?.("change", onScheme);

  // ------------------------------------------------------------------------------------------
  // Frames
  // ------------------------------------------------------------------------------------------

  const resolvedRadii = (record: SurfaceRecord, style?: CSSStyleDeclaration): Radii => {
    const { size } = record;
    if (record.options.radius !== null) return resolveRadii(record.options.radius, size);
    record.cssRadii ??= computedRadii(
      style ?? getComputedStyle(record.element),
      size.width,
      size.height,
    );
    return record.cssRadii;
  };

  const measure = (record: SurfaceRecord, opacities: Map<Element, number>) => {
    const { element } = record;
    if (!element.isConnected) {
      record.computedStyle = null;
      record.visible = false;
      record.styleDirty = true;
      return;
    }
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    if (width <= 0 || height <= 0) {
      record.visible = false;
      record.styleDirty = true;
      return;
    }
    const style = (record.computedStyle ??= getComputedStyle(element));
    // Its own style is read every time; whether an ancestor hides it (`content-visibility`) is
    // asked of the browser only when something that could change that has happened.
    const askBrowser =
      !record.visible || record.styleDirty || record.visibilityChecked !== visibilityEpoch;
    if (askBrowser) record.visibilityChecked = visibilityEpoch;
    if (!isSurfaceVisible(askBrowser ? element : OWN_STYLE_ONLY, style)) {
      record.visible = false;
      record.styleDirty = true;
      return;
    }
    const wasMeasured = record.measured;
    record.visible = true;
    const sizeChanged = width !== record.size.width || height !== record.size.height;
    if (sizeChanged) {
      if (record.options.steady && record.placed)
        keepRoom(record, [0, record.size.width - width, record.size.height - height, 0]);
      record.size = { width, height };
      record.cssRadii = null;
      record.styleDirty = true;
    }
    const border = record.border;
    const cl = element.clientLeft;
    const ct = element.clientTop;
    if (border.left !== cl || border.top !== ct) record.border = { left: cl, top: ct };
    const restingBox = gesture ? panelBoxes.get(element) : undefined;
    const parent = record.surfaceParent?.element;
    const destination = gesture && parent ? panelBoxes.get(parent) : undefined;
    if (restingBox) {
      record.screen = restingBox;
    } else if (destination && parent) {
      record.screen = panelChildBox(
        element.getBoundingClientRect(),
        parent.getBoundingClientRect(),
        destination,
      );
    } else {
      const box = element.getBoundingClientRect();
      const prev = record.screen;
      if (
        !wasMeasured ||
        box.x !== prev.x ||
        box.y !== prev.y ||
        box.width !== prev.width ||
        box.height !== prev.height
      ) {
        record.screen = fromDomRect(box);
      }
    }
    const trackOffset = touchQuery.matches || record.options.steady;
    // Where the canvas lives follows the surface's position and overflow.
    if (record.styleDirty || record.host === "sibling") {
      record.styleDirty = false;
      record.host = clipsContent(style) && style.position !== "sticky" ? "sibling" : "child";
      record.style = record.host === "sibling" ? style : null;
      if (!trackOffset) {
        const ol = element.offsetLeft;
        const ot = element.offsetTop;
        if (ol !== record.offset.left || ot !== record.offset.top)
          record.offset = { left: ol, top: ot };
      }
    }
    // Every time, so a change of size is compared with where the surface last was.
    if (trackOffset) {
      const ol = element.offsetLeft;
      const ot = element.offsetTop;
      if (sizeChanged) holdPicture(record, (write) => writes.push(write), ol, ot);
      if (ol !== record.offset.left || ot !== record.offset.top)
        record.offset = { left: ol, top: ot };
    }
    // Read now, with the rest of the read pass; glass far off screen is culled and doesn't need
    // it (read after the flush, if it turns out it does).
    const s = record.screen;
    const far = OPACITY_DEFER_PX + record.reach;
    const farY = OPACITY_DEFER_PX + record.reachY;
    record.opacity =
      s.x + s.width < -far ||
      s.y + s.height < -farY ||
      s.x > lastViewportWidth + far ||
      s.y > lastViewportHeight + farY
        ? NaN
        : restingBox
          ? 1
          : opacityProduct(element, opacities, style);
    // Radii given as an option follow the size alone (a new option clears `measured`).
    if (sizeChanged || !wasMeasured || record.options.radius === null) {
      const radii = resolvedRadii(record, style);
      const prevRadii = record.radii;
      if (
        sizeChanged ||
        radii[0] !== prevRadii[0] ||
        radii[1] !== prevRadii[1] ||
        radii[2] !== prevRadii[2] ||
        radii[3] !== prevRadii[3]
      ) {
        record.radii = radii;
        record.shapes = null;
      }
    }
    if (!wasMeasured) {
      record.measured = true;
      unmeasuredCount -= 1;
    }
  };

  /**
   * A surface that changes size usually moves too (a centred one grows both ways) and takes its
   * canvas with it at once, while the canvas still shows the last size. Phones show it for several
   * frames, so keep that picture where it was drawn until the new one arrives.
   */
  const holdPicture = (
    record: SurfaceRecord,
    write: (change: () => void) => void,
    offsetLeft?: number,
    offsetTop?: number,
  ) => {
    const { canvas, cast, element, offset } = record;
    if (
      (!touchQuery.matches && !record.options.steady) ||
      record.host !== "child" ||
      !record.placed
    )
      return;
    const ol = offsetLeft ?? element.offsetLeft;
    const ot = offsetTop ?? element.offsetTop;
    const dx = ol - offset.left;
    const dy = ot - offset.top;
    if (!dx && !dy) return;
    record.offset = { left: ol, top: ot };
    if (record.options.steady) keepRoom(record, [dy, -dx, -dy, dx]);
    // It no longer sits at any surface's geometry, so the next frame places it again.
    record.placed = { ...record.placed, box: { ...record.placed.box, left: NaN } };
    write(() => {
      const pending = record.pendingGeometry;
      if (pending) {
        const boxes = pending.boxes;
        for (let i = 0; i < boxes.length; i += 1) {
          const waiting = boxes[i]!;
          boxes[i] = { ...waiting, box: movedBoxes(waiting.box, -dx, -dy) };
        }
      }
      canvas.style.left = `${parseFloat(canvas.style.left) - dx}px`;
      canvas.style.top = `${parseFloat(canvas.style.top) - dy}px`;
      if (cast) {
        cast.canvas.style.left = `${parseFloat(cast.canvas.style.left) - dx}px`;
        cast.canvas.style.top = `${parseFloat(cast.canvas.style.top) - dy}px`;
      }
    });
  };

  const materialOf = (record: SurfaceRecord): Material => {
    const kind = record.options.material ?? material;
    const look = lookOf(record);
    const width = Math.round(record.size.width);
    const height = Math.round(record.size.height);
    // Variables follow the theme, so a dynamic tint like `var(--accent)` is resolved once per frame;
    // static tints are parsed once and reused across frames.
    const tint = resolvedTintOf(record).rgba;
    const { floating, overhang, lensHeight, shadowLift } = record.options;
    // Popups become inert at dismissal, before the first return frame. Keep the
    // normal bleed below so dropping the shadow never resizes the worker canvas.
    const exiting =
      floating && record.element.hasAttribute("inert") && hasOwnPreview(record.element);
    const adapts = adaptsOf(record);
    const { mix, shown, tone, labels } = record.adapt;
    const levels = adapts ? shown : null;
    const flipping = adapts && flipsOf(record.adaptParent ?? record);
    // The key is made of these alone: when none changed since it was last built, it is the same.
    const last = record.materialInputs;
    const unchanged =
      last.kind === kind &&
      last.tintAmount === tintAmount &&
      last.look === look &&
      last.width === width &&
      last.height === height &&
      sameTint(last.tint, tint) &&
      last.floating === floating &&
      last.exiting === exiting &&
      last.flipping === flipping &&
      last.mix === mix &&
      (last.levels === levels ||
        (last.levels !== null &&
          levels !== null &&
          last.levels.luma === levels.luma &&
          last.levels.contrast === levels.contrast &&
          last.levels.bright === levels.bright &&
          last.levels.detail === levels.detail)) &&
      last.tone === tone &&
      last.adapts === adapts &&
      last.labels === labels &&
      last.shadowLift === shadowLift;
    if (record.material && unchanged) return record.material;
    last.kind = kind;
    last.tintAmount = tintAmount;
    last.look = look;
    last.width = width;
    last.height = height;
    last.tint = tint;
    last.floating = floating;
    last.exiting = exiting;
    last.flipping = flipping;
    last.mix = mix;
    last.levels = levels;
    last.tone = tone;
    last.adapts = adapts;
    last.labels = labels;
    last.shadowLift = shadowLift;
    const levelsKey = levels
      ? `${levels.luma.toFixed(3)},${levels.contrast.toFixed(3)},${levels.bright.toFixed(3)},${levels.detail.toFixed(3)}`
      : "";
    const key = `${kind}|${String(tintAmount)}|${look}|${width}|${height}|${tint?.join(",") ?? ""}|${floating}|${exiting}|${flipping ? mix.toFixed(3) : ""}|${levelsKey}|${tone}|${adapts ? labels.toFixed(3) : ""}|${shadowLift.toFixed(3)}`;
    if (!record.material || key !== record.materialKey) {
      const resolve = (surfaceAppearance: Appearance) =>
        resolveMaterial({
          kind,
          appearance: surfaceAppearance,
          width,
          height,
          tint,
          floating,
          tintAmount,
          shadowLift,
        });
      // A small regular surface shows the glass its backdrop calls for, cross-fading on a flip.
      const base = flipping ? mixMaterials(resolve("light"), resolve("dark"), mix) : resolve(look);
      const adapted = adaptMaterial(base, levels, tone, adapts ? labels : undefined);
      const nextMaterial = exiting ? { ...adapted, shadow: null } : adapted;
      // Preserve the existing Material object when quantized adaptation produced identical numbers,
      // avoiding redundant IPC material clones and keeping `steadyUpdate` cached.
      if (!record.material || !sameMaterial(record.material, nextMaterial)) {
        record.material = nextMaterial;
      }
      record.materialKey = key;
      // The bleed is sized for the deepest shadow the surface can adapt to, so it doesn't change
      // (and resize the canvas) as the shadow follows the backdrop.
      // A surface whose shadow can lift to a floating one keeps room for it all along.
      // Once lifted, keep the room: the shadow falls back at the end of a close (a spring that
      // dips past zero and back), and resizing the canvas each time it does makes it flash.
      if (record.options.shadowLift > 0) record.lifted = true;
      const overhangX = Math.ceil(overhang);
      const overhangY = Math.ceil(record.options.overhangY ?? overhang);
      const glass = materialReach(NO_SHADOW, lensHeight);
      record.glassReach = glass + overhangX;
      record.glassReachY = glass + overhangY;
      if (record.options.bleed !== null) {
        record.reach = record.options.bleed;
        record.reachY = record.options.bleed;
      } else {
        const roomy = record.lifted
          ? resolveMaterial({
              kind,
              appearance: look,
              width,
              height,
              tint,
              floating: true,
              tintAmount,
            })
          : base;
        const deepest = adapts ? adaptMaterial(roomy, DEEPEST_LEVELS, tone) : roomy;
        const shadow = materialReach(deepest, lensHeight);
        record.reach = shadow + overhangX;
        record.reachY = shadow + overhangY;
      }
    }
    return record.material;
  };

  const shapesOf = (record: SurfaceRecord): readonly Shape[] => {
    if (record.shapes) return record.shapes;
    const smoothing = record.options.smoothing;
    const out: Shape[] = [];
    let hasBody = false;
    if (record.layers.size > 0) {
      for (const layer of record.layers.values()) {
        for (let i = 0; i < layer.length; i += 1) {
          const s = layer[i]!;
          if (s.role === "body") hasBody = true;
          out.push(s.smoothing === undefined ? { ...s, smoothing } : s);
        }
      }
    }
    if (record.options.body && !hasBody) {
      out.unshift({
        role: "body",
        rect: { x: 0, y: 0, width: record.size.width, height: record.size.height },
        radii: record.radii,
        smoothing,
        lift: 0,
        magnify: 1,
        alpha: 1,
        merge: 0,
        tint: null,
        light: 0,
      });
    }
    record.shapes = out;
    return out;
  };

  const writes: (() => void)[] = [];
  /** How far canvases reached past the page's right and bottom edges in the last frame, px. */
  let overhang = 0;
  let overhangBottom = 0;

  // Specular glass: one light shared by the window, followed while any surface asks for it.
  let lightSource: ReturnType<typeof subscribeLight> | null = null;
  let lightTurning = false;
  let lastDt = 1 / 60;
  const syncLight = () => {
    let wanted = false;
    for (const record of surfaces.values()) {
      if (!specularOf(record)) continue;
      wanted = true;
      break;
    }
    if (wanted && !lightSource) lightSource = subscribeLight(window, () => scene.requestFrame());
    else if (!wanted && lightSource) {
      lightSource.release();
      lightSource = null;
    }
  };

  /** Cached `activity.peek()` across `stepMotion` so `layoutChanged` never flushes styles mid-write. */
  let steppingMotion = false;
  let stepActivity = false;
  const stepMotion = (now: number, dt: number): boolean => {
    if (animations.size === 0) {
      moving = false;
      layoutMoving = false;
      return false;
    }
    stepActivity = activity.peek();
    steppingMotion = true;
    let stillMoving = false;
    let stillLayoutMoving = false;
    motionAt = now;
    // Write transforms before shape-only callbacks measure them. A group can
    // register before the spring moving its children, leaving the glass a frame
    // behind the icons if we only follow registration order.
    for (let p = 0; p < LAYOUT_PHASES.length; p += 1) {
      const layoutPhase = LAYOUT_PHASES[p]!;
      for (const [callback, movesLayout] of animations) {
        if (movesLayout !== layoutPhase) continue;
        try {
          if (callback(now, dt)) {
            stillMoving = true;
            if (movesLayout) {
              stillLayoutMoving = true;
              layoutMoving = true;
            }
          }
        } catch (thrown) {
          console.error(thrown);
        }
      }
    }
    motionAt = NaN;
    steppingMotion = false;
    moving = stillMoving;
    layoutMoving = stillLayoutMoving;
    return stillLayoutMoving;
  };

  const adaptParentOf = (record: SurfaceRecord): SurfaceRecord | null => {
    const parent = record.surfaceParent;
    return parent?.visible && adaptsOf(parent) ? parent : null;
  };

  /** Scratch reused per frame (cleared before and after draw so DOM nodes are never retained). */
  const frameOpacities = new Map<Element, number>();
  const frameAdapted = new Set<SurfaceRecord>();

  const adaptSurface = (record: SurfaceRecord, dt: number): void => {
    if (frameAdapted.has(record)) return;
    frameAdapted.add(record);
    const leader = adaptGroups.get(record)?.[0];
    record.adaptParent = adaptParentOf(record) ?? (leader && leader !== record ? leader : null);
    if (record.adaptParent) adaptSurface(record.adaptParent, dt);
    const input = adaptInputOf(record);
    // Without adapting, labels take the tint's tone, or else the appearance's.
    const fixedTone = input.tintTone ?? input.appearance;
    const adapts = adaptsOf(record);
    if (!adapts) {
      if (record.adapt.tone !== fixedTone || record.adapt.shown)
        record.adapt = {
          ...initialAdapt(input.appearance),
          tone: fixedTone,
          labels: fixedTone === "dark" ? 1 : 0,
        };
    } else {
      const next = stepAdapt(record.adapt, input, dt, motionQuery.matches);
      const parentAdapt = record.adaptParent?.adapt;
      const state = next.state;
      record.adapt =
        parentAdapt &&
        (state.tone !== parentAdapt.tone ||
          state.mix !== parentAdapt.mix ||
          state.labels !== parentAdapt.labels ||
          state.pending !== parentAdapt.pending ||
          state.pendingFor !== parentAdapt.pendingFor)
          ? {
              ...state,
              tone: parentAdapt.tone,
              mix: parentAdapt.mix,
              labels: parentAdapt.labels,
              pending: parentAdapt.pending,
              pendingFor: parentAdapt.pendingFor,
            }
          : state;
      if (next.moving) moving = true;
    }
    const tone = adapts ? record.adapt.tone : fixedTone;
    // While the labels fade to a new tone, their color transitions with them (see styles.ts).
    const fading = adapts && record.adapt.labels !== (tone === "dark" ? 1 : 0);
    if (fading !== record.fading) {
      record.fading = fading;
      writes.push(() => {
        if (fading) record.element.setAttribute("data-lg-fading", "");
        else {
          record.element.removeAttribute("data-lg-fading");
          // The capture may hold the labels mid-fade.
          capture?.invalidate(record.element);
        }
      });
    }
    if (tone !== record.tone) {
      record.tone = tone;
      writes.push(() => {
        record.element.setAttribute("data-lg-tone", tone);
        // Label colors may follow the tone; what the capture holds of them must too.
        capture?.invalidate(record.element);
        for (const listener of record.toneListeners) listener(tone);
      });
    }
  };

  let roomTimer = 0;
  const onRoomTimer = () => {
    roomTimer = 0;
    scene.requestFrame();
  };
  /** Scratch for the cull test: the larger of each side's bleed now and as last placed. */
  const cullBleed: [number, number, number, number] = [0, 0, 0, 0];
  const draw = (now: number, dt: number): boolean => {
    lastDt = dt;
    tintFrame += 1;
    lightTurning = false;
    // Measure newly added surfaces before motion callbacks run, so callbacks reading `surface.size`
    // (such as a callout placing its tip) produce real shapes on the very first frame.
    if (unmeasuredCount > 0) {
      frameOpacities.clear();
      for (const record of surfaces.values()) if (!record.measured) measure(record, frameOpacities);
      frameOpacities.clear();
    }
    // Motion first: callbacks may write styles that the measurement then reads.
    const wasLayoutMoving = layoutMoving;
    const steppedLayoutMoving = stepMotion(now, dt);
    dirty = false;
    // Before the engine has loaded, motion still runs; there is just nothing to draw with yet.
    if (error || destroyed || !client || !capture) return false;

    if (ranksDirty) {
      ranksDirty = false;
      groupsDirty = true;
      const connected: HTMLElement[] = [];
      for (const element of surfaces.keys()) if (element.isConnected) connected.push(element);
      const ranks = rankSurfaces(connected);
      for (const record of surfaces.values()) {
        record.rank = ranks.get(record.element) ?? 0;
        // Which surface one sits in changes only with the tree or the set of surfaces, and
        // either makes the ranks dirty.
        const parentElement = record.element.parentElement?.closest("[data-lg-surface]");
        record.surfaceParent =
          (parentElement instanceof HTMLElement ? surfaces.get(parentElement) : undefined) ?? null;
      }
    }

    if (motionDirty) {
      motionDirty = false;
      const motion = preparedMotion(surfaces.values());
      const key = motion.join();
      if (key !== sentMotion) {
        sentMotion = key;
        client.prepare(motion);
      }
    }

    // Only layout-moving motion (sliders, switches, CSS/WAAPI transitions) invalidates surface
    // boxes. Pure WebGL shape animations (buttons, segmented pills, dialogs, root menu morphs)
    // skip re-measuring every unrelated surface on screen.
    const animating =
      activity.peek() ||
      (!(measureAll || wasLayoutMoving || steppedLayoutMoving) && activity.active);
    // A running animation may also flip what hides glass (`content-visibility` is discrete).
    if (animating) visibilityEpoch += 1;
    const all = measureAll || wasLayoutMoving || steppedLayoutMoving || animating;
    measureAll = false;
    const opacities = frameOpacities;
    opacities.clear();
    let measuredAny = false;
    if (all || unmeasuredCount > 0) {
      const measureStart = telemetry.enabled ? performance.now() : -1;
      try {
        for (const record of surfaces.values()) {
          if (!all && record.measured) continue;
          measure(record, opacities);
          measuredAny = true;
        }
      } finally {
        if (measureStart >= 0)
          telemetry.tick(TelemetryCounter.measure, performance.now() - measureStart);
      }
    } else if (telemetry.enabled) {
      telemetry.tick(TelemetryCounter.measure, 0);
    }

    // Adapting to the backdrop: ease readings in, resolve tones, run flips. Glass inside glass
    // (a button on a toolbar) takes the tone and flip of the glass it sits on, as symbols on
    // glass follow their glass; it keeps its own readings for dimming, shadow and frost. Glass
    // grouped with its neighbours takes the tone and flip of the group's largest glass, and the
    // group's readings (see `onBackdrop`).
    // Groups follow what was measured, options and appearance: with none of them changed, the
    // last frame's groups stand.
    if (measuredAny || groupsDirty) {
      groupsDirty = false;
      groupAdaptiveSurfaces(adaptParentOf);
    }
    const adapted = frameAdapted;
    adapted.clear();
    for (const record of surfaces.values()) if (record.visible) adaptSurface(record, dt);

    restartCaptureIfBackdropChanged();
    // Nothing is written between the read pass and the flush: the capture may take the rects
    // measured above rather than read them again.
    rectsLive = true;
    try {
      capture.flush();
    } catch (thrown) {
      writes.length = 0;
      fail(
        `Could not capture the glass backdrop: ${thrown instanceof Error ? thrown.message : String(thrown)}`,
      );
      return false;
    } finally {
      rectsLive = false;
    }
    telemetry.mark("liquid-glass:first-capture");
    const scroll = capture.scrollDeltas();
    lastScrollPollAt = now;
    // `wants` may have left the check to this frame (see there).
    if (scrollUnchecked && !sameFloats(scroll, lastScroll)) {
      lastScrollAt = now;
      if (!all) {
        measureAll = true;
        scene.requestFrame();
      }
    }
    scrollUnchecked = false;
    lastScroll = scroll;

    const frames: SurfaceUpdate[] = [];
    const offscreen: SurfacePlace[] = [];
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const vdpr = window.devicePixelRatio || 1;
    if (vw !== lastViewport.width || vh !== lastViewport.height || vdpr !== lastViewport.dpr) {
      lastViewport = { width: vw, height: vh, dpr: vdpr };
    }
    const viewport = lastViewport;
    // A page laid out anew has no use for the canvases it kept.
    if (vw !== lastViewportWidth)
      for (const record of surfaces.values()) {
        record.room = null;
        if (record.cast) record.cast.room = null;
      }
    lastViewportWidth = vw;
    lastViewportHeight = vh;
    const page = doc.documentElement;
    // Canvases reach past their surfaces; near the right or bottom edge of the page that would
    // make it scroll. When the page's overflow on an axis is no more than what canvases added
    // last frame, it is theirs, and their sides on that axis are trimmed to the page's size.
    const pageWidth = surfaces.size > 0 ? page.clientWidth : 0;
    const pageHeight = surfaces.size > 0 ? page.clientHeight : 0;
    const trimRight = surfaces.size > 0 && page.scrollWidth - pageWidth <= overhang + 1;
    const trimBottom = surfaces.size > 0 && page.scrollHeight - pageHeight <= overhangBottom + 1;
    let reached = 0;
    let reachedBottom = 0;
    let roomUntil = Infinity;
    for (const record of surfaces.values()) {
      // Glass another part draws for a while (a menu's button while it morphs) is hidden.
      const hidden = record.element.hasAttribute("data-lg-hidden");
      if (!record.visible || hidden) {
        if (
          (hidden || record.host === "sibling") &&
          record.canvas.style.display !== "none" &&
          record.turn?.shown !== false
        ) {
          if (gesture && hidden) {
            record.turn = { shown: false, frame: sequence + 1 };
            pendingPresent.add(record);
          } else writes.push(() => showCanvases(record, false));
          // Shown again, the canvas is placed and shown afresh.
          record.placed = null;
        }
        continue;
      }
      // WebKit can keep displaying a child's last canvas while its parent
      // changes shape. Recompose once the reveal ends, or immediately if the
      // control changes. Keep its anchor available to the capture list.
      const parent = record.surfaceParent;
      const held = gesture && !!parent && parent.element.hasAttribute("data-lg-revealing");
      // Its first picture takes a few ms, and nobody sees a panel's controls yet as it starts to
      // open. Drawn together or on every frame they would hold up the panel itself.
      if (held && record.enterFrom === 0) {
        const since = sequence + 1 - Math.max(enteredAt, parent.enterFrom);
        if (parent.enterFrom === 0 || since < ENTER_EVERY) continue;
        enteredAt = sequence + 1;
      }
      let surfaceMaterial = materialOf(record);
      if (
        held &&
        record.placed &&
        !record.pendingGeometry &&
        record.sentShapes === record.shapes &&
        (record.sentMaterial === surfaceMaterial ||
          (record.specular !== null &&
            record.specular.base === surfaceMaterial &&
            record.sentMaterial === record.specular.material)) &&
        !record.culled &&
        // Once sent it is on its way. Now and then WebKit loses a canvas's first picture, though:
        // if it is not there soon after the worker showed it, it is drawn again.
        (record.enterFrom === -1 || (record.enterFrom > 0 && record.enterPolls < 2))
      ) {
        let place = record.steadyPlace;
        if (!place || place.screen !== record.screen || place.size !== record.size) {
          place = record.steadyPlace = { id: record.id, screen: record.screen, size: record.size };
        }
        offscreen.push(place);
        continue;
      }
      if (specularOf(record)) {
        const s = record.screen;
        const turn = approachAngle(
          record.lightAngle,
          lightAngle(lightSource?.light ?? {}, s.x + s.width / 2, s.y + s.height / 2),
          lastDt,
        );
        record.lightAngle = turn.angle;
        if (turn.moving) lightTurning = true;
        const angle = Math.round(turn.angle * 1000) / 1000;
        let specular = record.specular;
        if (
          !specular ||
          specular.base !== surfaceMaterial ||
          specular.material.lightAngle !== angle
        )
          specular = record.specular = {
            base: surfaceMaterial,
            material: { ...surfaceMaterial, lightAngle: angle },
          };
        surfaceMaterial = specular.material;
      }
      const { reach, reachY } = record;
      const scaleX = record.size.width > 0 ? record.screen.width / record.size.width : 1;
      const scaleY = record.size.height > 0 ? record.screen.height / record.size.height : 1;
      let right = reach;
      let bottom = reachY;
      if (record.style?.position !== "fixed") {
        const roomX = (pageWidth - (record.screen.x + record.screen.width)) / (scaleX || 1);
        if (trimRight) right = Math.min(reach, Math.max(0, Math.floor(roomX)));
        reached = Math.max(reached, (reach - Math.max(0, roomX)) * scaleX);
        const below = (pageHeight - (record.screen.y + record.screen.height)) / (scaleY || 1);
        if (trimBottom) bottom = Math.min(reachY, Math.max(0, Math.floor(below)));
        reachedBottom = Math.max(reachedBottom, (reachY - Math.max(0, below)) * scaleY);
      }
      const { host: canvasHost, options: surfaceOpts } = record;
      // Popups come and go whole, and what a given bleed is for only its owner knows.
      const split =
        gesture && canvasHost === "child" && !surfaceOpts.floating && surfaceOpts.bleed === null;
      if (!split && record.cast) {
        const { canvas } = record.cast;
        record.cast = null;
        writes.push(() => canvas.remove());
      }
      if (split && !record.cast && surfaceOpts.body && reach - record.glassReach >= CAST_WORTH_PX) {
        const canvas = createSurfaceCanvas(doc);
        // Under the glass, which stays the first of the surface's canvases.
        canvas.style.zIndex = "-2";
        record.cast = { canvas, bleed: [reachY, right, bottom, reach], room: null };
        client.attach(record.id, canvas, true);
      }
      const { cast } = record;
      if (cast) {
        const keptCast = enough4(cast.room, reachY, right, bottom, reach);
        cast.room = keptCast;
        if (keptCast) {
          cast.bleed = keptCast;
        } else {
          const cb = cast.bleed;
          if (cb[0] !== reachY || cb[1] !== right || cb[2] !== bottom || cb[3] !== reach)
            cast.bleed = [reachY, right, bottom, reach];
        }
      }
      const shapes = shapesOf(record);
      let fullTop = reachY;
      let fullRight = right;
      let fullBottom = bottom;
      let fullLeft = reach;
      if (cast) {
        fullTop = Math.min(fullTop, record.glassReachY);
        fullRight = Math.min(fullRight, record.glassReach);
        fullBottom = Math.min(fullBottom, record.glassReachY);
        fullLeft = Math.min(fullLeft, record.glassReach);
      }
      let ownTop = fullTop;
      let ownRight = fullRight;
      let ownBottom = fullBottom;
      let ownLeft = fullLeft;
      let roomy = true;
      if (split) {
        const rest = restingRoom(surfaceOpts.lensHeight);
        const snugTop = Math.min(fullTop, rest.y);
        const snugRight = Math.min(fullRight, rest.x);
        const snugBottom = Math.min(fullBottom, rest.y);
        const snugLeft = Math.min(fullLeft, rest.x);
        roomy =
          (fullTop - snugTop < room.worthPx &&
            fullRight - snugRight < room.worthPx &&
            fullBottom - snugBottom < room.worthPx &&
            fullLeft - snugLeft < room.worthPx) ||
          record.watch.wants(shapes, record.size, cast ? 0 : reach - record.glassReach, rest, now);
        if (!roomy) {
          ownTop = snugTop;
          ownRight = snugRight;
          ownBottom = snugBottom;
          ownLeft = snugLeft;
        }
      }
      const keptRoom = enough4(record.room, ownTop, ownRight, ownBottom, ownLeft);
      record.room = keptRoom;
      const bTop = keptRoom ? keptRoom[0] : ownTop;
      const bRight = keptRoom ? keptRoom[1] : ownRight;
      const bBottom = keptRoom ? keptRoom[2] : ownBottom;
      const bLeft = keptRoom ? keptRoom[3] : ownLeft;
      const was = record.bleed;
      if (bTop !== was[0] || bRight !== was[1] || bBottom !== was[2] || bLeft !== was[3])
        record.bleed = keptRoom ?? [bTop, bRight, bBottom, bLeft];
      // Off screen, child canvases keep their last picture and box while sibling canvases hide so
      // a jumped off-screen surface never leaves stale glass at its old box. The worker only hears
      // where the surface is; enter and label handoff wait until it first reaches the viewport. A
      // canvas still taking a new box counts as on screen.
      const canvasBleed = record.placedBleed;
      const outer = cast?.bleed ?? canvasBleed;
      cullBleed[0] = Math.max(bTop, canvasBleed[0], outer[0]);
      cullBleed[1] = Math.max(bRight, canvasBleed[1], outer[1]);
      cullBleed[2] = Math.max(bBottom, canvasBleed[2], outer[2]);
      cullBleed[3] = Math.max(bLeft, canvasBleed[3], outer[3]);
      record.culled =
        record.pendingGeometry === null &&
        !reachesViewport(
          record.screen,
          record.size,
          cullBleed,
          shapes,
          surfaceMaterial.frost,
          viewport,
        );
      if (record.culled) {
        // A sibling canvas copies its surface's transform explicitly; hiding it while culled
        // prevents a jumped off-screen surface from leaving stale glass behind at its old box.
        if (canvasHost === "sibling" && record.canvas.style.display !== "none") {
          writes.push(() => showCanvases(record, false));
          record.placed = null;
        }
        let place = record.steadyPlace;
        if (!place || place.screen !== record.screen || place.size !== record.size) {
          place = record.steadyPlace = { id: record.id, screen: record.screen, size: record.size };
        }
        offscreen.push(place);
        continue;
      }
      if (record.enterFrom === 0) {
        record.enterFrom = sequence + 1;
        pendingPresent.add(record);
      }
      // After expansion the old bitmap can still be at the compact icon's position.
      // Leave the native tabs visible until all of this bar's new icons have been sent.
      const labelsInGlass =
        surfaceOpts.labelsInGlass &&
        (!surfaceOpts.steady || record.labelsFrom > 0 || capture.settled(record.id));
      if (labelsInGlass !== record.labelsShown && !record.labelsFrom) {
        record.labelsFrom = sequence + 1;
        record.labelsPolls = 0;
        pendingPresent.add(record);
      }
      if (Number.isNaN(record.opacity)) record.opacity = opacityProduct(record.element, opacities);
      record.placedBleed = record.bleed;
      if (roomy && record.watch.until > now) roomUntil = Math.min(roomUntil, record.watch.until);
      // Only what changed crosses to the worker, which keeps the rest.
      const shapesChanged = shapes !== record.sentShapes;
      const materialChanged = surfaceMaterial !== record.sentMaterial;
      const castBleed = cast ? cast.bleed : undefined;
      if (shapesChanged || materialChanged) {
        const update: Mutable<SurfaceUpdate> = {
          id: record.id,
          rank: record.rank,
          screen: record.screen,
          size: record.size,
          opacity: record.opacity,
          bleed: record.bleed,
          ...(castBleed && { cast: castBleed }),
          labelsInGlass,
        };
        if (shapesChanged) update.shapes = record.sentShapes = shapes;
        if (materialChanged) update.material = record.sentMaterial = surfaceMaterial;
        record.steadyUpdate = null;
        frames.push(update);
      } else {
        let steady = record.steadyUpdate;
        if (
          !steady ||
          steady.rank !== record.rank ||
          steady.screen !== record.screen ||
          steady.size !== record.size ||
          steady.opacity !== record.opacity ||
          steady.bleed !== record.bleed ||
          steady.cast !== castBleed ||
          steady.labelsInGlass !== labelsInGlass
        ) {
          steady = record.steadyUpdate = {
            id: record.id,
            rank: record.rank,
            screen: record.screen,
            size: record.size,
            opacity: record.opacity,
            bleed: record.bleed,
            ...(castBleed && { cast: castBleed }),
            labelsInGlass,
          };
        }
        frames.push(steady);
      }
      const { canvas, element } = record;
      const baseX = canvasHost === "child" ? -record.border.left : record.offset.left;
      const baseY = canvasHost === "child" ? -record.border.top : record.offset.top;
      const gLeft = baseX - bLeft;
      const gTop = baseY - bTop;
      const gWidth = record.size.width + bLeft + bRight;
      const gHeight = record.size.height + bTop + bBottom;
      let cLeft = 0;
      let cTop = 0;
      let cWidth = 0;
      let cHeight = 0;
      if (cast) {
        const cb = cast.bleed;
        cLeft = baseX - cb[3];
        cTop = baseY - cb[0];
        cWidth = record.size.width + cb[3] + cb[1];
        cHeight = record.size.height + cb[0] + cb[2];
      }
      const mirrored = record.style ? siblingStyles(record.style, record.size, record.bleed) : null;
      const last = record.placed;
      const lastBox = last?.box ?? null;
      const lastCast = lastBox?.cast ?? null;
      const sized =
        lastBox === null ||
        lastBox.left !== gLeft ||
        lastBox.top !== gTop ||
        lastBox.width !== gWidth ||
        lastBox.height !== gHeight ||
        (cast !== null) !== (lastCast !== null) ||
        (cast !== null &&
          lastCast !== null &&
          (lastCast.left !== cLeft ||
            lastCast.top !== cTop ||
            lastCast.width !== cWidth ||
            lastCast.height !== cHeight));
      const misplaced =
        canvasHost === "child"
          ? canvas.parentNode !== element || element.firstChild !== canvas
          : canvas.nextSibling !== element;
      const needCastMount = cast !== null && cast.canvas.parentNode !== element;
      if (
        sized ||
        last === null ||
        last.host !== canvasHost ||
        !sameMirror(last.mirrored, mirrored) ||
        misplaced ||
        needCastMount
      ) {
        const castBox: Box | null = cast
          ? { left: cLeft, top: cTop, width: cWidth, height: cHeight }
          : null;
        if (needCastMount && castBox) {
          const castCanvas = cast.canvas;
          writes.push(() => {
            writeBox(castCanvas, castBox);
            record.canvas.after(castCanvas);
          });
        }
        if (
          sized ||
          last === null ||
          last.host !== canvasHost ||
          !sameMirror(last.mirrored, mirrored) ||
          misplaced
        ) {
          const box: SurfaceBox = {
            left: gLeft,
            top: gTop,
            width: gWidth,
            height: gHeight,
            cast: castBox,
          };
          const shown = canvas.style.display !== "none";
          const placed = (last !== null || record.turn?.shown === false) && !misplaced && shown;
          const returns = gesture && !shown && !misplaced && record.enterFrom === -1;
          if (returns) {
            if (!record.turn?.shown) {
              record.turn = { shown: true, frame: sequence + 1 };
              pendingPresent.add(record);
            }
          } else record.turn = null;
          record.placed = { host: canvasHost, box, mirrored };
          const dpr = viewport.dpr;
          writes.push(() => {
            if (misplaced) {
              placeCanvas(canvas, element, canvasHost);
              if (canvasHost === "child") resetSiblingStyles(canvas);
            }
            if (mirrored) Object.assign(canvas.style, mirrored);
            if (!returns) showCanvases(record, true);
            // A canvas already showing a frame keeps its box until the frame for the new box is
            // presented; a new or re-shown one takes it at once.
            if ((placed || returns) && sized) {
              const pending = (record.pendingGeometry ??= { boxes: [], polls: 0 });
              if (pending.boxes.length >= 12) pending.boxes.shift();
              pending.boxes.push({
                box,
                frame: sequence,
                pixels: {
                  width: Math.min(8192, Math.max(1, Math.ceil(box.width * dpr))),
                  height: Math.min(8192, Math.max(1, Math.ceil(box.height * dpr))),
                },
              });
              pendingPresent.add(record);
              if (!geometryPoll) geometryPoll = requestAnimationFrame(pollGeometry);
            } else {
              record.pendingGeometry = null;
              writeBoxes(record, box);
            }
          });
        }
      }
    }
    overhang = reached;
    overhangBottom = reachedBottom;
    // Glass that lies still again gives its room back, in a frame of its own.
    if (roomTimer) {
      window.clearTimeout(roomTimer);
      roomTimer = 0;
    }
    if (Number.isFinite(roomUntil))
      roomTimer = window.setTimeout(onRoomTimer, Math.max(1, roomUntil - now + 1));

    sequence += 1;
    client.frame({
      sequence,
      time: now,
      viewport,
      scroll,
      surfaces: frames,
      offscreen,
    });
    // Layout writes only after everything was read and posted.
    if (writes.length > 0) {
      const batch = writes.splice(0);
      for (let i = 0; i < batch.length; i += 1) batch[i]!();
    }
    opacities.clear();
    adapted.clear();
    // Highlights still easing towards the light keep frames coming.
    if (lightTurning) moving = true;
    if (drawnWaiters.length && settledNow()) drawnFrame = sequence;
    return true;
  };

  // ------------------------------------------------------------------------------------------
  // Fallback
  // ------------------------------------------------------------------------------------------

  const fallback = (record: SurfaceRecord) => {
    removeCanvases(record);
    record.element.removeAttribute("data-lg-entered");
    record.element.removeAttribute("data-lg-labels");
    // Surfaces that only show extra shapes (a thumb's lens) have nothing to fall back to.
    if (record.options.body) record.element.setAttribute("data-lg-fallback", "");
  };

  function fail(message: string) {
    if (error || destroyed) return;
    error = message;
    console.warn(
      `Liquid Glass is unavailable, surfaces fall back to a translucent background: ${message}`,
    );
    cancelGeometryPoll();
    capture?.destroy();
    capture = null;
    unsubscribePresented?.();
    unsubscribeBackdrop?.();
    client?.dispose();
    client = null;
    for (const record of surfaces.values()) fallback(record);
    scene.requestFrame();
    releaseDrawn();
  }

  // ------------------------------------------------------------------------------------------
  // Surfaces
  // ------------------------------------------------------------------------------------------

  const addSurface = (
    element: HTMLElement,
    surfaceOptions: SurfaceOptions = {},
  ): GlassSurfaceHandle => {
    const existing = surfaces.get(element);
    if (existing) {
      existing.handle.update(surfaceOptions);
      return existing.handle;
    }
    const id = nextId++;
    // Positioned, so the canvas is placed against it; undone on removal. The computed style is
    // read before the canvas goes in, and not at all when the element is positioned inline:
    // each read can restyle the page, once per surface when many mount together.
    const computed = !positionedInline.has(element.style.position)
      ? getComputedStyle(element)
      : null;
    const madeRelative = computed !== null && computed.position === "static";
    const priorIsolation = element.style.isolation;
    const canvas = createSurfaceCanvas(doc);
    element.prepend(canvas);
    if (madeRelative) element.style.position = "relative";
    if (!priorIsolation) element.style.isolation = "isolate";
    element.setAttribute("data-lg-surface", "");
    element.setAttribute("data-lg-appearance", surfaceOptions.appearance ?? appearance());
    // Until the first reading arrives (a frame or two), the tone is the tint's or the appearance.
    const startTone =
      tintToneOf(surfaceOptions.tint ?? null, element, computed) ??
      surfaceOptions.appearance ??
      appearance();
    element.setAttribute("data-lg-tone", startTone);

    // The handle reads the record lazily; both are created before anything calls it.
    const handle: GlassSurfaceHandle = {
      id,
      element,
      get size() {
        return record.size;
      },
      get radii() {
        return record.radii;
      },
      get smoothing() {
        return record.options.smoothing;
      },
      get tone() {
        return record.tone;
      },
      onTone(listener) {
        record.toneListeners.add(listener);
        return () => {
          record.toneListeners.delete(listener);
        };
      },
      setShapes(shapes, layer = "") {
        if (shapes.length === 0) {
          if (!record.layers.delete(layer)) return;
        } else {
          if (record.layers.get(layer) === shapes) return;
          record.layers.set(layer, shapes);
        }
        record.shapes = null;
        scene.requestFrame();
      },
      update(next) {
        const o = record.options;
        let changed = false;
        let materialDirty = false;
        let shapesDirty = false;
        if ("radius" in next) {
          const val = next.radius ?? null;
          if (!sameRadiusSpec(val, o.radius)) {
            o.radius = val;
            record.cssRadii = null;
            record.styleDirty = true;
            if (record.measured) {
              record.measured = false;
              unmeasuredCount += 1;
            }
            shapesDirty = true;
            changed = true;
          }
        }
        if ("smoothing" in next) {
          const val = smoothingOf(next.smoothing);
          if (val !== o.smoothing) {
            o.smoothing = val;
            shapesDirty = true;
            changed = true;
          }
        }
        if ("material" in next) {
          const val = next.material ?? null;
          if (val !== o.material) {
            o.material = val;
            materialDirty = true;
            groupsDirty = true;
            changed = true;
          }
        }
        if ("tint" in next) {
          const val = next.tint ?? null;
          if (val !== o.tint) {
            o.tint = val;
            materialDirty = true;
            groupsDirty = true;
            changed = true;
          }
        }
        if ("bleed" in next) {
          const val = next.bleed ?? null;
          if (val !== o.bleed) {
            o.bleed = val;
            materialDirty = true;
            changed = true;
          }
        }
        if ("overhang" in next) {
          const val = next.overhang ?? 0;
          if (val !== o.overhang) {
            o.overhang = val;
            materialDirty = true;
            changed = true;
          }
        }
        if ("overhangY" in next && next.overhangY !== o.overhangY) {
          o.overhangY = next.overhangY;
          materialDirty = true;
          changed = true;
        }
        if ("lensHeight" in next) {
          const val = next.lensHeight ?? 0;
          if (val !== o.lensHeight) {
            o.lensHeight = val;
            motionDirty = true;
            materialDirty = true;
            changed = true;
          }
        }
        if ("floating" in next) {
          const val = next.floating ?? false;
          if (val !== o.floating) {
            o.floating = val;
            materialDirty = true;
            groupsDirty = true;
            changed = true;
          }
        }
        if ("appearance" in next) {
          const val = next.appearance ?? null;
          if (val !== o.appearance) {
            o.appearance = val;
            element.setAttribute("data-lg-appearance", lookOf(record));
            materialDirty = true;
            groupsDirty = true;
            changed = true;
          }
        }
        if ("body" in next) {
          const val = next.body ?? true;
          if (val !== o.body) {
            o.body = val;
            motionDirty = true;
            shapesDirty = true;
            groupsDirty = true;
            changed = true;
            element.toggleAttribute(
              "data-lg-fallback",
              o.body && (!!error || (record.enterFrom !== -1 && previewsFallback(element, true))),
            );
            capture?.invalidate(element);
          }
        }
        if ("adaptive" in next) {
          const val = next.adaptive ?? null;
          if (val !== o.adaptive) {
            o.adaptive = val;
            materialDirty = true;
            groupsDirty = true;
            changed = true;
          }
        }
        if ("shadowLift" in next) {
          const val = next.shadowLift ?? 0;
          if (val !== o.shadowLift) {
            o.shadowLift = val;
            changed = true;
          }
        }
        if ("steady" in next) {
          const val = next.steady ?? false;
          if (val !== o.steady) {
            o.steady = val;
            changed = true;
          }
        }
        if ("specular" in next) {
          const val = next.specular ?? null;
          if (val !== o.specular) {
            o.specular = val;
            syncLight();
            changed = true;
          }
        }
        if ("labelsInGlass" in next) {
          const val = next.labelsInGlass ?? false;
          if (val !== o.labelsInGlass) {
            o.labelsInGlass = val;
            record.labelsFrom = 0;
            // On a folding bar, the last glass frame still contains the expanded icons.
            // Wait for the first native frame before revealing their DOM counterparts.
            if (!o.steady || o.labelsInGlass) {
              record.labelsShown = false;
              element.removeAttribute("data-lg-labels");
            }
            // Keep the native selection color until the first frame with glass labels arrives.
            element.toggleAttribute(
              "data-lg-ink",
              o.labelsInGlass && (touchQuery.matches || o.steady),
            );
            capture?.invalidate(element);
            changed = true;
          }
        }
        if (!changed) return;
        if (materialDirty) record.material = null;
        if (shapesDirty) record.shapes = null;
        scene.requestFrame();
      },
      remove() {
        if (!surfaces.has(element)) return;
        surfaces.delete(element);
        if (!record.measured) unmeasuredCount -= 1;
        pendingPresent.delete(record);
        motionDirty = true;
        syncLight();
        recordsById.delete(id);
        record.toneListeners.clear();
        record.computedStyle = null;
        resizes?.unobserve(element);
        if (!error && !destroyed) client?.detach(id);
        removeCanvases(record);
        if (!priorIsolation) element.style.isolation = "";
        if (madeRelative) element.style.position = "";
        for (const name of [
          "data-lg-surface",
          "data-lg-labels",
          "data-lg-ink",
          "data-lg-entered",
          "data-lg-fallback",
          "data-lg-appearance",
          "data-lg-tone",
          "data-lg-fading",
        ])
          element.removeAttribute(name);
        ranksDirty = true;
        if (!destroyed) capture?.invalidate(element);
        scene.requestFrame();
      },
    };
    const record: SurfaceRecord = {
      id,
      element,
      canvas,
      options: {
        radius: surfaceOptions.radius ?? null,
        smoothing: smoothingOf(surfaceOptions.smoothing),
        material: surfaceOptions.material ?? null,
        tint: surfaceOptions.tint ?? null,
        labelsInGlass: surfaceOptions.labelsInGlass ?? false,
        bleed: surfaceOptions.bleed ?? null,
        overhang: surfaceOptions.overhang ?? 0,
        overhangY: surfaceOptions.overhangY,
        lensHeight: surfaceOptions.lensHeight ?? 0,
        floating: surfaceOptions.floating ?? false,
        appearance: surfaceOptions.appearance ?? null,
        body: surfaceOptions.body ?? true,
        adaptive: surfaceOptions.adaptive ?? null,
        shadowLift: surfaceOptions.shadowLift ?? 0,
        steady: surfaceOptions.steady ?? false,
        specular: surfaceOptions.specular ?? null,
      },
      lightAngle: RESTING_ANGLE,
      specular: null,
      sentMaterial: null,
      sentShapes: null,
      steadyUpdate: null,
      steadyPlace: null,
      lifted: surfaceOptions.liftable ?? false,
      adapt: {
        ...initialAdapt(surfaceOptions.appearance ?? appearance()),
        tone: startTone,
        labels: startTone === "dark" ? 1 : 0,
      },
      tone: startTone,
      adaptParent: null,
      fading: false,
      toneListeners: new Set(),
      layers: new Map(),
      shapes: null,
      cssRadii: null,
      styleDirty: true,
      surfaceParent: null,
      radii: capsuleRadii({ width: 0, height: 0 }),
      size: { width: 0, height: 0 },
      border: { left: 0, top: 0 },
      screen: { x: 0, y: 0, width: 0, height: 0 },
      opacity: 1,
      visible: false,
      culled: false,
      measured: false,
      material: null,
      materialKey: "",
      materialInputs: {
        kind: null,
        tintAmount: undefined,
        look: null,
        width: Number.NaN,
        height: Number.NaN,
        tint: null,
        floating: false,
        exiting: false,
        flipping: false,
        mix: Number.NaN,
        levels: null,
        tone: null,
        adapts: false,
        labels: Number.NaN,
        shadowLift: Number.NaN,
      },
      tintCache: { raw: null, dynamic: false, rgba: null, tone: null, frame: -1 },
      reach: 0,
      reachY: 0,
      glassReach: 0,
      glassReachY: 0,
      bleed: [0, 0, 0, 0],
      placedBleed: [0, 0, 0, 0],
      room: null,
      cast: null,
      watch: createRoomWatch(),
      turn: null,
      host: "child",
      offset: { left: 0, top: 0 },
      style: null,
      computedStyle: computed,
      visibilityChecked: -1,
      placed: null,
      pendingGeometry: null,
      enterFrom: 0,
      enterPolls: 0,
      labelsShown: false,
      labelsFrom: 0,
      labelsPolls: 0,
      rank: 0,
      handle,
    };

    surfaces.set(element, record);
    unmeasuredCount += 1;
    syncLight();
    recordsById.set(id, record);
    resizes?.observe(element, { box: "border-box" });
    ranksDirty = true;
    motionDirty = true;
    if (error) fallback(record);
    else {
      // The worker can take seconds to start. Keep a legible CSS body until a frame
      // containing this surface is actually presented, including on warm navigation.
      if (previewsFallback(element, record.options.body))
        element.setAttribute("data-lg-fallback", "");
      // Before the engine has loaded, `startEngine` attaches every surface there is.
      client?.attach(id, canvas);
      // Its content now belongs to the surface.
      capture?.invalidate(element);
    }
    scene.requestFrame();
    // Draw a newly mounted surface in a microtask (after sibling effects register its motion
    // shapes) rather than waiting an extra rAF frame before the worker even sees it.
    if (client && capture) scheduleImmediateDraw();
    return handle;
  };

  // ------------------------------------------------------------------------------------------
  // The scene
  // ------------------------------------------------------------------------------------------

  const scene: GlassScene = {
    root,
    telemetry,
    get material() {
      return material;
    },
    get appearance() {
      return appearance();
    },
    get reducedMotion() {
      return motionQuery.matches;
    },
    controllers: gesture,
    get error() {
      return error;
    },
    addSurface,
    surfaceOf(element) {
      return element instanceof HTMLElement ? (surfaces.get(element)?.handle ?? null) : null;
    },
    animate(callback, animateOptions) {
      animations.set(callback, animateOptions?.movesLayout ?? true);
      scene.requestFrame();
      return () => {
        animations.delete(callback);
      };
    },
    addSource(element) {
      if (capture) return capture.addSource(element);
      if (destroyed || error) return () => {};
      const source = { element, stop: null as (() => void) | null };
      pendingSources.add(source);
      return () => {
        pendingSources.delete(source);
        source.stop?.();
      };
    },
    invalidate(element) {
      if (gesture && element instanceof HTMLElement && surfaces.has(element)) measureAll = true;
      capture?.invalidate(element);
      scene.requestFrame();
    },
    requestFrame() {
      if (destroyed) return;
      dirty = true;
      pacer.wake();
    },
    get layoutChanged() {
      return measureAll || layoutMoving || (steppingMotion ? stepActivity : activity.peek());
    },
    frameOf(element) {
      const waiting = surfaces.get(element)?.pendingGeometry;
      return { next: sequence + 1, shown: waiting ? -1 : presentedFrame };
    },
    glide(element, style, plan) {
      if (motionQuery.matches && glide !== inlineGlide) {
        glide.set(element, null, 0);
        inlineGlide.set(element, style, 0);
        return;
      }
      glide.set(element, style, Number.isNaN(motionAt) ? performance.now() : motionAt, plan);
    },
    drawn() {
      if (destroyed || error) return Promise.resolve();
      return new Promise<void>((resolve) => {
        drawnWaiters.push(resolve);
        // Already settled and on screen: nothing more will be drawn, so release now.
        if (sequence > 0 && presentedFrame >= sequence && settledNow()) releaseDrawn();
        else scene.requestFrame();
      });
    },
    configure(next) {
      let materialChanged = false;
      let appearanceChanged = false;
      let visualChanged = false;
      if (next.material !== undefined && next.material !== material) {
        material = next.material;
        materialChanged = true;
        visualChanged = true;
      }
      if ("tintAmount" in next && next.tintAmount !== tintAmount) {
        tintAmount = next.tintAmount;
        materialChanged = true;
        visualChanged = true;
      }
      if (next.appearance !== undefined && next.appearance !== appearanceOption) {
        appearanceOption = next.appearance;
        appearanceChanged = true;
        materialChanged = true;
        visualChanged = true;
      }
      if (next.telemetry !== undefined && next.telemetry !== telemetry.enabled)
        telemetry.setEnabled(next.telemetry);
      if (next.adaptive !== undefined && next.adaptive !== adaptiveOption) {
        adaptiveOption = next.adaptive;
        materialChanged = true;
        visualChanged = true;
      }
      if (next.specular !== undefined && next.specular !== specularOption) {
        specularOption = next.specular;
        syncLight();
        visualChanged = true;
      }
      if (materialChanged || appearanceChanged) {
        for (const record of surfaces.values()) {
          if (materialChanged) record.material = null;
          if (appearanceChanged) record.element.setAttribute("data-lg-appearance", lookOf(record));
        }
        groupsDirty = true;
      }
      if ("backdrop" in next && next.backdrop !== backdropOption) {
        backdropOption = next.backdrop;
        // The backdrop travels with every patch, so the capture starts over with the new one.
        restartCaptureIfBackdropChanged(true);
        visualChanged = true;
      }
      if (visualChanged) scene.requestFrame();
    },
    createDragPad(element, handlers) {
      if (!gesture) return null;
      return createDragPad(element, handlers, {
        addSampler(read) {
          samplers.add(read);
          return () => samplers.delete(read);
        },
        wake: () => pacer.wake(),
        telemetry,
      });
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      window.clearTimeout(roomTimer);
      cancelGeometryPoll();
      releaseDrawn();
      // Removing the current entry while iterating a Map is safe.
      for (const record of surfaces.values()) record.handle.remove();
      pacer.destroy();
      if (!error) capture?.destroy();
      unsubscribePresented?.();
      unsubscribeBackdrop?.();
      client?.dispose();
      mutations.disconnect();
      ancestors.disconnect();
      resizes?.disconnect();
      activity.destroy();
      abort.abort();
      colorScheme.removeEventListener?.("change", onScheme);
      fresh?.remove();
      rate?.destroy();
      glide.destroy();
      animations.clear();
      samplers.clear();
      pendingSources.clear();
      backdropChain.length = 0;
      rootComputedStyle = null;
      adaptGroups.clear();
      writes.length = 0;
      resizeWrites.length = 0;
      frameOpacities.clear();
      frameAdapted.clear();
      pendingPresent.clear();
      heardSet.clear();
      settledSet.clear();
      unmeasuredCount = 0;
      recordsById.clear();
    },
  };

  pacer.wake();
  if (loadedModules) {
    startEngine(loadedModules.createRenderClient, loadedModules.createCapture);
  } else {
    Promise.all([import("../render/client"), import("../capture")]).then(
      ([render, captureModule]) => {
        primeEngineModules(render.createRenderClient, captureModule.createCapture);
        startEngine(render.createRenderClient, captureModule.createCapture);
      },
      (thrown: unknown) =>
        fail(
          `The glass engine failed to load: ${thrown instanceof Error ? thrown.message : String(thrown)}`,
        ),
    );
  }
  return scene;
}

const positionedInline = new Set(["relative", "absolute", "fixed", "sticky"]);

/**
 * What surfaces can show beyond their resting glass, read from their options: a lens over no body
 * is a switch's or slider's thumb, a lens over a body a tab bar's or segmented control's.
 */
export function preparedMotion(
  records: Iterable<{ readonly options: { readonly body: boolean; readonly lensHeight: number } }>,
): PreparedMotion[] {
  let thumb = false;
  let lens = false;
  for (const { options } of records) {
    if (!(options.lensHeight > 0)) continue;
    if (options.body) lens = true;
    else thumb = true;
  }
  const motion: PreparedMotion[] = [];
  if (thumb) motion.push("thumb");
  if (lens) motion.push("lens");
  return motion;
}

function sameFloats(a: Float32Array, b: Float32Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}
