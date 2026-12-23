import type { Appearance, BackdropReading, Material, MaterialKind, Rgba } from "../protocol";
import { TONE_FADE_S } from "./tone";

/**
 * How glass adapts to what is behind it, so what sits on it stays readable. The worker measures
 * each surface's backdrop (mean luma, variation, bright share; `BackdropReading`) and the page
 * decides:
 *
 * - Regular glass is adaptive. Small pieces (controls, toolbars, tab bars) flip between light
 *   and dark glass with what is behind them, and so do the symbols and text on them. Large
 *   pieces (panels, menus, sidebars) never flip. Fine detail behind a surface softens its
 *   color and deepens its shadow to keep labels legible.
 * - Clear glass has no adaptive look of its own: it stays transparent and needs a dimming layer
 *   between it and bright content for what is on it (bright, bold symbols and text) to read.
 *   That layer is black, up to 35% over bright content and none over dark content, applied by the glass itself, in proportion to how bright the content is.
 *
 * Adapting is meant to be noticed rarely. Content scrolling under glass changes every reading,
 * so the glass acts only on a reading that would change it visibly (a step of its dimming or
 * frost, or a tone it should take), eases into it, and takes a new tone only once the content has
 * called for it for a moment: scrolling past a bright line doesn't flip the labels and back.
 *
 * Everything is pure: a state goes in with the time step, the next state comes out.
 */

/** A backdrop reading without its surface id (see `BackdropReading`). */
export type BackdropLevels = Omit<BackdropReading, "id">;

export interface AdaptState {
  /** The readings acted on, or null before the first. */
  readonly target: BackdropLevels | null;
  /** The latest readings, averaged for clear glass (see `hear`). */
  readonly heard: BackdropLevels | null;
  /** What the glass shows now: eases toward `target`. */
  readonly shown: BackdropLevels | null;
  /** The resolved tone: dark glass (light labels) or light glass (dark labels). */
  readonly tone: Appearance;
  /** 0 = light glass, 1 = dark glass; eases toward `tone` (the flip's crossfade). */
  readonly mix: number;
  /**
   * 0 = dark labels (the "light" tone), 1 = light labels; eases toward `tone`. Clear glass's
   * dimming layer, which only light labels need, fades with it.
   */
  readonly labels: number;
  /** The tone the content calls for when it isn't `tone`, and for how long it has, seconds. */
  readonly pending: Appearance | null;
  readonly pendingFor: number;
}

export interface AdaptInput {
  readonly kind: MaterialKind;
  /** The appearance the surface would have without adapting (the scene's or its own). */
  readonly appearance: Appearance;
  /** Whether the surface may flip (regular, small, not floating, appearance not pinned). */
  readonly flips: boolean;
  /** The tone a strong tint calls for (`tintTone`), which no backdrop overrides. */
  readonly tintTone?: Appearance | null;
}

/** A tint at least this opaque decides its labels' tone. */
export const STRONG_TINT = 0.45;

/**
 * The tone a strong tint calls for, whatever is behind the glass: light labels (the "dark"
 * tone) on a dark or saturated tint, dark labels on a pale one. Null for a faint tint, or a
 * midtone one either label reads on.
 */
export function tintTone(tint: Rgba | null): Appearance | null {
  if (!tint || tint[3] < STRONG_TINT) return null;
  const luma = 0.2126 * tint[0] + 0.7152 * tint[1] + 0.0722 * tint[2];
  if (luma < 0.52) return "dark";
  if (luma > 0.78) return "light";
  return null;
}

/**
 * When small regular glass flips: each appearance has a band of mean luma. Below the band the glass is dark, above it light, inside
 * it keeps what it was. Both bands favor the scene's appearance on midtones.
 */
export const HYSTERESIS: Readonly<Record<Appearance, readonly [low: number, high: number]>> = {
  light: [0.34, 0.48],
  dark: [0.46, 0.63],
};
/** The dimming layer for clear glass over bright content. */
export const CLEAR_DIM = 0.35;
/**
 * Extra dimming for clear glass over busy content (text, fine detail) with bright parts: its
 * bright strokes compete with the bright labels whatever the mean. Up to 0.6 in all.
 */
