import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { createSpring, springSet, springTo, stepSpring } from "../core/spring";
import { createMorph, type Morph } from "../motion/menu";
import { forecastSprings, lookAhead } from "../scene/ios/forecast";
import { internalScroll } from "../scene/styles";
import { animatePanelMorph, holdControls, resetTrigger, type PanelGeometry } from "./panel-morph";
import { useCalloutSurface, type GlassCalloutProps } from "./callout";
import {
  GlassDialog,
  GlassDialogTrigger,
  GlassDialogClose,
  GlassDialogTitle,
  focusablesIn,
  useDialog,
} from "./dialog";
import {
  GroupContext,
  glideStyle,
  PopoverPortals,
  prefersReducedMotion,
  runMotion,
  SceneContext,
  SurfaceContext,
  useIsomorphicLayoutEffect,
  useMergedRef,
} from "./hooks";
import type { Shape } from "../protocol";
import { fixedContainer, frameOf, intoFrame } from "./fixed-frame";
import { placePanel } from "./menu";
import { usePanelTransition } from "./panel-transition";

export const GlassPopover = GlassDialog;
export const GlassPopoverTrigger = GlassDialogTrigger;
export const GlassPopoverClose = GlassDialogClose;
export const GlassPopoverTitle = GlassDialogTitle;
export type {
  GlassDialogProps as GlassPopoverProps,
  GlassDialogTriggerProps as GlassPopoverTriggerProps,
  GlassDialogCloseProps as GlassPopoverCloseProps,
  GlassDialogTitleProps as GlassPopoverTitleProps,
} from "./dialog";

export interface GlassPopoverPopupProps extends Omit<GlassCalloutProps, "pointAt" | "role"> {
  /** Corner radius in pixels. Default: 24. */
  radius?: number;
  /** Preferred side. Auto uses the roomier vertical side. Default: "auto". */
  side?: "auto" | "top" | "bottom" | "left" | "right";
  /** Alignment along the trigger. Default: "center". */
  align?: "start" | "center" | "end";
  /** Gap between the trigger and the body of the popover, in pixels. */
  offset?: number;
  /** Grow over the trigger and hide it until dismissal. Default: false. */
  replaceTrigger?: boolean;
  /** Show a glass tip pointing to the trigger. Default: true. */
  arrow?: boolean;
  /** Panel width in pixels. Default: 300. */
  width?: number;
  /** Limit the scrollable content height in pixels. */
  maxHeight?: number;
  /** Portal destination. Defaults to the scene root or document body. */
  container?: HTMLElement | null;
  /** Focus the first available control on open. Default: true. */
  autoFocus?: boolean;
}

export function GlassPopoverPopup({ container, ...props }: GlassPopoverPopupProps) {
  const dialog = useDialog("GlassPopoverPopup");
  const scene = useContext(SceneContext);
  const [shown, setShown] = useState(dialog.open);
  if (dialog.open && !shown) setShown(true);
  const exit = useCallback(() => setShown(false), []);
  if (!shown) return null;
  const target =
    container ?? scene?.root ?? (typeof document === "undefined" ? null : document.body);
  return target
    ? createPortal(
        <GroupContext value={null}>
          <Panel {...props} onExited={exit} />
        </GroupContext>,
        target,
      )
    : null;
}

