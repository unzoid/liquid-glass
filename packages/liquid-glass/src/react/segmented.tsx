import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import type {
  ComponentPropsWithRef,
  KeyboardEvent,
  MouseEvent,
  PointerEvent,
  RefObject,
} from "react";
import type { Appearance, MaterialKind, Rect, Rgba } from "../protocol";
import type { RadiusSpec } from "../core/geometry";
import type { LensLayout, LensMachine } from "../motion/lens";
import { tabAt } from "../motion/selection";
import type { BarFold } from "./tabbar-fold";
import {
  SurfaceContext,
  capturePointer,
  chain,
  containerBasis,
  pointIn,
  pointInBasis,
  prefersReducedMotion,
  rectInBasis,
  useClickGuard,
  useControllable,
  useDragPad,
  useGlassEngine,
  useGlassScene,
  useGlassSurface,
  useIsomorphicLayoutEffect,
  useMergedRef,
  useSurfaceMotion,
  type ContainerBasis,
} from "./hooks";

interface SegmentedContext {
  readonly value: string | null;
  readonly kind: "tabs" | "radio";
  readonly disabled: boolean;
  readonly select: (value: string) => void;
  /** True (once) right after a pointer gesture chose a segment: the click that follows is ignored. */
  readonly consumeClick: () => boolean;
}

const Context = createContext<SegmentedContext | null>(null);

export interface GlassSegmentedProps extends Omit<
  ComponentPropsWithRef<"div">,
  "onChange" | "defaultValue" | "role"
> {
  value?: string | null;
  defaultValue?: string | null;
  onValueChange?: (value: string) => void;
  /** Tabs (`tablist`/`tab`) or a choice (`radiogroup`/`radio`). Default: "tabs". */
  kind?: "tabs" | "radio";
  disabled?: boolean;
  /**
   * Highlights along the rim that follow the pointer, or the device's tilt where the browser
   * reports it. Default: the scene's.
   */
  specular?: boolean;
  material?: MaterialKind;
  tint?: string | null;
  /** The bar's corners. Default: "capsule". */
  radius?: RadiusSpec;
  /** The pill's corners. Default: the bar's less the pill's inset, concentric with the bar. */
  segmentRadius?: RadiusSpec;
  /**
   * Draw labels in the glass instead of using native text and icons, so the lifted lens
   * magnifies and bends them at its rim. Default: true.
   */
  labelsInGlass?: boolean;
  bleed?: number;
  /**
   * The bar casts a floating shadow and uses the tab bar's lens motion. Default: false.
   */
  floating?: boolean;
  /** Light or dark glass whatever the scene's appearance. Default: the scene's. */
  appearance?: Appearance;
  /** With `kind="radio"`, submit the value in forms under this name. */
  name?: string;
}

const segmentSelector = "[data-lg-segment]";

function isInternalNode(node: Node): boolean {
  return (
    node instanceof HTMLElement &&
    (node.tagName === "CANVAS" ||
      node.hasAttribute("data-lg-ignore") ||
      node.hasAttribute("data-lg-canvas"))
  );
}

function hasRelevantSegmentMutation(records: readonly MutationRecord[]): boolean {
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i]!;
    if (record.type === "attributes") return true;
    for (let j = 0; j < record.addedNodes.length; j += 1) {
      if (!isInternalNode(record.addedNodes[j]!)) return true;
    }
    for (let j = 0; j < record.removedNodes.length; j += 1) {
      if (!isInternalNode(record.removedNodes[j]!)) return true;
    }
  }
  return false;
}

/**
 * A segmented control or tab bar. The selected segment sits on a glass pill; pressing lifts it
 * into a magnifying lens that can be dragged between segments, stretching the bar at its ends,
 * and settles on the nearest segment. Keyboard: arrows, Home and End move and select.
 */