export const CLEAR_BUSY_DIM = 0.25;
/** Frost (Gaussian sigma, CSS px) clear glass takes over dense text. */
export const CLEAR_DETAIL_FROST = 3;
/** Regular glass's shadow: how much stronger over text, how much lighter over flat light. */
export const SHADOW_OVER_TEXT = 1.5;
export const SHADOW_OVER_LIGHT = 0.5;
/**
 * Seconds for readings to settle into the glass (an exponential ease with this time constant).
 * Clear glass settles slower: its dimming darkens everything seen through it, so a quick change
 * reads as a flicker.
 */
const SETTLE_S = 0.29;
const CLEAR_SETTLE_S = 0.55;
export { TONE_FADE_S } from "./tone";
/** How long content must call for a new tone before the glass and its labels take it, seconds. */
export const TONE_HOLD_S = 0.35;
/**
 * The least change clear glass acts on: of its dimming layer (about a sixth of the deepest), and
 * of its frost (Gaussian sigma, CSS px).
 */
const CLEAR_DIM_STEP = 0.06;
const CLEAR_FROST_STEP = 1;

/**
 * Glass up to this size on its shorter side counts as small (controls, toolbars, tab bars);
 * anything taller is a panel, menu or sidebar and never flips.
 */
const SMALL_SIZE = 88;

export function initialAdapt(appearance: Appearance): AdaptState {
  return {
    target: null,
    heard: null,
    shown: null,
    tone: appearance,
    mix: appearance === "dark" ? 1 : 0,
    labels: appearance === "dark" ? 1 : 0,
    pending: null,
    pendingFor: 0,
  };
}

/** Whether a regular surface of this size flips light/dark with its backdrop. */
export function isSmall(width: number, height: number, floating: boolean): boolean {
  if (floating) return false;
  return Math.min(width, height) <= SMALL_SIZE;
}

export function readingLevels(reading: BackdropReading): BackdropLevels {
  return {
    luma: reading.luma,
    contrast: reading.contrast,
    bright: reading.bright,
    detail: reading.detail,
  };
}

/**
 * The tone labels on the glass should take. A strong tint decides it outright (`tintTone`).
 * Otherwise regular glass that doesn't flip keeps its
 * appearance. Small regular glass flips with hysteresis. Clear glass carries light labels
 * (its content is meant to be bright) except over flat, light content, where dark labels read
 * without any dimming.
 */
export function resolveTone(
  input: AdaptInput,
  levels: BackdropLevels | null,
  previous: Appearance,
): Appearance {
  if (input.tintTone) return input.tintTone;
  if (!levels) return input.kind === "clear" ? clearTone(input.appearance, null) : input.appearance;
  if (input.kind === "clear") return clearTone(previous, levels);
  if (!input.flips) return input.appearance;
  const [low, high] = HYSTERESIS[input.appearance];
  if (levels.luma > high) return "light";
  if (levels.luma < low) return "dark";
  return previous;
}

function clearTone(previous: Appearance, levels: BackdropLevels | null): Appearance {
  if (!levels) return previous;
  // Flat and light: a white page, a light card. Busy or darker content gets light labels and,
  // as it brightens, the dimming layer.
  const flatLight = levels.luma > 0.7 && levels.contrast < 0.22;
  const leaveFlatLight = levels.luma < 0.6 || levels.contrast > 0.32;
  if (previous === "light") return leaveFlatLight ? "dark" : "light";
  return flatLight ? "light" : "dark";
}

/**
 * Whether a new backdrop reading differs enough from the current one to act on. Below this the
 * adapted glass would change by less than a visible step, so the reading is dropped and the
 * surface keeps its pixels (and partial redraws stay partial). Clear glass is judged by what it
 * would show: its dimming, its frost and its tone.
 */
