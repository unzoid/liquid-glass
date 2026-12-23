import { useRef, useState, type ComponentPropsWithRef, type PointerEvent } from "react";
import { GlassSurface, type GlassSurfaceOwnProps } from "./surface";
import {
  capturePointer,
  chain,
  rectIn,
  useControllable,
  useDragPad,
  useGlassScene,
  useIsomorphicLayoutEffect,
  useMergedRef,
} from "./hooks";

export interface GlassPageControlProps
  extends
    Omit<ComponentPropsWithRef<"div">, "role" | "defaultValue" | "onChange" | "children">,
    Pick<GlassSurfaceOwnProps, "appearance" | "material" | "tint" | "adaptive"> {
  /** Total number of pages. */
  count: number;
  /** Current page, starting at zero. */
  value?: number;
  /** Initial page, starting at zero. Default: 0. */
  defaultValue?: number;
  /** Receives the zero-based page index during scrubbing. */
  onValueChange?: (value: number) => void;
  /** Largest number of dots shown at once, with a minimum of three. Default: 10. */
  maxVisible?: number;
  /** Hide the control when there is only one page. Default: false. */
  hidesForSinglePage?: boolean;
  disabled?: boolean;
}

const integer = (n: number) => (Number.isFinite(n) ? Math.trunc(n) : 0);