export function GlassSegmented({
  value: valueProp,
  defaultValue = null,
  onValueChange,
  kind = "tabs",
  disabled = false,
  specular,
  material,
  tint,
  radius = "capsule",
  segmentRadius,
  labelsInGlass = true,
  bleed,
  floating = false,
  appearance,
  name,
  ref,
  children,
  onPointerDown,
  onPointerMove,
  onPointerLeave,
  onPointerUp,
  onPointerCancel,
  onLostPointerCapture,
  onKeyDown,
  fold,
  ...props
}: GlassSegmentedProps & {
  /** @internal The tab bar's minimize motion, which reshapes the glass while it is set. */
  fold?: RefObject<BarFold | null>;
}) {
  const scene = useGlassScene();
  const tabBar = "data-lg-tabbar" in props;
  const engine = useGlassEngine();
  const [value, setValue] = useControllable<string | null>(valueProp, defaultValue, (next) => {
    if (next !== null) onValueChange?.(next);
  });
  const [lensHeight, setLensHeight] = useState(0);
  const [overhang, setOverhang] = useState(0);
  const [overhangY, setOverhangY] = useState(0);
  const [fullRoom, setFullRoom] = useState(false);
  // A regular tab bar has a panel's shadow, but follows nearby controls as the page scrolls.
  const floatingControl = floating && (material ?? scene?.material) === "regular";
  const {
    ref: surfaceRef,
    surface,
    element: bar,
  } = useGlassSurface({
    specular,
    radius,
    material,
    tint,
    labelsInGlass,
    bleed,
    lensHeight,
    overhang,
    overhangY: fullRoom ? undefined : overhangY,
    body: true,
    floating: floating && !floatingControl,
    shadowLift: floatingControl ? 1 : 0,
    appearance,
    steady: !!fold,
  });
  const mergedRef = useMergedRef<HTMLDivElement>(surfaceRef, ref);
  const selectionColor = useRef<Rgba | undefined>(undefined);
  const profileRef = useRef(floating);
  const machineRef = useRef<LensMachine | null>(null);
  const layoutRef = useRef<{ layout: LensLayout; values: string[] } | null>(null);
  /** Each segment's resting pill, as the lens has them. */
  const slots = useRef<readonly Rect[]>([]);
  const pointer = useRef<number | null>(null);
  const pointerBasis = useRef<ContainerBasis | null>(null);
  const hovered = useRef<number | null>(null);
  const clickGuard = useClickGuard();
  const valueRef = useRef(value);
  useIsomorphicLayoutEffect(() => {
    valueRef.current = value;
  }, [value]);

  const radiusKey = Array.isArray(radius) ? radius.join(",") : radius;
  const segmentRadiusKey = Array.isArray(segmentRadius) ? segmentRadius.join(",") : segmentRadius;
  const radiusRef = useRef({ radius, segmentRadius });
  useIsomorphicLayoutEffect(() => {
    radiusRef.current = { radius, segmentRadius };
  });

  // Still, the lens sleeps until input, a new layout or new props wake it.
  const motionStep = useCallback(
    (now: number, dt: number, handle: { update(options: { overhangY: undefined }): void }) => {
      const machine = machineRef.current;
      const layout = layoutRef.current?.layout;
      if (!machine || !layout || !engine) return { shapes: [], moving: false };
      const frame = machine.advance(dt, now);
      // A folded bar can pull further than its expanded platter. A moving
      // ancestor or a pointer added during the drag can also take a gesture
      // past one screen. Restore the full margin once, before posting the
      // first such frame, and keep it through recoil and subsequent presses.
      if (!fullRoom && overhangY > 0 && overhangY < overhang) {
        const limitBottom = layout.bar.height + overhangY;
        const barR = frame.bar;
        const lensR = frame.lens;
        if (
          barR.y < -overhangY ||
          barR.y + barR.height > limitBottom ||
          lensR.y < -overhangY ||
          lensR.y + lensR.height > limitBottom
        ) {
          handle.update({ overhangY: undefined });
          setFullRoom(true);
        }
      }
      const shapes = engine.lensShapes(frame, {
        bar: radiusRef.current.radius,
        segment: radiusRef.current.segmentRadius ?? null,
        restBar: layout.bar,
        tabBar,
        selectionColor: selectionColor.current,
      });
      const folded = fold?.current?.(shapes, layout.bar, slots.current, now, dt);
      return folded
        ? { shapes: folded.shapes, moving: folded.moving || frame.moving }
        : { shapes, moving: frame.moving };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [engine, fullRoom, overhangY, overhang, radiusKey, segmentRadiusKey, tabBar, fold],
  );
  const wake = useSurfaceMotion(surface, "lens", motionStep, "still", {
    wakeIf: () => !!fold?.current,
  });

  const measure = useCallback((): { layout: LensLayout; values: string[] } | null => {
    if (!bar) return null;
    const items = [...bar.querySelectorAll<HTMLButtonElement>(segmentSelector)].filter(
      (item) => item.closest("[data-lg-segmented]") === bar,
    );
    const barBox = bar.getBoundingClientRect();
    const barW = bar.offsetWidth;
    const barH = bar.offsetHeight;
    const basis: ContainerBasis = {
      left: barBox.left,
      top: barBox.top,
      sx: barW / (barBox.width || 1),
      sy: barH / (barBox.height || 1),
    };
    const measured = {
      layout: {
        bar: { x: 0, y: 0, width: barW, height: barH },
        segments: items.map((item) => rectInBasis(item, basis)),
        disabled: items.map((item) => item.disabled),
        dpr: window.devicePixelRatio || 1,
      },
      values: items.map((item) => item.dataset.value ?? ""),
    };
    layoutRef.current = measured;
    return measured;
  }, [bar]);

  /** Re-measure and hand the machine its layout, creating it once the engine has loaded. */
  const relayout = useCallback(() => {
    const measured = measure();
    if (!measured || !engine || !bar) return null;
    const index = Math.max(0, measured.values.indexOf(valueRef.current ?? ""));
    selectionColor.current = engine.resolveColor("var(--_lg-selection, #0091ff)", bar) ?? undefined;
    // Each tab extends four points beyond the column. The selected
    // item has priority within the resulting overlap.
    const layout = tabBar
      ? {
          ...measured.layout,
          segments: measured.layout.segments.map((r) => ({
            ...r,
            x: r.x - 4,
            width: r.width + 8,
          })),
        }
      : measured.layout;
    const changedColumns =
      tabBar && (slots.current.length === 1) !== (layout.segments.length === 1);
    slots.current = layout.segments;
    if (!machineRef.current || profileRef.current !== floating) {
      profileRef.current = floating;
      machineRef.current = engine.createLensMachine(layout, index, {
        reducedMotion: prefersReducedMotion,
        profile: floating ? "tabBar" : "segmented",
      });
    } else {
      machineRef.current.layout(layout);
      // Changing between one and many columns remaps the same selection. Discard
      // any unfinished travel in the old coordinate space, even for the first tab.
      if (changedColumns) machineRef.current.select(index, false);
      else if (valueRef.current !== null && index !== machineRef.current.selected)
        machineRef.current.select(index, !fold?.current);
    }
    // A captured mouse can leave the screen. Only bound travel on touch-only
    // screens, in the same local px as pointIn, even in a scaled ancestor.
    let travel = Infinity;
    if (
      floating &&
      window.matchMedia?.("(pointer: coarse)").matches &&
      !window.matchMedia("(any-pointer: fine)").matches
    ) {
      const rect = bar.getBoundingClientRect();
      travel =
        Math.max(
          (Math.max(window.screen.width, window.innerWidth) * layout.bar.width) / rect.width,
          (Math.max(window.screen.height, window.innerHeight) * layout.bar.height) / rect.height,
        ) || Infinity;
    }
    const room = engine.lensRoom(layout, floating ? "tabBar" : "segmented", travel);
    setLensHeight(room.lensHeight);
    setOverhang(room.overhang);
    // Folding changes the platter's press preset. Keep the expanded canvas
    // through the fold and back, just as the scene keeps its width.
    setOverhangY((previous) =>
      previous && fold && bar.hasAttribute("data-minimized")
        ? previous
        : Math.min(room.overhang, room.overhangY),
    );
    wake();
    return machineRef.current;
  }, [bar, measure, wake, engine, floating, fold, tabBar]);

  // Layout: on mount, on resize of the bar or any segment, and when segments come and go.
  useIsomorphicLayoutEffect(() => {
    if (!bar) return;
    relayout();
    const resize =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => relayout()) : null;
    const observeAll = () => {
      if (!resize) return;
      resize.disconnect();
      resize.observe(bar);
      for (const item of bar.querySelectorAll(segmentSelector)) resize.observe(item);
    };
    observeAll();
    const mutations = new MutationObserver((records) => {
      if (!hasRelevantSegmentMutation(records)) return;
      observeAll();
      relayout();
    });
    mutations.observe(bar, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["disabled", "data-value"],
    });
    const colors = new MutationObserver(() => {
      if (!engine) return;
      selectionColor.current =
        engine.resolveColor("var(--_lg-selection, #0091ff)", bar) ?? undefined;
      wake();
    });
    colors.observe(bar, { attributes: true, attributeFilter: ["style", "class", "data-lg-tone"] });
    return () => {
      colors.disconnect();
      resize?.disconnect();
      mutations.disconnect();
    };
  }, [bar, relayout, engine, wake]);

  // The selection from outside (a click, the keyboard, a controlled value).
  useIsomorphicLayoutEffect(() => {
    const machine = machineRef.current;
    const values = layoutRef.current?.values;
    if (!machine || !values) return;
    const index = values.indexOf(value ?? "");
    if (index >= 0 && index !== machine.selected) {
      machine.select(index);
      wake();
    }
  }, [value, wake]);

  const commitIndex = (index: number) => {
    const next = layoutRef.current?.values[index];
    if (next !== undefined) setValue(next);
  };

  /** The segment whose column of the bar holds a point, or -1. */
  const segmentUnder = (point: { x: number; y: number }): number => {
    const layout = layoutRef.current?.layout;
    if (!layout || point.y < 0 || point.y >= layout.bar.height) return -1;
    const segs = layout.segments;
    for (let i = 0; i < segs.length; i += 1) {
      const r = segs[i]!;
      if (point.x >= r.x && point.x < r.x + r.width) return i;
    }
    return -1;
  };

  /** The segment under a point, or the nearest one along the bar; null for a disabled one. */
  const segmentAt = (point: { x: number; y: number }): number | null => {
    const layout = layoutRef.current?.layout;
    if (!layout || layout.segments.length === 0) return null;
    let index = segmentUnder(point);
    if (index < 0) {
      let best = Infinity;
      layout.segments.forEach((r, i) => {
        const d = Math.abs(r.x + r.width / 2 - point.x);
        if (d < best) {
          best = d;
          index = i;
        }
      });
    }
    return layout.disabled?.[index] ? null : index;
  };

  const press = (point: { x: number; y: number }): boolean => {
    if (disabled) return false;
    const machine = relayout();
    if (!machine) return false;
    const index = tabBar ? tabAt(slots.current, machine.selected, point.x) : segmentAt(point);
    if (index === null || index < 0 || layoutRef.current?.layout.disabled?.[index]) return false;
    machine.press(index, point);
    wake();
    return true;
  };
  /** The faint pill under a hovering mouse: only on the segment actually under it. */
  const hover = (index: number | null) => {
    if (hovered.current === index) return;
    hovered.current = index;
    machineRef.current?.hover(index);
    wake();
  };
  const move = (point: { x: number; y: number }) => {
    machineRef.current?.move(point);
    wake();
  };
  const release = (commit: boolean) => {
    const machine = machineRef.current;
    if (!machine) return;
    const index = machine.release(commit);
    if (commit) {
      commitIndex(index);
      clickGuard.mark();
    }
    wake();
  };

  useIsomorphicLayoutEffect(() => {
    const machine = machineRef.current;
    if (!disabled || !machine?.touching) return;
    pointer.current = null;
    pointerBasis.current = null;
    machine.release(false);
    wake();
  }, [disabled, wake]);

  const padded = useDragPad(scene, bar, { down: press, move, up: release }, !disabled);

  const select = useCallback((next: string) => setValue(next), [setValue]);
  const context = useMemo<SegmentedContext>(
    () => ({ value, kind, disabled, select, consumeClick: clickGuard.consume }),
    [value, kind, disabled, select, clickGuard],
  );

  // Roving focus: with no segment selected, the first enabled one takes the tab stop.
  useIsomorphicLayoutEffect(() => {
    if (!bar) return;
    const items = bar.querySelectorAll<HTMLButtonElement>(segmentSelector);
    let first: HTMLButtonElement | null = null;
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i]!;
      if (item.tabIndex === 0) return;
      if (!first && !item.disabled) first = item;
    }
    if (first) first.tabIndex = 0;
  }, [bar, value, disabled, children]);

  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || !bar) return;
    const items = [...bar.querySelectorAll<HTMLButtonElement>(segmentSelector)].filter(
      (item) => !item.disabled && item.closest("[data-lg-segmented]") === bar,
    );
    const current = items.findIndex((item) => item === document.activeElement);
    if (current < 0) return;
    const rtl = getComputedStyle(bar).direction === "rtl";
    let next: number;
    switch (event.key) {
      case "ArrowRight":
        next = current + (rtl ? -1 : 1);
        break;
      case "ArrowLeft":
        next = current + (rtl ? 1 : -1);
        break;
      case "ArrowDown":
        next = current + 1;
        break;
      case "ArrowUp":
        next = current - 1;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = items.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const target = items[(next + items.length) % items.length];
    if (!target) return;
    target.focus();
    const nextValue = target.dataset.value;
    if (nextValue !== undefined) setValue(nextValue);
  };

  return (
    <>
      <div
        {...props}
        ref={mergedRef}
        role={kind === "radio" ? "radiogroup" : "tablist"}
        aria-orientation="horizontal"
        aria-disabled={disabled || undefined}
        data-lg-segmented=""
        data-lg-native-labels={!labelsInGlass || undefined}
        onKeyDown={chain(keyDown, onKeyDown)}
        onPointerDown={chain((event: PointerEvent<HTMLDivElement>) => {
          // Touches on iOS go to the 120 Hz pad laid over the bar.
          if (event.defaultPrevented || event.button !== 0 || pointer.current !== null || !bar)
            return;
          if (padded && event.pointerType === "touch") return;
          hover(null);
          const basis = containerBasis(bar);
          if (!press(pointInBasis(event, basis))) return;
          pointer.current = event.pointerId;
          pointerBasis.current = basis;
          capturePointer(bar, event.pointerId);
        }, onPointerDown)}
        onPointerMove={chain((event: PointerEvent<HTMLDivElement>) => {
          if (!bar) return;
          if (event.pointerId === pointer.current) {
            const basis = pointerBasis.current;
            move(basis ? pointInBasis(event, basis) : pointIn(event, bar));
          } else if (
            !floating &&
            event.pointerType === "mouse" &&
            pointer.current === null &&
            !disabled
          ) {
            const index = segmentUnder(pointIn(event, bar));
            hover(index < 0 ? null : index);
          }
        }, onPointerMove)}
        onPointerLeave={chain(() => hover(null), onPointerLeave)}
        onPointerUp={chain((event: PointerEvent<HTMLDivElement>) => {
          if (event.pointerId !== pointer.current) return;
          pointer.current = null;
          pointerBasis.current = null;
          release(true);
        }, onPointerUp)}
        onPointerCancel={chain((event: PointerEvent<HTMLDivElement>) => {
          if (event.pointerId !== pointer.current) return;
          pointer.current = null;
          pointerBasis.current = null;
          release(false);
        }, onPointerCancel)}
        onLostPointerCapture={chain((event: PointerEvent<HTMLDivElement>) => {
          if (event.pointerId !== pointer.current) return;
          pointer.current = null;
          pointerBasis.current = null;
          release(false);
        }, onLostPointerCapture)}
      >
        <SurfaceContext value={surface}>
          <Context value={context}>{children}</Context>
        </SurfaceContext>
      </div>
      {kind === "radio" && name !== undefined && (
        <input type="hidden" name={name} value={value ?? ""} />
      )}
    </>
  );
}

export interface GlassSegmentedItemProps extends Omit<
  ComponentPropsWithRef<"button">,
  "value" | "role"
> {
  value: string;
}

/** One segment: a real button, a `tab` or a `radio` by the control's kind. */
export function GlassSegmentedItem({
  value,
  disabled,
  onClick,
  children,
  ...props
}: GlassSegmentedItemProps) {
  const context = useContext(Context);
  if (!context) throw new Error("GlassSegmentedItem must be inside a GlassSegmented.");
  const selected = context.value === value;
  const off = disabled || context.disabled;
  return (
    <button
      {...props}
      type="button"
      role={context.kind === "radio" ? "radio" : "tab"}
      aria-selected={context.kind === "tabs" ? selected : undefined}
      aria-checked={context.kind === "radio" ? selected : undefined}
      tabIndex={selected ? 0 : -1}
      disabled={off}
      data-lg-segment=""
      data-value={value}
      data-selected={selected || undefined}
      onClick={chain((event: MouseEvent<HTMLButtonElement>) => {
        // A pointer press already chose through the lens; keyboard and assistive clicks land here.
        if (context.consumeClick()) return;
        if (!event.defaultPrevented) context.select(value);
      }, onClick)}
    >
      {children}
    </button>
  );
}
