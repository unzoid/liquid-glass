import { useEffect, useMemo, useRef, useState } from "react";
import type { ComponentPropsWithRef, CSSProperties, KeyboardEvent, PointerEvent } from "react";
import { createSpring, springSet, springTo, stepSpring } from "../core/spring";
import { rubberBand } from "../core/rubber-band";
import type { Appearance } from "../protocol";
import { forecastSprings, lookAhead } from "../scene/ios/forecast";
import {
  capturePointer,
  glideStyle,
  prefersReducedMotion,
  useDragPad,
  useGlassEngine,
  useGlassScene,
  useGlassSurface,
  useIsomorphicLayoutEffect,
  useSurfaceMotion,
} from "./hooks";

/**
 * A wheel position: hue angle in degrees, saturation (radius) and value, 0..1. The wheel shows
 * every color at full value and picks at full value; a darker color given to the picker places
 * the knob by its hue and saturation.
 */
interface Hsv {
  h: number;
  s: number;
  v: number;
}

// HSV ramps each channel linearly across its 60° sector, which leaves a crease at every primary
// and secondary: bright spokes at yellow, cyan and magenta. The wheel eases each ramp instead,
// so hues blend without creases and every primary and secondary stays where HSV puts it.
const ease = (t: number) => t * t * (3 - 2 * t);
const unease = (y: number) => 0.5 - Math.sin(Math.asin(1 - 2 * y) / 3);
const clamp01 = (n: number) => Math.max(0, Math.min(1, n));
const wrap = (h: number) => ((h % 360) + 360) % 360;

function wheelRgb(h: number, s: number, v: number): [number, number, number] {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return v - v * s * ease(Math.max(0, Math.min(k, 4 - k, 1)));
  };
  return [f(5), f(3), f(1)];
}

const hexPattern = /^#?([\da-f]{6})$/i;