export function GlassPageControl({
  count,
  value,
  defaultValue = 0,
  onValueChange,
  maxVisible = 10,
  hidesForSinglePage = false,
  disabled = false,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onLostPointerCapture,
  onKeyDown,
  ref,
  ...props
}: GlassPageControlProps) {
  const [raw, setPage] = useControllable(value, defaultValue, onValueChange);
  const scene = useGlassScene();
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const mergedRef = useMergedRef<HTMLDivElement>(ref, setHost);
  const lastTap = useRef<{ x: number; time: number; direction: number } | null>(null);
  const drag = useRef<{
    touch: boolean;
    timer: number | null;
    origin: number;
    page: number;
    active: boolean;
    moved: boolean;
    samples: { x: number; time: number }[];
    id: number | null;
    start: number;
    first: number;
    pitch: number;
    rtl: boolean;
  } | null>(null);
  const total = Math.max(0, integer(count));
  const visible = Math.min(total, Math.max(3, integer(maxVisible)));
  const clamp = (i: number) => Math.max(0, Math.min(total - 1, integer(i)));
  const page = clamp(raw);
  const first = Math.min(total - visible, Math.max(0, page - Math.floor(visible / 2)));
  const scrub = (x: number, id: number | null, down = false) => {
    const d = drag.current;
    if (!d || disabled || id !== d.id) return;
    if (d.touch) {
      if (!d.active) return;
      const time = performance.now();
      d.samples.push({ x, time });
      while (d.samples.length > 20 || time - d.samples[0]!.time > 120) d.samples.shift();
      if (!d.moved && Math.abs(x - d.origin) <= 16) return;
      d.moved = true;
    }
    const offset = (x - (d.touch ? d.origin : d.start)) * (d.rtl ? -1 : 1);
    const delta = Math.round(offset / d.pitch);
    // Tapping the end padding selects the nearest visible dot. A captured
    // drag may continue past either end to reach pages outside the window.
    const index = down ? Math.min(visible - 1, Math.max(0, delta)) : delta;
    setPage(clamp(d.first + index));
  };
  const begin = (x: number, id: number | null, touch = false) => {
    const dots = host?.querySelector("[data-lg-dots]");
    if (!host || !dots || disabled || drag.current || !visible) return false;
    // Pad positions are local CSS pixels, pointer positions are viewport pixels.
    const row = id === null ? rectIn(dots, host) : dots.getBoundingClientRect();
    const rtl = getComputedStyle(host).direction === "rtl";
    const pitch = row.width / visible || 15.5;
    const firstCenter = row.x + (rtl ? row.width - pitch / 2 : pitch / 2);
    drag.current = {
      id,
      touch,
      origin: x,
      page,
      active: !touch,
      moved: false,
      samples: [],
      start: touch ? firstCenter + (rtl ? -1 : 1) * (page - first) * pitch : firstCenter,
      first: touch ? page : first,
      pitch,
      rtl,
      timer: touch
        ? window.setTimeout(() => {
            const d = drag.current;
            if (!d || d.id !== id) return;
            d.active = true;
            lastTap.current = null;
            d.samples.push({ x, time: performance.now() });
            host.setAttribute("data-lg-scrubbing", "");
          }, 150)
        : null,
    };
    if (!touch) scrub(x, id, true);
    return true;
  };
  const end = (commit: boolean) => {
    const d = drag.current;
    if (!d) return;
    if (d.timer !== null) window.clearTimeout(d.timer);
    host?.removeAttribute("data-lg-scrubbing");
    drag.current = null;
    if (!commit || !d.touch || disabled) return;
    const sign = d.rtl ? -1 : 1;
    const now = performance.now();
    if (d.active) {
      const firstSample = d.samples[0];
      const last = d.samples.at(-1);
      if (firstSample && last && last.time > firstSample.time && now - last.time < 120) {
        const speed = (sign * (last.x - firstSample.x) * 1000) / (last.time - firstSample.time);
        if (Math.abs(speed) > 800) setPage(speed > 0 ? total - 1 : 0);
      }
      return;
    }
    if (total === 2) {
      setPage(1 - d.page);
      return;
    }
    const prior = lastTap.current;
    const repeat = prior && now - prior.time < 750 && Math.abs(d.origin - prior.x) <= 8;
    const direction = repeat
      ? prior.direction
      : Math.abs(d.origin - d.start) <= 3.75
        ? 0
        : Math.sign(d.origin - d.start) * sign;
    lastTap.current = { x: d.origin, time: now, direction };
    if (direction) setPage(clamp(d.page + direction));
  };
  const padded = useDragPad(
    scene,
    host,
    {
      down: ({ x }) => begin(x, null, true),
      move: ({ x }) => scrub(x, null),
      up: end,
    },
    !disabled,
  );
  useIsomorphicLayoutEffect(() => {
    return () => {
      const d = drag.current;
      if (d?.timer != null) window.clearTimeout(d.timer);
      host?.removeAttribute("data-lg-scrubbing");
      drag.current = null;
    };
  }, [host, disabled]);
  if (!total || (total === 1 && hidesForSinglePage)) return null;
  const finish = (e: PointerEvent<HTMLDivElement>, commit = false) => {
    if (drag.current?.id === e.pointerId) end(commit);
  };
  return (
    <GlassSurface
      {...props}
      ref={mergedRef}
      radius="capsule"
      floating
      role="slider"
      aria-label={props["aria-label"] ?? "Page"}
      aria-valuemin={1}
      aria-valuemax={total}
      aria-valuenow={page + 1}
      aria-valuetext={props["aria-valuetext"] ?? `${page + 1} of ${total}`}
      aria-disabled={disabled || undefined}
      tabIndex={disabled ? -1 : (props.tabIndex ?? 0)}
      data-lg-pages=""
      onPointerDown={(e) => {
        onPointerDown?.(e);
        if (disabled || e.defaultPrevented || e.button !== 0 || drag.current) return;
        if (padded && e.pointerType === "touch") return;
        if (begin(e.clientX, e.pointerId, e.pointerType === "touch"))
          capturePointer(e.currentTarget, e.pointerId);
      }}
      onPointerMove={(e) => {
        onPointerMove?.(e);
        if (!e.defaultPrevented) scrub(e.clientX, e.pointerId);
      }}
      onPointerUp={(e) => {
        onPointerUp?.(e);
        finish(e, true);
      }}
      onPointerCancel={(e) => {
        onPointerCancel?.(e);
        finish(e);
      }}
      onLostPointerCapture={(e) => {
        onLostPointerCapture?.(e);
        finish(e);
      }}
      onKeyDown={chain((e: React.KeyboardEvent<HTMLDivElement>) => {
        if (disabled || e.defaultPrevented) return;
        let next: number;
        switch (e.key) {
          case "ArrowLeft":
            next = page - (getComputedStyle(e.currentTarget).direction === "rtl" ? -1 : 1);
            break;
          case "ArrowRight":
            next = page + (getComputedStyle(e.currentTarget).direction === "rtl" ? -1 : 1);
            break;
          case "ArrowUp":
            next = page + 1;
            break;
          case "ArrowDown":
            next = page - 1;
            break;
          case "Home":
            next = 0;
            break;
          case "End":
            next = total - 1;
            break;
          case "PageUp":
            next = page + visible;
            break;
          case "PageDown":
            next = page - visible;
            break;
          default:
            return;
        }
        e.preventDefault();
        setPage(clamp(next));
      }, onKeyDown)}
    >
      <span data-lg-dots="" aria-hidden="true">
        {Array.from({ length: visible }, (_, i) => {
          const index = first + i;
          const edge = (i === 0 && first > 0) || (i === visible - 1 && first + visible < total);
          return (
            <span
              key={index}
              data-lg-dot=""
              data-edge={edge || undefined}
              data-selected={page === index || undefined}
            />
          );
        })}
      </span>
    </GlassSurface>
  );
}