export function meaningfulChange(
  input: AdaptInput,
  tone: Appearance,
  current: BackdropLevels | null,
  next: BackdropLevels,
): boolean {
  if (!current) return true;
  // Even a small change matters when it crosses a tone threshold.
  if (resolveTone(input, next, tone) !== resolveTone(input, current, tone)) return true;
  if (input.kind === "clear") {
    const now = clearLook(current);
    const then = clearLook(next);
    return (
      Math.abs(then.dim - now.dim) >= CLEAR_DIM_STEP ||
      Math.abs(then.frost - now.frost) >= CLEAR_FROST_STEP
    );
  }
  return (
    Math.abs(next.luma - current.luma) > READING_DEAD_BAND ||
    Math.abs(next.contrast - current.contrast) > READING_DEAD_BAND ||
    Math.abs(next.bright - current.bright) > READING_DEAD_BAND ||
    Math.abs(next.detail - current.detail) > READING_DEAD_BAND
  );
}

const READING_DEAD_BAND = 0.03;

/**
 * Each reading's share of what clear glass hears. Readings come a few times a second while
 * content scrolls, and text passing under small glass makes each one wobble; averaging them keeps
 * the wobble from reaching the glass.
 */
const CLEAR_READING_SHARE = 0.45;

/** Take in a reading from the worker: what the surface hears (see `heard`). */
export function hear(state: AdaptState, input: AdaptInput, reading: BackdropLevels): AdaptState {
  const share = input.kind === "clear" ? CLEAR_READING_SHARE : 1;
  if (!state.heard || share >= 1) return { ...state, heard: reading };
  const from = state.heard;
  return {
    ...state,
    heard: {
      luma: from.luma + (reading.luma - from.luma) * share,
      contrast: from.contrast + (reading.contrast - from.contrast) * share,
      bright: from.bright + (reading.bright - from.bright) * share,
      detail: from.detail + (reading.detail - from.detail) * share,
    },
  };
}

/**
 * Act on what a surface (or the group it adapts with) hears, when it would visibly change the
 * glass (see `meaningfulChange`). Returns the next state and whether it changed.
 */
export function settle(
  state: AdaptState,
  input: AdaptInput,
  levels: BackdropLevels,
): { state: AdaptState; changed: boolean } {
  if (!meaningfulChange(input, state.tone, state.target, levels)) return { state, changed: false };
  return { state: { ...state, target: levels }, changed: true };
}

/** Levels averaged by weight (a surface's area): what a group of glass hears as one. */
export function combineLevels(
  parts: readonly { readonly levels: BackdropLevels; readonly weight: number }[],
): BackdropLevels | null {
  let total = 0;
  let luma = 0;
  let contrast = 0;
  let bright = 0;
  let detail = 0;
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]!;
    const weight = part.weight;
    if (!(weight > 0)) continue;
    total += weight;
    const levels = part.levels;
    luma += levels.luma * weight;
    contrast += levels.contrast * weight;
    bright += levels.bright * weight;
    detail += levels.detail * weight;
  }
  if (total <= 0) return null;
  const inv = 1 / total;
  return {
    luma: luma * inv,
    contrast: contrast * inv,
    bright: bright * inv,
    detail: detail * inv,
  };
}

/** Fine detail (running text): 0 over flat color and photos, 1 over dense text. */
const busyOf = (levels: BackdropLevels) => smoothstep(0.1, 0.4, levels.detail);

/**
 * Clear glass's dimming layer and frost over these levels, with light labels (dark labels, over
 * flat light content, need no layer).
 */
function clearLook(levels: BackdropLevels): { dim: number; frost: number } {
  const busy = busyOf(levels);
  // Brightness counts the bright share twice, so white text on black (a dark mean, bright
  // strokes) is dimmed too; busy content with bright strokes, which compete with the bright
  // labels, gets a deeper layer.
  const brightness = Math.max(levels.luma, 2 * levels.bright);
  const dim =
    CLEAR_DIM * smoothstep(0.3, 0.75, brightness) +
    CLEAR_BUSY_DIM * busy * smoothstep(0.03, 0.2, levels.bright);
  return { dim, frost: CLEAR_DETAIL_FROST * busy };
}