function hexToHsv(hex: string): Hsv | undefined {
  const match = hexPattern.exec(hex);
  if (!match?.[1]) return undefined;
  const n = Number.parseInt(match[1], 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let sector = 0;
  if (d) {
    if (max === r) sector = ((g - b) / d + 6) % 6;
    else if (max === g) sector = (b - r) / d + 2;
    else sector = (r - g) / d + 4;
  }
  const whole = Math.floor(sector);
  return { h: (whole + unease(sector - whole)) * 60, s: max ? d / max : 0, v: max };
}

function hsvToHex({ h, s, v }: Hsv): string {
  return `#${wheelRgb(h, s, v)
    .map((c) =>
      Math.round(c * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

/**
 * The wheel's pixels, drawn once per size: a gradient can't draw it (its stops crease and band
 * in eight bits). Dithered below one step so the soft blends don't band either.
 */
const WHEEL_CACHE_LIMIT = 16;
const wheels = new Map<number, Promise<string>>();
function wheelImage(pixels: number): Promise<string> {
  let image = wheels.get(pixels);
  if (image) return image;
  if (wheels.size >= WHEEL_CACHE_LIMIT) {
    const oldest = wheels.entries().next().value;
    if (oldest) {
      wheels.delete(oldest[0]);
      oldest[1].then(
        (url) => URL.revokeObjectURL(url),
        () => undefined,
      );
    }
  }
  image = new Promise<string>((resolve, reject) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = pixels;
    const context = canvas.getContext("2d");
    if (!context) return reject(new Error("Canvas 2D is unavailable."));
    const data = context.createImageData(pixels, pixels);
    const radius = pixels / 2;
    let seed = 1;
    const out = data.data;
    const radToDeg = 180 / Math.PI;
    for (let y = 0; y < pixels; y += 1) {
      const dy = y + 0.5 - radius;
      const row = y * pixels;
      for (let x = 0; x < pixels; x += 1) {
        const dx = x + 0.5 - radius;
        const distance = Math.hypot(dx, dy);
        const coverage = clamp01(radius - distance + 0.5);
        if (!coverage) continue;
        const h60 = wrap(Math.atan2(dy, dx) * radToDeg) / 60;
        const sat = distance < radius ? distance / radius : 1;
        const k5 = (5 + h60) % 6;
        const k3 = (3 + h60) % 6;
        const k1 = (1 + h60) % 6;
        const r = 1 - sat * ease(Math.max(0, Math.min(k5, 4 - k5, 1)));
        const g = 1 - sat * ease(Math.max(0, Math.min(k3, 4 - k3, 1)));
        const b = 1 - sat * ease(Math.max(0, Math.min(k1, 4 - k1, 1)));
        const i = (row + x) * 4;
        seed = (seed * 16807) % 2147483647;
        out[i] = r * 255 + (seed / 2147483647 - 0.5);
        seed = (seed * 16807) % 2147483647;
        out[i + 1] = g * 255 + (seed / 2147483647 - 0.5);
        seed = (seed * 16807) % 2147483647;
        out[i + 2] = b * 255 + (seed / 2147483647 - 0.5);
        out[i + 3] = coverage * 255;
      }
    }
    context.putImageData(data, 0, 0);
    canvas.toBlob((blob) =>
      blob ? resolve(URL.createObjectURL(blob)) : reject(new Error("Wheel encoding failed.")),
    );
  });
  image.catch(() => wheels.delete(pixels));
  wheels.set(pixels, image);
  return image;
}

/** The lens over the knob: its size at rest (the knob) and lifted, px. */
const KNOB = 14;
const LENS = 60;
const PULL_LIMIT = 12;
/** A finger hides the lens's middle, so under one it lifts a little higher. */
const TOUCH_GROWTH = 1.1;
/** The lift: a quick, slightly bouncy rise and a smooth fall. */
const RISE = { dampingRatio: 0.62, response: 0.3 };
const FALL = { dampingRatio: 1, response: 0.22 };

export interface GlassColorPickerProps extends Omit<
  ComponentPropsWithRef<"div">,
  "onChange" | "defaultValue" | "children"
> {
  /** A six-digit hex color, such as "#34c759". */
  value?: string;
  defaultValue?: string;
  /** Called as the color changes, with a lowercase six-digit hex color. */
  onValueChange?: (value: string) => void;
  /** Called when a drag or key press ends. */
  onValueCommit?: (value: string) => void;
  /** The wheel's diameter, px. Default: 240. */
  size?: number;
  /** Submit the hex value with a form under this name. */
  name?: string;
  disabled?: boolean;
  /** Light or dark glass whatever the scene's appearance. Default: the scene's. */
  appearance?: Appearance;
  /** Highlights on the lens that follow the pointer. Default: the scene's. */
  specular?: boolean;
}

/**
 * A hue and saturation wheel. A small knob of the chosen color marks it; pressing the wheel lifts
 * the knob into a clear glass lens that follows the pointer, a point at its middle on the exact
 * color, so the colors around it show bent at its rim. Keyboard: left and right turn the hue, up
 * and down change the saturation (Shift for steps of 10).
 */
export function GlassColorPicker({
  value,
  defaultValue = "#007aff",
  onValueChange,
  onValueCommit,
  size = 240,
  name,
  disabled = false,
  appearance,
  specular,
  "aria-label": label = "Color",
  style,
  ref,
  ...props
}: GlassColorPickerProps) {
  const engine = useGlassEngine();
  const scene = useGlassScene();
  // Hue and saturation survive a black or gray color, which has neither.
  const [hsv, setHsv] = useState<Hsv>(
    () => hexToHsv(value ?? defaultValue) ?? { h: 211, s: 1, v: 1 },
  );
  const current = hsvToHex(hsv);
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    setSeen(value);
    const next = value === undefined ? undefined : hexToHsv(value);
    if (next && hsvToHex(next) !== current)
      setHsv({ h: next.s && next.v ? next.h : hsv.h, s: next.v ? next.s : hsv.s, v: next.v });
  }
  const latest = useRef(hsv);
  useIsomorphicLayoutEffect(() => {
    latest.current = hsv;
  }, [hsv]);
  const [pressed, setPressed] = useState<"pointer" | "touch" | "key" | null>(null);
  const [image, setImage] = useState<string>();

  // The glass: the wheel's overlay is a surface with no body, only the lens over the knob.
  const {
    ref: surfaceRef,
    surface,
    element,
  } = useGlassSurface({
    body: false,
    material: "clear",
    appearance,
    specular,
    lensHeight: LENS * TOUCH_GROWTH,
    overhang: (LENS * TOUCH_GROWTH) / 2 + PULL_LIMIT + 4,
    radius: undefined,
    smoothing: undefined,
    tint: undefined,
    labelsInGlass: undefined,
    bleed: undefined,
    floating: undefined,
  });

  useEffect(() => {
    let live = true;
    const density = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    wheelImage(Math.round(size * density)).then(
      (url) => live && setImage(url),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [size]);

  // The lift springs between the knob (0) and the lens (1, or a little more under a finger).
  const lift = useRef(createSpring());
  const pull = useRef(createSpring());
  const pointer = useRef<number | null>(null);
  const pointerBox = useRef<{ left: number; top: number; width: number } | null>(null);
  const applied = useRef<{
    transform: string | undefined;
    knobOpacity: string;
    pointOpacity: string;
  }>({ transform: undefined, knobOpacity: "", pointOpacity: "" });
  const target = pressed === null ? 0 : pressed === "touch" ? TOUCH_GROWTH : 1;
  const knob = useRef<HTMLSpanElement | null>(null);
  const point = useRef<HTMLSpanElement | null>(null);
  const wake = useSurfaceMotion(
    surface,
    "lens",
    (_now, dt) => {
      const state = lift.current;
      const edge = pull.current;
      if (prefersReducedMotion()) {
        springSet(state, target);
        springSet(edge, 0);
      } else {
        if (state.target !== target) springTo(state, target, target ? RISE : FALL);
        if (!target && edge.target !== 0) springTo(edge, 0, RISE);
      }
      const lifting = stepSpring(state, dt);
      const moving = stepSpring(edge, dt) || lifting;
      const p = Math.max(0, state.value);
      const shown = Math.min(1, p);
      const radians = (latest.current.h * Math.PI) / 180;
      const cx = size / 2 + Math.cos(radians) * latest.current.s * (size / 2);
      const cy = size / 2 + Math.sin(radians) * latest.current.s * (size / 2);
      const transform = scene?.controllers ? `translate3d(${cx}px,${cy}px,0)` : undefined;
      const ahead =
        scene?.controllers && lifting
          ? lookAhead(`${target}:${transform}`, () =>
              forecastSprings([state], () => Math.min(1, Math.max(0, state.value))),
            )
          : undefined;
      const knobOpacity = String(1 - Math.min(1, shown * 3));
      const pointOpacity = String(Math.min(1, Math.max(0, shown * 2 - 1)));
      if (
        knob.current &&
        (ahead ||
          transform !== applied.current.transform ||
          knobOpacity !== applied.current.knobOpacity)
      ) {
        applied.current.knobOpacity = knobOpacity;
        glideStyle(
          scene,
          knob.current,
          { transform, opacity: knobOpacity },
          ahead?.plan((f) => ({
            transform,
            opacity: String(1 - Math.min(1, f.value * 3)),
          })),
        );
      }
      if (
        point.current &&
        (ahead ||
          transform !== applied.current.transform ||
          pointOpacity !== applied.current.pointOpacity)
      ) {
        applied.current.pointOpacity = pointOpacity;
        glideStyle(
          scene,
          point.current,
          { transform, opacity: pointOpacity },
          ahead?.plan((f) => ({
            transform,
            opacity: String(Math.min(1, Math.max(0, f.value * 2 - 1))),
          })),
        );
      }
      applied.current.transform = transform;
      if (p < 0.004 || !engine) return { shapes: [], moving };
      const d = KNOB + (LENS - KNOB) * p;
      // The sampled color remains at the rim. Only the glass yields past it.
      const distance = pull.current.value * shown;
      const dx = Math.cos(radians) * distance;
      const dy = Math.sin(radians) * distance;
      const width = d + Math.abs(dx);
      const height = d + Math.abs(dy);
      const rect = { x: cx + (dx - width) / 2, y: cy + (dy - height) / 2, width, height };
      const r = Math.min(width, height) / 2;
      return {
        shapes: [
          {
            role: "thumb",
            rect,
            radii: [r, r, r, r],
            lift: shown,
            magnify: 1,
            alpha: Math.min(1, p * 4),
            merge: 0,
            tint: null,
            light: 0,
          },
        ],
        moving,
      };
    },
    "still",
  );

  useIsomorphicLayoutEffect(() => {
    if (!disabled) return;
    pointer.current = null;
    pointerBox.current = null;
    setPressed(null);
  }, [disabled]);

  // The lens's motion rests once it settles: a press, a release or a new color wakes it.
  useIsomorphicLayoutEffect(() => {
    wake();
  }, [wake, target, hsv.h, hsv.s]);

  const change = (next: Hsv) => {
    const prev = latest.current;
    if (next.h === prev.h && next.s === prev.s && next.v === prev.v) return;
    const before = hsvToHex(prev);
    latest.current = next;
    setHsv(next);
    const hex = hsvToHex(next);
    if (hex !== before) onValueChange?.(hex);
  };
  const commit = () => onValueCommit?.(hsvToHex(latest.current));
  const pick = ({ x, y }: { x: number; y: number }) => {
    if (disabled || size <= 0) return;
    const half = size / 2;
    const dx = x - half;
    const dy = y - half;
    const dist = Math.hypot(dx, dy);
    const beyond = Math.max(0, dist - half);
    springTo(pull.current, rubberBand(beyond, PULL_LIMIT), RISE);
    wake();
    change({
      h: wrap((Math.atan2(dy, dx) * 180) / Math.PI),
      s: clamp01(dist / half),
      v: 1,
    });
  };
  const pickPointer = (event: PointerEvent<HTMLElement>, refresh = false) => {
    let box = refresh ? null : pointerBox.current;
    if (!box) {
      const rect = event.currentTarget.getBoundingClientRect();
      if (!rect.width) return;
      box = { left: rect.left, top: rect.top, width: rect.width };
      pointerBox.current = box;
    }
    pick({
      x: ((event.clientX - box.left) * size) / box.width,
      y: ((event.clientY - box.top) * size) / box.width,
    });
  };
  const padded = useDragPad(
    scene,
    element,
    {
      down(at) {
        if (disabled || pointer.current !== null || !element) return false;
        element.focus({ preventScroll: true, focusVisible: false });
        setPressed("touch");
        pick(at);
        return true;
      },
      move: pick,
      up(accepted) {
        setPressed(null);
        if (accepted) commit();
      },
    },
    !disabled,
  );
  const release = (event: PointerEvent<HTMLElement>) => {
    if (pointer.current !== event.pointerId) return;
    pointer.current = null;
    pointerBox.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    setPressed(null);
    commit();
  };
  const key = (event: KeyboardEvent<HTMLElement>) => {
    const step = event.shiftKey ? 10 : 1;
    const { h, s } = latest.current;
    const next =
      event.key === "ArrowRight"
        ? { h: wrap(h + step), s, v: 1 }
        : event.key === "ArrowLeft"
          ? { h: wrap(h - step), s, v: 1 }
          : event.key === "ArrowUp"
            ? { h, s: clamp01(s + step / 100), v: 1 }
            : event.key === "ArrowDown"
              ? { h, s: clamp01(s - step / 100), v: 1 }
              : undefined;
    if (!next) return;
    event.preventDefault();
    if (pressed === null) setPressed("key");
    change(next);
  };

  const radians = (hsv.h * Math.PI) / 180;
  const at: CSSProperties = scene?.controllers
    ? { left: 0, top: 0 }
    : {
        left: `${50 + Math.cos(radians) * hsv.s * 50}%`,
        top: `${50 + Math.sin(radians) * hsv.s * 50}%`,
      };
  const wheelBackground = useMemo<CSSProperties>(
    () => (image ? { backgroundImage: `url("${image}")`, backgroundSize: "100% 100%" } : {}),
    [image],
  );

  return (
    <div
      {...props}
      ref={ref}
      data-lg-color-picker=""
      data-disabled={disabled || undefined}
      style={
        { ...style, "--lg-color-wheel-size": `${size}px`, "--lg-color": current } as CSSProperties
      }
    >
      <div data-lg-color-wheel-colors="" aria-hidden="true" style={wheelBackground} />
      <div
        ref={surfaceRef}
        data-lg-color-wheel=""
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={label}
        aria-roledescription="color wheel"
        aria-valuemin={0}
        aria-valuemax={360}
        aria-valuenow={Math.round(hsv.h)}
        aria-valuetext={`${current}, hue ${Math.round(hsv.h)} degrees, saturation ${Math.round(hsv.s * 100)} percent`}
        aria-disabled={disabled || undefined}
        onPointerDown={(event) => {
          if (disabled || event.button !== 0 || pointer.current !== null) return;
          if (padded && event.pointerType === "touch") return;
          pointer.current = event.pointerId;
          event.preventDefault();
          // Focused for the keys, without the keyboard's focus ring.
          event.currentTarget.focus({ preventScroll: true, focusVisible: false });
          capturePointer(event.currentTarget, event.pointerId);
          setPressed(event.pointerType === "touch" ? "touch" : "pointer");
          pickPointer(event, true);
        }}
        onPointerMove={(event) => {
          if (!disabled && pointer.current === event.pointerId) pickPointer(event);
        }}
        onPointerUp={release}
        onPointerCancel={release}
        onLostPointerCapture={release}
        onKeyDown={disabled ? undefined : key}
        onKeyUp={() => {
          if (pressed !== "key") return;
          setPressed(null);
          commit();
        }}
        onBlur={() => {
          if (pressed === "key") setPressed(null);
        }}
      >
        <span ref={knob} data-lg-color-knob="" style={at} aria-hidden="true" />
        <span ref={point} data-lg-color-point="" style={{ ...at, opacity: 0 }} aria-hidden="true" />
      </div>
      {name !== undefined && (
        <input type="hidden" name={name} value={current} disabled={disabled} />
      )}
    </div>
  );
}