function Panel({
  side = "auto",
  align = "center",
  offset,
  arrow = true,
  replaceTrigger = false,
  radius = 24,
  material,
  tint,
  appearance,
  adaptive,
  width = 300,
  maxHeight = Infinity,
  autoFocus = true,
  onExited,
  ref,
  style,
  children,
  onPointerDownCapture,
  onFocusCapture,
  onKeyDown,
  ...props
}: GlassPopoverPopupProps & { onExited: () => void }) {
  const dialog = useDialog("GlassPopoverPopup");
  const scene = useContext(SceneContext)?.scene ?? null;
  const { open, trigger, dismissible, setOpen } = dialog;
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const clip = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const morphing = replaceTrigger && !!scene && !scene.error;
  const geometry = useRef<PanelGeometry | null>(null);
  const morph = useRef<Morph | null>(null);
  const held = useRef<Shape[] | null>(null);
  const proxy = useRef<HTMLDivElement>(null);
  const faceRef = useMergedRef(proxy, dialog.setFaceHost);
  const { merged, surface } = useCalloutSurface({
    pointAt: arrow && !replaceTrigger ? anchor : null,
    radius,
    material,
    tint,
    appearance,
    adaptive,
    ref: useMergedRef(panel, ref),
    held,
  });
  const [portals] = useState(() => new Set<HTMLElement>());
  const [position] = useState(() => ({ x: createSpring(), y: createSpring() }));
  const inside = useRef(new WeakSet<Event>());
  const wasOpen = useRef(false);

  useIsomorphicLayoutEffect(() => {
    const source = trigger.current,
      node = panel.current,
      content = inner.current;
    const body = content?.firstElementChild;
    if (!source || !node || !content || !(body instanceof HTMLElement)) return;
    setAnchor(source);
    if (morphing) {
      source.setAttribute("data-lg-hidden", "");
      source.setAttribute("data-lg-popover-source", "");
    }
    const { x, y } = position;
    let lastX = x.value,
      lastY = y.value;
    const shifted = new Map<HTMLElement, { x: number; y: number }>();
    const shift = (tx: number, ty: number) => (tx || ty ? `${tx}px ${ty}px` : "");
    // Keep the final layout in left/top. Only the spring's remaining distance
    // travels on the compositor, independently of the opening scale.
    const move = (el: HTMLElement, left: number, top: number, tx: number, ty: number) => {
      const baseX = left - tx,
        baseY = top - ty;
      if (el.style.left !== baseX + "px") el.style.left = baseX + "px";
      if (el.style.top !== baseY + "px") el.style.top = baseY + "px";
      if (scene?.controllers && (tx || ty || shifted.has(el))) {
        scene.glide(
          el,
          { translate: shift(tx, ty) },
          tx || ty
            ? lookAhead(`${x.target}:${y.target}`, () =>
                forecastSprings([x, y], () => [x.value - x.target, y.value - y.target] as const),
              ).plan(({ value }) => ({ translate: shift(...value) }))
            : undefined,
        );
        if (tx || ty) shifted.set(el, { x: tx, y: ty });
        else shifted.delete(el);
      }
    };
    const paint = () => {
      const dx = x.value - lastX;
      const dy = y.value - lastY;
      const tx = scene?.controllers && x.active ? x.value - x.target : 0;
      const ty = scene?.controllers && y.active ? y.value - y.target : 0;
      if (!dx && !dy && node.style.left !== "" && !shifted.has(node)) return;
      lastX = x.value;
      lastY = y.value;
      move(node, x.value, y.value, tx, ty);
      // Move the entire returning menu, including its glass and proxied face.
      // Re-placing it would jump to the newly selected row during dismissal.
      for (const portal of portals) {
        const previous = shifted.get(portal);
        move(
          portal,
          parseFloat(portal.style.left) + (previous?.x ?? 0) + dx,
          parseFloat(portal.style.top) + (previous?.y ?? 0) + dy,
          tx,
          ty,
        );
      }
    };
    const container = fixedContainer(node);
    let initial = true;
    let anchorBox: DOMRect | undefined;
    const layout = (trackMovement = false) => {
      const seen = source.getBoundingClientRect();
      if (
        trackMovement &&
        anchorBox &&
        seen.left === anchorBox.left &&
        seen.top === anchorBox.top &&
        seen.width === anchorBox.width &&
        seen.height === anchorBox.height
      )
        return;
      anchorBox = seen;
      if (
        seen.bottom < 0 ||
        seen.right < 0 ||
        seen.top > window.innerHeight ||
        seen.left > window.innerWidth
      ) {
        if (node.style.visibility !== "hidden") node.style.visibility = "hidden";
        return;
      }
      // Read all layout/computed properties before writing styles to avoid forced reflows.
      const frame = frameOf(container);
      const r = intoFrame(frame, seen);
      const below = frame.height - r.y - r.height;
      const preferred = side === "auto" ? (r.y > below ? "top" : "bottom") : side;
      const rtl = getComputedStyle(node).direction === "rtl";
      const logical =
        rtl && (preferred === "top" || preferred === "bottom") && align !== "center"
          ? align === "start"
            ? "end"
            : "start"
          : align;
      const gap = offset ?? (replaceTrigger ? 0 : arrow ? 12 : 6);
      // Glass canvases and gesture pads overhang their controls. Their painted
      // bounds change while menus open and must never reposition a top popover.
      const natural = Math.min(maxHeight, body.offsetHeight);
      const size = { width: node.offsetWidth, height: natural };
      if (node.style.visibility) node.style.visibility = "";
      const mode = replaceTrigger ? "over" : "beside";
      let next = placePanel(r, size, preferred, logical, gap, 0, mode, frame);
      if (!replaceTrigger && (next.side === "left" || next.side === "right")) {
        const room = (next.side === "left" ? r.x : frame.width - r.x - r.width) - gap - 8;
        if (room < size.width) next = placePanel(r, size, "bottom", logical, gap, 0, mode, frame);
      }
      if (!replaceTrigger && (next.side === "top" || next.side === "bottom")) {
        const room = (next.side === "top" ? r.y : below) - gap - 8;
        if (room < natural)
          next = placePanel(
            r,
            { ...size, height: Math.max(0, room) },
            next.side,
            logical,
            gap,
            0,
            mode,
            frame,
          );
      }
      const left = Math.round(next.left);
      const top = Math.round(next.top);
      const ax = r.x + r.width / 2 - left;
      const ay = r.y + r.height / 2 - top;
      geometry.current = {
        panel: { x: 0, y: 0, width: size.width, height: next.maxHeight },
        button: { x: r.x - left, y: r.y - top, width: r.width, height: r.height },
        side: next.side,
      };
      const origin = replaceTrigger && !morphing ? "0px 0px" : `${ax}px ${ay}px`;
      if (node.style.transformOrigin !== origin) node.style.transformOrigin = origin;
      // Spring between explicit placements, but follow scrolling and resizing
      // directly. Keep the current velocity if another choice interrupts a move.
      const animate = initial && node.style.left !== "" && !prefersReducedMotion();
      for (const [axis, target] of [
        [x, left],
        [y, top],
      ] as const) {
        if (animate) {
          if (axis.target !== target) springTo(axis, target, { dampingRatio: 0.9, response: 0.34 });
        } else if (!initial && axis.active) {
          axis.value += target - axis.target;
          axis.target = target;
        } else springSet(axis, target);
      }
      initial = false;
      paint();
      if (node.dataset.side !== next.side) node.dataset.side = next.side;
      const nextMaxHeight = next.maxHeight + "px";
      if (content.style.maxHeight !== nextMaxHeight) content.style.maxHeight = nextMaxHeight;
    };
    layout();
    let last = performance.now();
    const release = x.active || y.active ? holdControls(scene, node) : undefined;
    const stopMotion =
      x.active || y.active
        ? runMotion(
            scene,
            (now) => {
              const dt = Math.max(0, now - last) / 1000;
              last = Math.max(last, now);
              stepSpring(x, dt);
              stepSpring(y, dt);
              paint();
              if (x.active || y.active) return true;
              release?.();
              return false;
            },
            true,
          )
        : undefined;
    // Track movement caused by layout or animation even when the trigger keeps its size.
    const stop = scene?.animate(
      () => {
        if (scene.layoutChanged) layout(true);
        return false;
      },
      { movesLayout: false },
    );
    const refresh = () => layout();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(refresh);
    observer?.observe(source);
    observer?.observe(node);
    observer?.observe(body);
    const scroll = (event: Event) => {
      if (internalScroll(event) || (event.target instanceof Node && node.contains(event.target)))
        return;
      layout();
    };
    window.addEventListener("scroll", scroll, { capture: true, passive: true });
    window.addEventListener("resize", refresh, { passive: true });
    return () => {
      stopMotion?.();
      release?.();
      stop?.();
      for (const [el, shift] of shifted) {
        el.style.left = parseFloat(el.style.left) + shift.x + "px";
        el.style.top = parseFloat(el.style.top) + shift.y + "px";
        scene?.glide(el, { translate: "" });
      }
      observer?.disconnect();
      window.removeEventListener("scroll", scroll, true);
      window.removeEventListener("resize", refresh);
      if (morphing) {
        resetTrigger(source);
        source.removeAttribute("data-lg-popover-source");
        source.style.removeProperty("--_lg-source-opacity");
      }
    };
  }, [
    scene,
    trigger,
    align,
    side,
    offset,
    arrow,
    replaceTrigger,
    morphing,
    maxHeight,
    width,
    position,
    portals,
  ]);

  useIsomorphicLayoutEffect(() => {
    const node = panel.current;
    const mask = clip.current;
    const scroll = inner.current;
    const source = trigger.current;
    if (!node || !mask || !scroll || !source) return;
    if (!morphing) {
      if (morph.current) {
        surface?.setShapes([], "morph");
        morph.current = null;
        glideStyle(scene, mask, null);
        glideStyle(scene, scroll, null);
        mask.style.clipPath = "";
        mask.style.opacity = "";
        scroll.style.transform = "";
        scroll.style.transformOrigin = "";
        scroll.style.filter = "";
      }
      return;
    }
    // Changing the mode on an already visible popover should only reposition it.
    const immediate = open && wasOpen.current && !morph.current;
    glideStyle(scene, node, null);
    glideStyle(scene, scroll, null);
    scroll.style.opacity = "";
    node.style.transform = "";
    node.style.opacity = "";
    return animatePanelMorph({
      state: (morph.current ??= createMorph()),
      opening: open,
      geometry,
      trigger: source,
      mask,
      inner: scroll,
      proxy,
      scene,
      surface,
      radius,
      replace: true,
      immediate,
      onClosed() {
        morph.current = null;
        onExited();
      },
    });
  }, [open, trigger, morphing, scene, surface, radius, onExited]);

  usePanelTransition({
    enabled: !morphing,
    open,
    panel,
    mask: clip,
    inner,
    trigger,
    geometry,
    surface,
    held,
    radius,
    arrow,
    replace: replaceTrigger,
    onClosed: onExited,
  });

  useIsomorphicLayoutEffect(() => {
    const node = panel.current;
    if (open && !wasOpen.current && autoFocus && node)
      (focusablesIn(node)[0] ?? node).focus({ preventScroll: true });
    if (
      !open &&
      wasOpen.current &&
      (node?.contains(document.activeElement) || document.activeElement === document.body)
    ) {
      trigger.current?.focus({ preventScroll: true });
    }
    wasOpen.current = open;
  }, [open, autoFocus, trigger]);

  useEffect(() => {
    if (!open || !dismissible) return;
    // React capture also reaches nested popups portalled outside this element.
    const outside = (e: Event) => {
      if (
        !(e.target instanceof Node) ||
        inside.current.has(e) ||
        trigger.current?.contains(e.target) ||
        panel.current?.contains(e.target)
      )
        return;
      setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      setOpen(false);
    };
    document.addEventListener("pointerdown", outside, { passive: true });
    document.addEventListener("focusin", outside, { passive: true });
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", key);
    };
  }, [open, dismissible, setOpen, trigger]);

  return (
    <div
      {...props}
      ref={merged}
      role={dialog.role}
      id={dialog.popupId}
      aria-labelledby={
        props["aria-labelledby"] ??
        (!props["aria-label"] && dialog.hasTitle ? dialog.titleId : undefined)
      }
      tabIndex={-1}
      inert={!open}
      data-lg-popover=""
      style={{ position: "fixed", zIndex: 46, width, borderRadius: radius, ...style }}
      onKeyDown={(e) => {
        onKeyDown?.(e);
        // Consume Escape in the innermost open panel before an ancestor dialog.
        if (open && dismissible && e.key === "Escape" && !e.defaultPrevented) {
          e.preventDefault();
          e.stopPropagation();
          setOpen(false);
        }
      }}
      onPointerDownCapture={(e) => {
        inside.current.add(e.nativeEvent);
        onPointerDownCapture?.(e);
      }}
      onFocusCapture={(e) => {
        inside.current.add(e.nativeEvent);
        onFocusCapture?.(e);
      }}
    >
      <SurfaceContext value={surface}>
        {morphing && (
          <div ref={faceRef} data-lg-menu-face-proxy="" data-lg-ignore="" aria-hidden="true" />
        )}
        <PopoverPortals value={portals}>
          {/* Clip the moving scroller, so the content spring cannot grow its scroll range. */}
          <div data-lg-popover-clip="" ref={clip}>
            <div data-lg-popover-scroll="" ref={inner}>
              <div data-lg-popover-content="">{children}</div>
            </div>
          </div>
        </PopoverPortals>
      </SurfaceContext>
    </div>
  );
}