/** Advance one frame of `dt` seconds. Returns the next state and whether it is still moving. */
export function stepAdapt(
  state: AdaptState,
  input: AdaptInput,
  dt: number,
  reducedMotion: boolean,
): { state: AdaptState; moving: boolean } {
  const seconds = Math.max(0, Math.min(dt, 0.1));
  const target = state.target;
  let shown = state.shown;
  let moving = false;
  if (target) {
    if (!shown || reducedMotion) shown = target;
    else if (shown !== target) {
      const k = 1 - Math.exp(-seconds / (input.kind === "clear" ? CLEAR_SETTLE_S : SETTLE_S));
      const luma = shown.luma + (target.luma - shown.luma) * k;
      const contrast = shown.contrast + (target.contrast - shown.contrast) * k;
      const bright = shown.bright + (target.bright - shown.bright) * k;
      const detail = shown.detail + (target.detail - shown.detail) * k;
      if (
        Math.abs(luma - target.luma) > 0.004 ||
        Math.abs(contrast - target.contrast) > 0.004 ||
        Math.abs(bright - target.bright) > 0.004 ||
        Math.abs(detail - target.detail) > 0.004
      ) {
        shown = { luma, contrast, bright, detail };
        moving = true;
      } else shown = target;
    }
  }
  // Decide on the target (the decision shouldn't lag the reading more than the hold), show it
  // with the crossfade. The first reading decides at once: the glass has shown nothing yet.
  const wanted = resolveTone(input, target ?? shown, state.tone);
  let tone = state.tone;
  let pending: Appearance | null = null;
  let pendingFor = 0;
  if (wanted !== state.tone) {
    pendingFor = (state.pending === wanted ? state.pendingFor : 0) + seconds;
    if (!state.shown || input.tintTone || pendingFor >= TONE_HOLD_S) {
      tone = wanted;
      pendingFor = 0;
    } else {
      pending = wanted;
      moving = true;
    }
  }
  // Clear glass's tone only picks label colors; the glass itself doesn't change.
  const glassTone = input.kind === "clear" || !input.flips ? input.appearance : tone;
  const want = glassTone === "dark" ? 1 : 0;
  const step = seconds / TONE_FADE_S;
  const toward = (from: number, to: number) =>
    to > from ? Math.min(to, from + step) : Math.max(to, from - step);
  let mix = state.mix;
  if (reducedMotion || !input.flips || !state.shown) mix = want;
  else if (mix !== want) {
    mix = toward(mix, want);
    if (mix !== want) moving = true;
  }
  // The first decision shows at once: there was nothing to fade from.
  const wantLabels = tone === "dark" ? 1 : 0;
  let labels = state.labels;
  if (reducedMotion || !state.shown) labels = wantLabels;
  else if (labels !== wantLabels) {
    labels = toward(labels, wantLabels);
    if (labels !== wantLabels) moving = true;
  }
  // A settled surface steps every frame without changing: it keeps its state as it is.
  const same =
    shown === state.shown &&
    tone === state.tone &&
    mix === state.mix &&
    labels === state.labels &&
    pending === state.pending &&
    pendingFor === state.pendingFor;
  if (same) return { state, moving };
  return { state: { ...state, target, shown, tone, mix, labels, pending, pendingFor }, moving };
}

/** Cross-fade two materials resolved for light and dark glass: `mix` 0 is `light`. */
export function mixMaterials(light: Material, dark: Material, mix: number): Material {
  if (mix <= 0) return light;
  if (mix >= 1) return dark;
  // Ease in and out, so the flip doesn't start or stop abruptly.
  const t = mix * mix * (3 - 2 * mix);
  const lerp = (a: number, b: number) => a + (b - a) * t;
  const shadow =
    light.shadow && dark.shadow
      ? {
          x: lerp(light.shadow.x, dark.shadow.x),
          y: lerp(light.shadow.y, dark.shadow.y),
          blur: lerp(light.shadow.blur, dark.shadow.blur),
          spread: lerp(light.shadow.spread, dark.shadow.spread),
          color: [0, 0, 0, lerp(light.shadow.color[3], dark.shadow.color[3])] as const,
        }
      : t < 0.5
        ? light.shadow
        : dark.shadow;
  return {
    ...(t < 0.5 ? light : dark),
    frost: lerp(light.frost, dark.frost),
    bezel: lerp(light.bezel, dark.bezel),
    pull: lerp(light.pull, dark.pull),
    falloff: lerp(light.falloff, dark.falloff),
    sharp: lerp(light.sharp, dark.sharp),
    rimSharp: lerp(light.rimSharp, dark.rimSharp),
    lift: lerp(light.lift, dark.lift),
    gain: lerp(light.gain, dark.gain),
    curve: lerp(light.curve, dark.curve),
    saturation: lerp(light.saturation, dark.saturation),
    shine: lerp(light.shine, dark.shine),
    sheen: lerp(light.sheen, dark.sheen),
    hairline: lerp(light.hairline, dark.hairline),
    hairlineCap: lerp(light.hairlineCap, dark.hairlineCap),
    dim: lerp(light.dim, dark.dim),
    shadow,
  };
}

/**
 * Clear glass dims bright content. Regular glass preserves local color over photos and
 * quiets the backdrop behind labels over text.
 */
export function adaptMaterial(
  material: Material,
  levels: BackdropLevels | null,
  tone: Appearance,
  /** How far the labels are light (see `AdaptState.labels`); the tone's by default. */
  labels: number = tone === "dark" ? 1 : 0,
): Material {
  if (!levels) return material;
  // Fine detail (running text) is what makes glass hard to read through.
  const busy = busyOf(levels);
  const shadow = material.shadow;
  if (material.kind === "clear") {
    // Clear glass over text diffuses it a little, so letters behind don't read as letters next
    // to the labels; bright content needs the dimming layer, dark content doesn't.
    const look = clearLook(levels);
    const frost = Math.max(material.frost, frostSteps(look.frost));
    // Dark labels over flat light content (the "light" tone) need no dimming layer: it fades
    // with the labels, eased in and out like the glass's own flip.
    const fade = labels * labels * (3 - 2 * labels);
    const dim = quantize128(look.dim * fade);
    const nextShadow = shadow
      ? { ...shadow, color: [0, 0, 0, quantize128(shadow.color[3])] as const }
      : null;
    return { ...material, frost, dim, shadow: nextShadow };
  }
  // Keep the frost cache shared. Compress the face toward the label's opposite pole over
  // dense strokes, in small steps so settling readings don't redraw an otherwise still bar.
  const veil = Math.round(busy * 12) / 64;
  const dim = quantize128(material.dim);
  let nextShadow: Material["shadow"] = null;
  if (shadow) {
    // Regular glass: a stronger shadow over text, a lighter one over a flat light background.
    const flatLight = levels.luma * (1 - busy) * (1 - smoothstep(0.1, 0.4, levels.contrast));
    const scale =
      (1 + SHADOW_OVER_TEXT * busy) * (1 - SHADOW_OVER_LIGHT * smoothstep(0.6, 0.95, flatLight));
    nextShadow = {
      ...shadow,
      color: [0, 0, 0, quantize128(Math.min(1, shadow.color[3] * scale))],
    };
  }
  if (veil === 0) {
    return { ...material, dim, shadow: nextShadow };
  }
  const keep = 1 - veil;
  return {
    ...material,
    lift: material.lift * keep + (1 - labels) * veil,
    gain: material.gain * keep,
    curve: material.curve * keep,
    saturation: material.saturation * keep,
    dim,
    shadow: nextShadow,
  };
}

/**
 * Adapted values change a little with every reading; rounding them keeps a surface from being
 * redrawn (and re-presented) for changes nobody can see.
 */
function quantize128(x: number): number {
  return Math.round(x * 128) / 128;
}

/**
 * Frost from adapting moves in steps of 1.5 px: each sigma is a frost computed and cached of
 * its own, so a reading easing in shouldn't visit every half pixel on its way.
 */
function frostSteps(sigma: number): number {
  return Math.round(sigma / 1.5) * 1.5;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}
