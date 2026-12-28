import {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  ComponentPropsWithRef,
  KeyboardEvent,
  MouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactElement,
  ReactNode,
  Ref,
} from "react";
import { createPortal } from "react-dom";
import type { Appearance, MaterialKind, Rect } from "../protocol";
import { createSpring, cubicBezier, springSet, springTo, stepSpring } from "../core/spring";
import { createMorph, type Morph } from "../motion/menu";
import { internalScroll } from "../scene/styles";
import {
  menuBody,
  animatePanelMorph,
  resetTrigger,
  syncFaceProxy,
  type PanelGeometry,
} from "./panel-morph";
import { inWindow, runOf } from "./tool-run";
import { fixedContainer, frameOf, intoFrame } from "./fixed-frame";
import { animateSubmenu, DISMISS_MS, recede, SEED, submenuFrame } from "./submenu-motion";
import { GlassButton, useActionPress } from "./button";
import type { GlassButtonProps } from "./button";
import { mergeProps } from "./surface";
import {
  runMotion,
  GroupContext,
  PopoverPortals,
  SceneContext,
  SurfaceContext,
  chain,
  prefersReducedMotion,
  useControllable,
  useGlassScene,
  useGlassSurface,
  useIsomorphicLayoutEffect,
  useMergedRef,
} from "./hooks";

/**
 * The menu opens and closes on springs: it grows out of its button, overshooting a touch, and its
 * rows fade in once it is most of the way open.
 */
const OPEN = { dampingRatio: 0.75, response: 0.35 };
const CLOSE = { dampingRatio: 0.8, response: 0.49 };

/** Where focus goes as a panel opens; "selected" is its chosen row, or else its first. */
export type FocusOnOpen = "first" | "last" | "selected" | "panel" | "none";
type Side = "top" | "bottom" | "left" | "right";
type Align = "start" | "center" | "end";

type Point = { readonly x: number; readonly y: number };

interface MenuContext {
  readonly open: boolean;
  /**
   * Open or close the menu. Opening at a `point` (viewport px) grows it from there, a context
   * menu; opening without one grows it from its trigger.
   */
  readonly setOpen: (open: boolean, focus?: FocusOnOpen | "trigger", point?: Point) => void;
  /** Close this menu and every menu it opened from, focusing the first trigger. */
  readonly closeAll: () => void;
  /** A nested panel that opens from a menu row. */
  readonly sub: boolean;
  readonly rootId: string;
  readonly stacked?: boolean;
  readonly dismissing?: boolean;
  readonly back?: ReactNode;
  /** Open and close without animating: one submenu taking over from another. */
  readonly instant: boolean;
  readonly triggerId: string;
  readonly popupId: string;
  /** The button (or submenu row) the menu opens from; for a context menu, the region. */
  readonly trigger: React.RefObject<HTMLElement | null>;
  /**
   * Where a context menu was last asked for, in viewport px; null for a menu opened from a
   * button. A new object for every request, even at the same place, so the panel moves there
   * and grows from it afresh.
   */
  readonly point: Point | null;
  readonly focusOnOpen: React.RefObject<FocusOnOpen | null>;
  /** Register the proxy element inside the open/closing popup where the trigger's face animates. */
  readonly setFaceHost: (node: HTMLDivElement | null) => void;
}

const Context = createContext<MenuContext | null>(null);
/** Separate from `MenuContext` so mounting the proxy div only re-renders the trigger, not every item. */
const FaceHostContext = createContext<HTMLDivElement | null>(null);

/** A tap that puts a menu away does nothing else, as on iOS: the click that ends it is dropped. */
const swallowClick = () => {
  const done = () => {
    document.removeEventListener("click", swallow, true);
    document.removeEventListener("pointercancel", done, true);
    document.removeEventListener("pointerup", up, true);
  };
  const swallow = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
    done();
  };
  // Not every press ends in a click, and the next one is not to be lost.
  const up = () => setTimeout(done, 400);
  document.addEventListener("click", swallow, true);
  document.addEventListener("pointercancel", done, true);
  document.addEventListener("pointerup", up, true);
};

export const useMenuFaceHost = () => useContext(FaceHostContext);

/** Inside a popup: which of its submenus is open (only one at a time). */
const SubHost = createContext<{
  readonly openSub: string | null;
  /** The last change swapped one open submenu for another. */
  readonly swapped: boolean;
  /** The menu they open from is closing: they go at once, without animating. */
  readonly closing: boolean;
  readonly setOpenSub: (id: string | null, stacked?: boolean) => void;
} | null>(null);
export const useMenu = (part: string) => {
  const context = useContext(Context);
  if (!context) throw new Error(`${part} must be inside a GlassMenu or a GlassContextMenu.`);
  return context;
};

export interface GlassMenuProps {
  /** Controlled visibility. */
  open?: boolean;
  /** Initial visibility when uncontrolled. Default: false. */
  defaultOpen?: boolean;
  /** Called when the user requests a change in visibility. */
  onOpenChange?: (open: boolean) => void;
  children?: ReactNode;
}

/**
 * A menu: a `GlassMenuTrigger` and a `GlassMenuPopup` of items. It renders no element of its own,
 * so the trigger sits in the layout as if the menu weren't there; the popup renders over the
 * whole page (see `GlassMenuPopup`).
 */
export function GlassMenu({
  open: openProp,
  defaultOpen = false,
  onOpenChange,
  children,
}: GlassMenuProps) {
  const [open, setOpenState] = useControllable(openProp, defaultOpen, onOpenChange);
  const trigger = useRef<HTMLElement | null>(null);
  const [point, setPoint] = useState<Point | null>(null);
  const [faceHost, setFaceHost] = useState<HTMLDivElement | null>(null);
  const focusOnOpen = useRef<FocusOnOpen | null>(null);
  const id = useId();
  const setOpen = useCallback(
    (next: boolean, focus?: FocusOnOpen | "trigger", at?: Point) => {
      if (next) {
        focusOnOpen.current = focus === "trigger" ? null : (focus ?? "panel");
        // Closing keeps the point, so a context menu shrinks back into where it opened.
        setPoint(at ? { x: at.x, y: at.y } : null);
      } else if (focus === "trigger") trigger.current?.focus({ preventScroll: true });
      setOpenState(next);
    },
    [setOpenState],
  );
  const context = useMemo<MenuContext>(
    () => ({
      open,
      setOpen,
      closeAll: () => setOpen(false, "trigger"),
      sub: false,
      rootId: id,
      instant: false,
      triggerId: `${id}-trigger`,
      popupId: `${id}-popup`,
      trigger,
      point,
      focusOnOpen,
      setFaceHost,
    }),
    [open, setOpen, id, point],
  );
  return (
    <Context value={context}>
      <FaceHostContext value={faceHost}>{children}</FaceHostContext>
    </Context>
  );
}

/**
 * A context menu: a `GlassContextMenuTrigger` (the region it belongs to) and a `GlassMenuPopup`.
 * It opens where the region is right-clicked or long-pressed, or with the keyboard's menu key or
 * Shift+F10, and grows out of that point.
 */
export const GlassContextMenu = GlassMenu;
export type GlassContextMenuProps = GlassMenuProps;

export interface GlassMenuTriggerProps extends GlassButtonProps {
  /** Moving highlights on the built-in button. Defaults to false even when enabled on the scene. */
  specular?: boolean;
  /**
   * Render this element as the trigger instead of a `GlassButton` (a `GlassToolbarButton` in a
   * toolbar, or any button of your own), with the trigger's props merged into it. A glass
   * trigger morphs into the panel; any other grows the panel out of itself.
   */
  render?: ReactElement;
}

/** The button that opens the menu: a `GlassButton`, or the element given as `render`. */
export function GlassMenuTrigger({
  specular = false,
  ref,
  onClick,
  onKeyDown,
  render,
  ...props
}: GlassMenuTriggerProps) {
  const menu = useMenu("GlassMenuTrigger");
  const faceHost = useMenuFaceHost();
  const mergedRef = useMergedRef<HTMLButtonElement>(
    menu.trigger as React.RefObject<HTMLButtonElement | null>,
    ref,
    refOf(render),
  );
  const own = {
    id: menu.triggerId,
    "aria-haspopup": "menu" as const,
    "aria-expanded": menu.open,
    "aria-controls": menu.open ? menu.popupId : undefined,
    "data-lg-menu-open": menu.open ? "" : undefined,
    onClick: chain((event: MouseEvent<HTMLButtonElement>) => {
      if (event.defaultPrevented) return;
      menu.setOpen(!menu.open, event.detail === 0 ? "first" : "panel");
    }, onClick),
    onKeyDown: chain((event: KeyboardEvent<HTMLButtonElement>) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        menu.setOpen(true, event.key === "ArrowDown" ? "first" : "last");
      }
    }, onKeyDown),
  };
  if (render && isValidElement(render)) {
    const { children, ...rest } = props;
    return cloneElement(
      asAny(render),
      { ...mergeProps(propsOf(render), { ...rest, ...own }), ref: mergedRef },
      children ?? (propsOf(render).children as ReactNode),
    );
  }
  const face = <span data-lg-menu-face="">{props.children}</span>;
  return (
    <GlassButton
      {...props}
      {...own}
      ref={mergedRef}
      specular={specular}
      data-lg-face-proxied={faceHost ? "" : undefined}
    >
      {face}
      {faceHost && createPortal(face, faceHost)}
    </GlassButton>
  );
}

export interface GlassContextMenuTriggerProps extends ComponentPropsWithRef<"div"> {
  /** Render this element as the region instead of a `div`, with the trigger's props merged in. */
  render?: ReactElement;
  /** Leave the browser's own context menu in place. */
  disabled?: boolean;
  /**
   * Leave right-clicks on matching descendants to them (a selector, such as "a, button, input"):
   * the menu opens only for the region's empty space and whatever doesn't match.
   */
  ignore?: string;
}

/** How long a touch rests before it opens a context menu, ms, and how far it may wander, px. */
const LONG_PRESS = 725;
const CLICK_DOWN = 400;
const HIGHLIGHT_START = 150;

/** The region a context menu belongs to. */
export function GlassContextMenuTrigger({
  render,
  disabled = false,
  ignore,
  ref,
  children,
  onContextMenu,
  onKeyDown,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  ...props
}: GlassContextMenuTriggerProps) {
  const menu = useMenu("GlassContextMenuTrigger");
  const mergedRef = useMergedRef<HTMLDivElement>(
    menu.trigger as React.RefObject<HTMLDivElement | null>,
    ref,
    refOf(render),
  );
  const press = useRef<{ timer: number; x: number; y: number; start: number; id: number } | null>(
    null,
  );
  const cancelPress = () => {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
  };
  useEffect(
    () => () => {
      if (press.current) window.clearTimeout(press.current.timer);
    },
    [],
  );
  const openAt = (x: number, y: number, focus: FocusOnOpen) => menu.setOpen(true, focus, { x, y });
  const accepts = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target instanceof Element ? event.target : null;
    return (
      !disabled &&
      !event.defaultPrevented &&
      !!target &&
      event.currentTarget.contains(target) &&
      !(
        ignore &&
        target.closest(ignore)?.closest("[data-lg-context-trigger]") === event.currentTarget
      )
    );
  };
  const own = {
    id: menu.triggerId,
    tabIndex: props.tabIndex ?? (disabled ? undefined : 0),
    "aria-haspopup": disabled ? undefined : ("menu" as const),
    "aria-controls": menu.open ? menu.popupId : undefined,
    "data-lg-context-trigger": "",
    "data-lg-menu-open": menu.open ? "" : undefined,
    onContextMenu: chain((event: MouseEvent<HTMLDivElement>) => {
      // Only right-clicks inside the region itself: not ones from a menu or dialog rendered
      // elsewhere that reach it through the component tree, nor on what it leaves alone.
      if (!accepts(event)) return;
      event.preventDefault();
      cancelPress();
      openAt(event.clientX, event.clientY, "panel");
    }, onContextMenu),
    onKeyDown: chain((event: KeyboardEvent<HTMLDivElement>) => {
      if (disabled) return;
      if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
        event.preventDefault();
        const box = (event.target as HTMLElement).getBoundingClientRect();
        openAt(
          box.left + Math.min(16, box.width / 2),
          box.top + Math.min(16, box.height / 2),
          "first",
        );
      }
    }, onKeyDown),
    onPointerDown: chain((event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.pointerType !== "touch" || !accepts(event)) return;
      cancelPress();
      const { clientX: x, clientY: y } = event;
      press.current = {
        x,
        y,
        id: event.pointerId,
        start: performance.now(),
        timer: window.setTimeout(() => {
          press.current = null;
          openAt(x, y, "panel");
        }, LONG_PRESS),
      };
    }, onPointerDown),
    onPointerMove: chain((event: ReactPointerEvent<HTMLDivElement>) => {
      const held = press.current;
      if (!held || event.pointerId !== held.id) return;
      const slop = performance.now() - held.start >= HIGHLIGHT_START ? 20 : 10;
      if (Math.max(Math.abs(event.clientX - held.x), Math.abs(event.clientY - held.y)) > slop)
        cancelPress();
    }, onPointerMove),
    onPointerUp: chain((event: ReactPointerEvent<HTMLDivElement>) => {
      const held = press.current;
      if (!held || held.id !== event.pointerId) return;
      cancelPress();
      if (performance.now() - held.start >= CLICK_DOWN) openAt(held.x, held.y, "panel");
    }, onPointerUp),
    onPointerCancel: chain(cancelPress, onPointerCancel),
  };
  if (render && isValidElement(render)) {
    return cloneElement(
      asAny(render),
      { ...mergeProps(propsOf(render), { ...props, ...own }), ref: mergedRef },
      children ?? (propsOf(render).children as ReactNode),
    );
  }
  return (
    <div {...props} {...own} ref={mergedRef}>
      {children}
    </div>
  );
}

export interface GlassMenuPopupProps extends Omit<ComponentPropsWithRef<"div">, "role"> {
  /**
   * Which side of the trigger it opens towards. Default: "bottom". It moves to the other side
   * when it doesn't fit and there is more room there, and shifts along to stay in the window.
   * "auto" is up or down, whichever has more room, as the menus of a list do on iOS.
   */
  side?: Side | "auto";
  /** How it lines up with the trigger. Default: "start". */
  align?: Align;
  /**
   * How far the panel sits past where it starts, px. Default: 0: like iOS, the panel opens over
   * its button (its top edge on the button's top edge when it opens down), and the button morphs
   * into it. A context menu opens at the pointer.
   */
  offset?: number;
  /** Shifts the panel along its trigger, px (towards the end for "start", the start for "end"). */
  alignOffset?: number;
  /**
   * Where the panel renders. Default: the scene's root element, over the whole page, so nothing
   * the trigger sits in (a sidebar, a scrolling list) clips it.
   */
  container?: HTMLElement | null;
  material?: MaterialKind;
  tint?: string | null;
  appearance?: Appearance;
  /** The panel's corners. Default: 32. */
  radius?: number;
  /** Maximum height in pixels before the menu scrolls. Default: 532. */
  maxHeight?: number;
  /** Panel width in pixels. Defaults to the CSS variable --lg-menu-width or 256. */
  width?: number;
}

/** A `render` element's props, whatever its component. */
const propsOf = (element: ReactElement) => element.props as Record<string, unknown>;
/** The ref of the element given as `render`, kept alongside the component's own. */
const refOf = <T,>(render: ReactElement | undefined): Ref<T> | undefined =>
  render && isValidElement(render) ? (propsOf(render).ref as Ref<T> | undefined) : undefined;
const asAny = (element: ReactElement) => element as ReactElement<Record<string, unknown>>;

const itemSelector = "[data-lg-menu-item]:not([aria-disabled=true])";

/** How long a row crossed on the way to an open submenu waits before taking over, ms. */
const SWITCH_DELAY = 150;
/** How long typed letters keep adding up to one search, ms. */
const TYPEAHEAD_MS = 600;
/** The room a panel keeps from the window's edges, px. */
const VIEWPORT_MARGIN = 8;
// Mobile browsers can include the canvas's shadow overhang in innerHeight.

/**
 * Whether a pointer moving from `from` to `to` is heading into `box` (a submenu beside the
 * menu): it moved towards the box's side and stays inside the triangle from `from` to that
 * side's two corners, with a few px of slack.
 */
function headingInto(
  from: { x: number; y: number },
  to: { x: number; y: number },
  box: DOMRect,
): boolean {
  const left = box.left >= from.x - 4 ? box.left : box.right <= from.x + 4 ? box.right : null;
  if (left === null) return false;
  const towards = left > from.x ? to.x - from.x : from.x - to.x;
  if (towards <= 0) return false;
  const a = { x: left, y: box.top - 8 };
  const b = { x: left, y: box.bottom + 8 };
  const side = (
    p: { x: number; y: number },
    q: { x: number; y: number },
    r: { x: number; y: number },
  ) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = side(from, a, to);
  const d2 = side(a, b, to);
  const d3 = side(b, from, to);
  const negative = d1 < 0 || d2 < 0 || d3 < 0;
  const positive = d1 > 0 || d2 > 0 || d3 > 0;
  return !(negative && positive);
}

/**
 * How far `row` sits below the top of `panel`, in layout px: unlike its bounding box, without the
 * transforms of a panel still opening, less what it's scrolled by. Null when `panel` isn't among
 * its offset parents.
 */
function layoutTop(row: HTMLElement, panel: HTMLElement): number | null {
  let top = 0;
  let node: Element | null = row;
  while (node instanceof HTMLElement && node !== panel) {
    top += node.offsetTop;
    node = node.offsetParent;
    if (node instanceof HTMLElement) top += node.clientTop;
  }
  if (node !== panel) return null;
  for (let parent = row.parentElement; parent && parent !== panel; parent = parent.parentElement)
    top -= parent.scrollTop;
  return top;
}

const rectOf = ({ x, y, width, height }: Rect) => ({ left: x, top: y, width, height });

/** The panel's inset around its rows, a row's height and its line of text, px (styles.ts). */
const PANEL_INSET = 6;

interface Placement {
  readonly left: number;
  readonly top: number;
  readonly side: Side;
  readonly maxHeight: number;
}

/**
 * Where a panel of `size` goes for an `anchor`: on `side`, lined up by `align`, kept inside
 * `view` (the window, or what stands in for it: see `frameOf`). "over" starts the panel at the anchor's near edge, covering it (a menu over
 * its button, a context menu at the pointer); "beside" starts it past the far edge (a submenu
 * beside its row). It moves to the other side when that has more room than it needs and this one
 * hasn't, and is as tall as the room it has.
 */
export function placePanel(
  anchor: Rect,
  size: { width: number; height: number },
  side: Side,
  align: Align,
  offset: number,
  alignOffset: number,
  mode: "over" | "beside",
  view: { readonly width: number; readonly height: number } = frameOf(null),
): Placement {
  const { width: vw, height: vh } = view;
  const m = VIEWPORT_MARGIN;
  const vertical = side === "top" || side === "bottom";
  const start = vertical ? anchor.y : anchor.x;
  const length = vertical ? anchor.height : anchor.width;
  const extent = vertical ? vh : vw;
  const want = vertical ? size.height : size.width;
  // Where the panel's near edge goes on each side, and the room it has from there.
  const forward = mode === "over" ? start + offset : start + length + offset;
  const backward = mode === "over" ? start + length - offset : start - offset;
  const roomForward = extent - m - forward;
  const roomBackward = backward - m;
  const towardsEnd = side === "bottom" || side === "right";
  let forwardChosen = towardsEnd;
  if (towardsEnd && want > roomForward && roomBackward > roomForward) forwardChosen = false;
  if (!towardsEnd && want > roomBackward && roomForward > roomBackward) forwardChosen = true;
  const used = Math.max(0, Math.min(want, extent - 2 * m));
  let main = forwardChosen ? forward : backward - used;
  main = Math.min(Math.max(main, m), extent - m - used);
  // Across: lined up with the anchor, then kept in the window.
  const crossStart = vertical ? anchor.x : anchor.y;
  const crossLength = vertical ? anchor.width : anchor.height;
  const crossExtent = vertical ? vw : vh;
  const crossSize = vertical ? size.width : Math.min(size.height, crossExtent - 2 * m);
  let cross =
    align === "start"
      ? crossStart + alignOffset
      : align === "end"
        ? crossStart + crossLength - crossSize - alignOffset
        : crossStart + (crossLength - crossSize) / 2;
  cross = Math.min(Math.max(cross, m), crossExtent - m - crossSize);
  const chosen: Side = vertical
    ? forwardChosen
      ? "bottom"
      : "top"
    : forwardChosen
      ? "right"
      : "left";
  return vertical
    ? { left: cross, top: main, side: chosen, maxHeight: used }
    : { left: main, top: cross, side: chosen, maxHeight: crossSize };
}

/**
 * The menu's panel: floating glass that grows out of its trigger (or the pointer, for a context
 * menu), highlighting the row the pointer or keyboard is on. It renders over the whole
 * page, stays inside the window, and scrolls when taller than the room it has. Closes on Escape,
 * a click outside, Tab or a chosen item. Typing a row's first letters moves to it.
 */
export function GlassMenuPopup(props: GlassMenuPopupProps) {
  return <MenuPopup {...props} />;
}

interface PanelProps extends Omit<GlassMenuPopupProps, "container"> {
  /** A menu of commands, or the listbox of a select. Default: "menu". */
  role?: "menu" | "listbox";
  /** Align the selected option vertically over the trigger when opening. */
  alignItem?: boolean;
  /** Open beside the trigger and keep the trigger visible instead of morphing it away. */
  keepTrigger?: boolean;
}

/** Where the enclosing menu's panel renders; its submenus render there too. */
const PanelContainer = createContext<HTMLElement | null>(null);

/** A menu's panel or a select's listbox, over the page (see `GlassMenuPopup`). */
export function MenuPopup(props: PanelProps & { container?: HTMLElement | null }) {
  const menu = useMenu("GlassMenuPopup");
  const scene = useContext(SceneContext);
  const parent = useContext(PanelContainer);
  const [shown, setShown] = useState(menu.open);
  if (menu.open && !shown) setShown(true);
  const exit = useCallback(() => setShown(false), []);
  const { container, ...rest } = props;
  if (!shown) return null;
  // A submenu beside its row renders over the page too: inside its menu's scrolling content,
  // the content's mask and clipping would hide it, and its open motion would move it.
  const target =
    container ??
    (menu.sub ? parent : null) ??
    scene?.root ??
    (typeof document === "undefined" ? null : document.body);
  if (!target) return null;
  // Out of any group the trigger sits in: the panel is glass of its own, over the page.
  return createPortal(
    <GroupContext value={null}>
      <PanelContainer value={target}>
        <MenuPanel {...rest} onExited={exit} />
      </PanelContainer>
    </GroupContext>,
    target,
  );
}

function MenuPanel({
  side: sideProp = "bottom",
  align = "start",
  offset = 0,
  alignOffset = 0,
  material,
  tint,
  appearance,
  radius = 32,
  maxHeight = 532,
  width,
  style,
  children,
  onKeyDown,
  onPointerMove,
  onPointerLeave,
  ref,
  role = "menu",
  alignItem = false,
  keepTrigger = false,
  onExited,
  ...props
}: PanelProps & { onExited: () => void }) {
  const menu = useMenu("GlassMenuPopup");
  const scene = useGlassScene();
  const auto = sideProp === "auto";
  const side = sideProp === "auto" ? "bottom" : sideProp;
  const panel = useRef<HTMLDivElement | null>(null);
  const [active, setActive] = useState<HTMLElement | null>(null);
  /** Whether the menu is open now, for timers that outlive a render. */
  const openRef = useRef(menu.open);
  useIsomorphicLayoutEffect(() => {
    openRef.current = menu.open;
  }, [menu.open]);
  /** The row a waiting switch is for, and the pointer's last position. */
  const pending = useRef<HTMLElement | null>(null);
  const lastPoint = useRef<{ x: number; y: number } | null>(null);
  /** A row switch waiting out the safe path to an open submenu. */
  const switching = useRef<number | undefined>(undefined);
  /** Letters typed so far, and when the search started over. */
  const typed = useRef({ text: "", at: 0 });
  useEffect(() => () => clearTimeout(switching.current), []);
  const [sub, setSub] = useState<{ open: string | null; swapped: boolean; stacked: boolean }>({
    open: null,
    swapped: false,
    stacked: false,
  });
  const openSub = sub.open;
  const setOpenSub = useCallback(
    (id: string | null, stacked = false) =>
      setSub((current) =>
        current.open === id
          ? current
          : // Moving from one submenu's row to another's swaps them in place, without the
            // first shrinking away and the next growing in.
            { open: id, swapped: current.open !== null && id !== null, stacked },
      ),
    [],
  );
  const subHost = useMemo(
    () => ({
      // A closing menu's submenus close with it, in the same frame.
      openSub: menu.open ? openSub : null,
      swapped: sub.swapped,
      closing: !menu.open,
      setOpenSub,
    }),
    [openSub, sub.swapped, setOpenSub, menu.open],
  );
  /** This panel's own rows, not its submenus'. */
  const ownItems = (node: HTMLElement) =>
    [...node.querySelectorAll<HTMLElement>(itemSelector)].filter(
      (item) => item.closest("[data-lg-menu-popup]") === node,
    );
  const progress = useRef(createSpring());

  const content = useRef<HTMLDivElement | null>(null);
  const clip = useRef<HTMLDivElement | null>(null);
  const proxy = useRef<HTMLDivElement | null>(null);
  const [scrollCue, setScrollCue] = useState<{ readonly up: boolean; readonly down: boolean }>({
    up: false,
    down: false,
  });
  const syncScrollCue = useCallback(() => {
    const inner = content.current;
    if (!inner) return;
    const up = inner.scrollTop > 2;
    const down = inner.scrollTop + inner.clientHeight < inner.scrollHeight - 2;
    setScrollCue((prev) => (prev.up === up && prev.down === down ? prev : { up, down }));
  }, []);
  const setFaceHost = menu.setFaceHost;
  const faceHostRef = useCallback(
    (node: HTMLDivElement | null) => {
      proxy.current = node;
      setFaceHost(node);
    },
    [setFaceHost],
  );
  const geometry = useRef<PanelGeometry | null>(null);
  const morph = useRef<Morph | null>(null);
  /** The point the morph grows from (null: the trigger). */
  const grownFrom = useRef<Point | null>(null);
  /** Whether the panel has aligned scroll-to-selected for the current open cycle. */
  const alignedScroll = useRef(false);

  // The morph temporarily replaces the regular body. At rest the surface
  // follows layout on its own, including resizing and the CSS fallback.
  const { ref: surfaceRef, surface } = useGlassSurface({
    body: true,
    floating: true,
    liftable: !menu.sub,
    shadowLift: 1,
    material,
    tint,
    appearance,
    specular: false,
    radius,
    smoothing: undefined,
    labelsInGlass: false,
    bleed: undefined,
    overhang: undefined,
    overhangY: undefined,
    lensHeight: undefined,
  });
  const mergedRef = useMergedRef<HTMLDivElement>(panel, surfaceRef, ref);

  /** What the open panel's position is relative to; undefined until it's looked up. */
  const container = useRef<HTMLElement | null>(undefined);
  /** Where the panel is, written to its style; also read by the morph. */
  const place = useCallback(() => {
    const node = panel.current;
    const inner = content.current;
    if (!node || !inner) return;
    const anchorElement = menu.trigger.current;
    const point = menu.sub ? null : menu.point;
    if (container.current === undefined) container.current = fixedContainer(node);
    const frame = frameOf(container.current);
    let anchor: Rect | null = null;
    if (point) anchor = intoFrame(frame, { left: point.x, top: point.y, width: 0, height: 0 });
    else if (anchorElement) anchor = intoFrame(frame, anchorElement.getBoundingClientRect());
    if (!anchor) return;
    // On a toolbar the panel lies over the whole piece of glass, level with it, and starts at the
    // tool, or at the end of the glass for the tool there.
    const run =
      anchorElement && !point && !menu.sub && !keepTrigger && !scene?.error
        ? runOf(anchorElement)
        : null;
    const pill = run && intoFrame(frame, rectOf(inWindow(run.rect, run.bar)));
    const drop = pill && {
      x: anchor.x + anchor.width / 2,
      y: anchor.y + anchor.height / 2,
    };
    if (run && pill) {
      const held = (tool: HTMLElement | undefined) => !!tool?.contains(anchorElement);
      const ends = side === "top" || side === "bottom";
      const from = held(run.tools[0]);
      const to = held(run.tools.at(-1));
      const right = to && ends ? pill.x + pill.width : anchor.x + anchor.width;
      const left = from && ends ? pill.x : anchor.x;
      anchor = ends
        ? { x: left, width: right - left, y: pill.y, height: pill.height }
        : { ...anchor, x: pill.x, width: pill.width };
    }
    const parent = menu.stacked
      ? anchorElement?.closest<HTMLElement>("[data-lg-menu-popup]")
      : null;
    if (parent && anchorElement) {
      // Use layout coordinates even when the parent is still expanding or receding.
      const scroller = anchorElement.closest<HTMLElement>("[data-lg-menu-content]");
      const rowTop =
        scroller && anchorElement.offsetParent === scroller
          ? parent.offsetTop + anchorElement.offsetTop - scroller.scrollTop
          : anchor.y;
      anchor = { ...anchor, x: parent.offsetLeft, width: parent.offsetWidth, y: rowTop - 10 };
      node.style.width = `${anchor.width}px`;
    } else if (menu.sub && anchorElement) {
      // Beside its row, measured from the menu's edge rather than the row's inset one, and from
      // layout: while the menu opens, its rows are still scaled and shifted on their way in.
      const edge = anchorElement.closest<HTMLElement>("[data-lg-menu-popup]");
      if (edge) {
        const box = intoFrame(frame, edge.getBoundingClientRect());
        const top = layoutTop(anchorElement, edge);
        anchor = {
          x: box.x,
          width: box.width,
          y: top === null ? anchor.y : box.y + top,
          height: anchorElement.offsetHeight,
        };
      }
    }
    // Before measuring: a panel may be at least as wide as its trigger.
    const anchorWidth = `${anchor.width}px`;
    if (node.style.getPropertyValue("--lg-anchor-width") !== anchorWidth)
      node.style.setProperty("--lg-anchor-width", anchorWidth);
    const size = { width: node.offsetWidth, height: Math.min(maxHeight, inner.scrollHeight) };
    const rtl = getComputedStyle(node).direction === "rtl";
    const logical =
      rtl && (side === "bottom" || side === "top") && align !== "center"
        ? align === "start"
          ? "end"
          : "start"
        : align;
    const upwards = auto && anchor.y + anchor.height > frame.height - anchor.y;
    const next = placePanel(
      anchor,
      size,
      parent ? "bottom" : upwards ? "top" : side,
      point || parent ? "start" : logical,
      point || parent ? 0 : offset,
      parent ? 0 : menu.sub ? alignOffset - PANEL_INSET : alignOffset,
      (menu.sub && !parent) || keepTrigger ? "beside" : "over",
      frame,
    );
    if (menu.sub)
      node.style.transformOrigin = parent ? "50% 0%" : next.side === "left" ? "100% 0%" : "0% 0%";
    const left = Math.round(next.left);
    let placedTop = next.top;
    if (parent) {
      placedTop = Math.min(
        Math.max(VIEWPORT_MARGIN, anchor.y),
        frame.height - VIEWPORT_MARGIN - next.maxHeight,
      );
    } else if (alignItem && !menu.sub && !point && !keepTrigger) {
      const selected =
        inner.querySelector<HTMLElement>('[role="option"][aria-selected="true"]') ??
        inner.querySelector<HTMLElement>('[role="option"]:not([aria-disabled="true"])');
      if (selected) {
        if (!alignedScroll.current && inner.scrollHeight > next.maxHeight) {
          alignedScroll.current = true;
          inner.scrollTop = Math.max(
            0,
            Math.min(
              inner.scrollHeight - next.maxHeight,
              selected.offsetTop + selected.offsetHeight / 2 - next.maxHeight / 2,
            ),
          );
        }
        const rowCenter = selected.offsetTop + selected.offsetHeight / 2 - inner.scrollTop;
        const desired = anchor.y + anchor.height / 2 - rowCenter;
        placedTop = Math.min(
          Math.max(VIEWPORT_MARGIN, desired),
          frame.height - VIEWPORT_MARGIN - next.maxHeight,
        );
      }
    }
    const top = Math.round(placedTop);
    const nextLeft = `${left}px`;
    const nextTop = `${top}px`;
    const nextMaxHeight = `${Math.floor(next.maxHeight)}px`;
    if (node.style.left !== nextLeft) node.style.left = nextLeft;
    if (node.style.top !== nextTop) node.style.top = nextTop;
    if (node.style.maxHeight !== nextMaxHeight) node.style.maxHeight = nextMaxHeight;
    if (node.dataset.side !== next.side) node.dataset.side = next.side;
    const panelRect = { x: 0, y: 0, width: size.width, height: Math.floor(next.maxHeight) };
    const source = pill ?? anchor;
    let buttonRect: Rect = { ...source, x: source.x - left, y: source.y - top };
    if (keepTrigger) {
      // Seed the drop from the panel's edge nearest the trigger so it blooms out without clipping.
      const cx = Math.min(panelRect.width, Math.max(0, buttonRect.x + buttonRect.width / 2));
      const cy = Math.min(panelRect.height, Math.max(0, buttonRect.y + buttonRect.height / 2));
      buttonRect =
        next.side === "bottom"
          ? { x: cx, y: 0, width: 0, height: 0 }
          : next.side === "top"
            ? { x: cx, y: panelRect.height, width: 0, height: 0 }
            : next.side === "right"
              ? { x: 0, y: cy, width: 0, height: 0 }
              : { x: panelRect.width, y: cy, width: 0, height: 0 };
    }
    geometry.current = {
      panel: panelRect,
      button: buttonRect,
      side: next.side,
      drop: drop ? { x: drop.x - left, y: drop.y - top } : undefined,
    };
    if (!menu.sub && !point && !keepTrigger && anchorElement)
      syncFaceProxy(proxy.current, geometry.current.button, anchorElement);
    syncScrollCue();
  }, [
    menu.sub,
    menu.stacked,
    menu.trigger,
    menu.point,
    side,
    align,
    offset,
    alignOffset,
    maxHeight,
    alignItem,
    keepTrigger,
    auto,
    scene,
    syncScrollCue,
  ]);

  const portals = useContext(PopoverPortals);
  useIsomorphicLayoutEffect(() => {
    const node = panel.current;
    if (!portals || !node || menu.point) return;
    portals.add(node);
    return () => {
      portals.delete(node);
    };
  }, [portals, menu.point]);

  // Placed before it paints, and again whenever the page under it moves or it changes size.
  useIsomorphicLayoutEffect(() => {
    container.current = undefined;
    place();
    let frame = 0;
    const again = (event?: Event) => {
      if (frame || event?.target === content.current || (event && internalScroll(event))) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        place();
      });
    };
    window.addEventListener("resize", again, { passive: true });
    window.addEventListener("scroll", again, { capture: true, passive: true });
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => again()) : null;
    if (observer) {
      if (content.current) observer.observe(content.current);
      if (menu.trigger.current) observer.observe(menu.trigger.current);
    }
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", again);
      window.removeEventListener("scroll", again, { capture: true });
      observer?.disconnect();
    };
  }, [place, menu.trigger]);

  const popupTint = useRef(tint);
  useIsomorphicLayoutEffect(() => {
    popupTint.current = tint;
  }, [tint]);

  useIsomorphicLayoutEffect(() => {
    if (menu.sub) return;
    const node = panel.current;
    const mask = clip.current;
    const inner = content.current;
    const trigger = menu.trigger.current;
    if (!node || !trigger || !mask || !inner) return;
    const opening = menu.open;
    const point = menu.point;
    // Asked for somewhere new (another right-click, even while it closes): it grows from there
    // afresh rather than turning back where it was.
    if (opening && point !== grownFrom.current) {
      morph.current = null;
      setActive(null);
      setOpenSub(null);
    }
    grownFrom.current = point;
    const state = (morph.current ??= createMorph());
    return animatePanelMorph({
      state,
      opening,
      geometry,
      trigger,
      mask,
      inner,
      proxy,
      scene,
      surface,
      radius,
      replace: !point && !keepTrigger,
      run: point || keepTrigger || scene?.error ? null : runOf(trigger),
      kicked: !point && !keepTrigger,
      popupTint,
      onClosed() {
        morph.current = null;
        onExited();
      },
    });
  }, [
    menu.open,
    menu.sub,
    menu.trigger,
    menu.point,
    scene,
    radius,
    surface,
    place,
    role,
    setOpenSub,
    keepTrigger,
    onExited,
  ]);

  useIsomorphicLayoutEffect(() => {
    if (menu.sub) return;
    const trigger = menu.trigger.current;
    return () => {
      if (trigger) resetTrigger(trigger);
    };
  }, [menu.sub, menu.trigger]);

  // The back row repeats the trigger. Keep just one copy visible through dismissal.
  useIsomorphicLayoutEffect(() => {
    const row = menu.trigger.current;
    if (!menu.stacked || !row || !scene?.controllers) return;
    row.setAttribute("data-lg-stack-source", "");
    return () => row.removeAttribute("data-lg-stack-source");
  }, [menu.stacked, menu.trigger, scene]);

  useIsomorphicLayoutEffect(() => {
    if (!menu.sub) return;
    if (menu.open && scene?.controllers && !scene.error && !surface) return;
    const node = panel.current;
    if (!node) return;
    const target = menu.open ? 1 : 0;
    const params = menu.stacked
      ? { dampingRatio: 0.86, response: menu.open ? 0.4 : 0.25 }
      : menu.open
        ? OPEN
        : CLOSE;
    const state = progress.current;
    const parent =
      (menu.stacked && menu.trigger.current?.closest<HTMLElement>("[data-lg-menu-popup]")) || null;
    const labels = parent?.querySelector<HTMLElement>(":scope > [data-lg-menu-clip]") ?? null;
    const releaseParent = () => {
      if (parent) parent.style.scale = "";
      if (labels) labels.style.opacity = "";
    };
    if (scene?.controllers && !scene.error && surface && clip.current) {
      const dismissing = !!menu.dismissing && !menu.open;
      if (!prefersReducedMotion() && (dismissing || !menu.instant)) {
        if (!dismissing) springTo(state, target, params);
        return animateSubmenu({
          state,
          opening: menu.open,
          dismissing,
          stacked: !!menu.stacked,
          geometry,
          scene,
          surface,
          mask: clip.current,
          parent,
          labels,
          row: menu.stacked ? menu.trigger.current : null,
          radius,
          onClosed: onExited,
        });
      }
    }
    let last = performance.now();
    // Selection dismisses the entire stack. Fade the child on the parent's
    // clock rather than starting another glass morph or a compositor timeline.
    if (menu.dismissing && parent && labels && !prefersReducedMotion() && !scene?.error) {
      const start = last;
      const depth = Math.max(0, Math.min(1, state.value));
      const origin = node.style.transformOrigin;
      node.style.transformOrigin = "50% 30%";
      const draw = (t: number) => {
        const ease = cubicBezier([0.22, 0.62, 0.34, 1], t);
        node.style.opacity = String(Math.min(1, depth * 4) * (1 - ease));
        node.style.transform = `translateY(${-10 * ease}px) scale(${1 - 0.16 * ease})`;
        labels.style.opacity = String((1 - depth * 0.5) * (1 - t));
        parent.style.scale = String(1 - depth * 0.03125 * (1 - t));
      };
      draw(0);
      const stop = runMotion(scene, (now) => {
        const t = Math.max(0, Math.min(1, (now - start) / DISMISS_MS));
        draw(t);
        if (t < 1) return true;
        springSet(state, 0);
        onExited();
        return false;
      });
      return () => {
        stop();
        node.style.transform = "";
        node.style.transformOrigin = origin;
        releaseParent();
      };
    }
    const apply = () => {
      const p = state.value;
      const at = geometry.current;
      if (menu.stacked && at && clip.current) {
        // Drive the parent and child from one spring, including during a reversal.
        // A separate CSS transition forces the scene to track a second animation.
        recede(parent, labels, p);
        const { box, alpha } = submenuFrame(p, at, true, radius);
        surface?.setShapes([menuBody(box, radius, 0, alpha)], "stack");
        clip.current.style.clipPath =
          p >= 1 ? "" : `inset(0 ${box.x}px ${at.panel.height - box.height}px round ${radius}px)`;
        node.style.opacity = String(Math.min(1, Math.max(0, p * 4)));
        return;
      }
      const scale = SEED + (1 - SEED) * p;
      // At rest it has no scale: even a near-identity one rounds its text and icons differently.
      node.style.scale = Math.abs(scale - 1) < 1e-3 ? "" : String(scale);
      node.style.opacity = p >= 1 ? "" : String(Math.max(0, Math.min(1, p * 2.2)));
      if (clip.current)
        clip.current.style.opacity = String(Math.min(1, Math.max(0, (p - 0.45) / 0.45)));
    };
    if (prefersReducedMotion() || menu.instant || scene?.error) {
      springSet(state, target);
      apply();
      releaseParent();
      if (menu.open) {
        surface?.setShapes([], "stack");
        if (clip.current) clip.current.style.clipPath = "";
      }
      if (!menu.open) onExited();
      return;
    }
    springTo(state, target, params);
    const tick = (now: number) => {
      const moving = stepSpring(state, Math.max(0, (now - last) / 1000));
      last = Math.max(last, now);
      apply();
      if (!moving) {
        releaseParent();
        if (menu.open && menu.stacked) surface?.setShapes([], "stack");
        if (!menu.open) onExited();
        return false;
      }
      return true;
    };
    apply();
    const stop = runMotion(scene, tick, true);
    return () => {
      stop();
      releaseParent();
    };
  }, [
    menu.open,
    menu.instant,
    menu.dismissing,
    menu.sub,
    menu.stacked,
    menu.trigger,
    scene,
    surface,
    radius,
    onExited,
  ]);

  const covered = menu.open && sub.stacked;
  const moveTo = useCallback((target: HTMLElement | undefined) => {
    if (!target) return;
    panel.current?.removeAttribute("data-lg-pointer");
    target.focus({ preventScroll: true });
    const scroller = content.current;
    if (scroller) {
      const top = target.offsetTop - PANEL_INSET;
      const bottom = target.offsetTop + target.offsetHeight + PANEL_INSET;
      if (top < scroller.scrollTop) scroller.scrollTop = top;
      else if (bottom > scroller.scrollTop + scroller.clientHeight)
        scroller.scrollTop = bottom - scroller.clientHeight;
    }
    setActive(target);
  }, []);

  // Focus on open, and close on a press outside.
  useEffect(() => {
    if (!menu.open) return;
    const node = panel.current;
    if (!node) return;
    const items = () => ownItems(node);
    const focus = menu.focusOnOpen.current;
    menu.focusOnOpen.current = null;
    if (focus === "first" || focus === "last" || focus === "selected") {
      const rows = items().filter((item) => !item.hasAttribute("data-lg-menu-back"));
      const target =
        (focus === "selected" &&
          rows.find((row) => row.getAttribute("aria-selected") === "true")) ||
        rows.at(focus === "last" ? -1 : 0);
      if (target) moveTo(target);
      else node.focus({ preventScroll: true });
    } else if (focus !== "none") node.focus({ preventScroll: true });
  }, [menu.open, menu.focusOnOpen, moveTo]);

  useEffect(() => {
    if (!menu.open || (menu.sub && !menu.stacked)) return;
    const node = panel.current;
    if (!node) return;
    const outside = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || node.contains(target)) return;
      const popup = target.closest<HTMLElement>("[data-lg-menu-popup]");
      if (popup?.dataset.lgMenuTree === menu.rootId) {
        if (menu.stacked && popup.contains(menu.trigger.current)) menu.setOpen(false, "trigger");
        return;
      }
      if (menu.sub || (menu.point === null && menu.trigger.current?.contains(target))) return;
      if (event.pointerType === "touch") swallowClick();
      menu.setOpen(false);
    };
    const away = () => {
      if (!menu.sub && !document.hasFocus()) menu.setOpen(false);
    };
    document.addEventListener("pointerdown", outside, { capture: true, passive: true });
    window.addEventListener("blur", away, { passive: true });
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("blur", away);
    };
  }, [menu]);

  useEffect(() => {
    if (menu.open) return;
    alignedScroll.current = false;
    clearTimeout(switching.current);
    switching.current = undefined;
    pending.current = null;
    lastPoint.current = null;
    typed.current = { text: "", at: 0 };
    setActive(null);
    setOpenSub(null);
  }, [menu.open, setOpenSub]);

  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const node = panel.current;
    if (event.defaultPrevented || !node) return;
    // Keys in a submenu are the submenu's.
    if ((event.target as Element).closest?.("[data-lg-menu-popup]") !== node) return;
    const items = ownItems(node);
    const current = items.findIndex((item) => item === document.activeElement);
    let next: number | null = null;
    const rtl = getComputedStyle(node).direction === "rtl";
    const horizontal = items[current]?.closest("[data-lg-menu-actions]");
    if (horizontal && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault();
      const group = items.filter((item) => horizontal.contains(item));
      const delta = (event.key === "ArrowRight") !== rtl ? 1 : -1;
      moveTo(group[(group.indexOf(items[current]!) + delta + group.length) % group.length]);
      return;
    }
    switch (event.key) {
      case "ArrowDown":
        next = current < 0 ? 0 : current + 1;
        break;
      case "ArrowUp":
        next = current < 0 ? items.length - 1 : current - 1;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = items.length - 1;
        break;
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        menu.setOpen(false, "trigger");
        return;
      case "ArrowLeft":
      case "ArrowRight":
        if (!menu.sub || (event.key === "ArrowRight") !== rtl) return;
        event.preventDefault();
        menu.setOpen(false, "trigger");
        return;
      case "Tab":
        menu.closeAll();
        return;
      default: {
        // Typing a row's first letters moves to it.
        if (event.key.length !== 1 || event.metaKey || event.ctrlKey || event.altKey) return;
        const now = performance.now();
        const search = typed.current;
        const letter = event.key.toLocaleLowerCase();
        search.text =
          now - search.at > TYPEAHEAD_MS || search.text === letter ? letter : search.text + letter;
        search.at = now;
        if (search.text === " ") return;
        const label = (item: HTMLElement) =>
          (item.dataset.lgLabel ?? item.textContent ?? "").trim().toLowerCase();
        const from = current;
        const order = [...items.slice(from + (search.text.length === 1 ? 1 : 0)), ...items];
        const found = order.find((item) => label(item).startsWith(search.text));
        if (found) {
          event.preventDefault();
          moveTo(found);
        }
        return;
      }
    }
    event.preventDefault();
    moveTo(items[(next + items.length) % items.length]);
  };

  return (
    <div
      {...props}
      ref={mergedRef}
      id={menu.popupId}
      role={role}
      aria-labelledby={
        props["aria-label"] ? undefined : (props["aria-labelledby"] ?? menu.triggerId)
      }
      inert={!menu.open}
      data-lg-menu-tree={menu.rootId}
      data-lg-menu-subpanel={menu.sub ? "" : undefined}
      data-lg-menu-covered={covered ? "" : undefined}
      data-lg-menu-stacked={menu.stacked ? "" : undefined}
      tabIndex={-1}
      data-lg-menu-popup=""
      data-side={side}
      style={{
        position: "fixed",
        left: 0,
        top: 0,
        zIndex: 50,
        // While it closes, the panel lets the pointer through to what is beneath.
        pointerEvents: menu.open ? undefined : "none",
        transformOrigin: menu.sub
          ? undefined
          : align === "end"
            ? "100% 0%"
            : align === "center"
              ? "50% 0%"
              : "0% 0%",
        width,
        borderRadius: radius,
        ["--lg-menu-radius" as string]: `${radius}px`,
        ...style,
      }}
      onKeyDown={chain(keyDown, onKeyDown)}
      onPointerMove={chain((event: ReactPointerEvent<HTMLDivElement>) => {
        // A closing menu's rows don't answer the pointer: crossing them must not open anything.
        if (!menu.open || covered || event.pointerType === "touch") return;
        const point = { x: event.clientX, y: event.clientY };
        const previous = lastPoint.current;
        lastPoint.current = point;
        const target = event.target instanceof Element ? event.target : null;
        // Reaching the open submenu keeps it: the pointer was on its way there.
        if (target && target.closest("[data-lg-menu-popup]") !== panel.current) {
          clearTimeout(switching.current);
          switching.current = undefined;
          pending.current = null;
          return;
        }
        const item = target?.closest<HTMLElement>(itemSelector) ?? null;
        if (!item && !openSub) setActive(null);
        if (!item || item === active) {
          // Back on the active row: a switch that was waiting is dropped.
          if (item === active) {
            clearTimeout(switching.current);
            switching.current = undefined;
            pending.current = null;
          }
          return;
        }
        // Already waiting to switch to this row: let the wait run, don't restart it.
        if (pending.current === item) return;
        const go = () => {
          switching.current = undefined;
          pending.current = null;
          if (!openRef.current) return;
          panel.current?.setAttribute("data-lg-pointer", "");
          setActive(item);
          item.focus({ preventScroll: true });
          // Moving onto another row closes an open submenu; its own row opens it again.
          const id = item.hasAttribute("data-lg-menu-stack")
            ? null
            : (item.dataset.lgSubmenu ?? null);
          if (id !== openSub) setOpenSub(id);
        };
        clearTimeout(switching.current);
        switching.current = undefined;
        pending.current = null;
        // A safe path: with a submenu open, a row is only held back while the pointer is
        // heading into the submenu (inside the triangle from where it was to the submenu's near
        // edge); moving any other way switches at once. The submenu renders over the page, not
        // inside this panel, so it's found by its id.
        const root = panel.current?.getRootNode();
        const submenu =
          openSub !== null &&
          item.dataset.lgSubmenu !== openSub &&
          (root instanceof Document || root instanceof ShadowRoot)
            ? root.getElementById(`${openSub}-popup`)
            : null;
        if (submenu && previous && headingInto(previous, point, submenu.getBoundingClientRect())) {
          pending.current = item;
          switching.current = window.setTimeout(go, SWITCH_DELAY);
        } else go();
      }, onPointerMove)}
      onPointerLeave={chain(() => {
        clearTimeout(switching.current);
        switching.current = undefined;
        pending.current = null;
        // The row of an open submenu stays lit while the pointer is in the submenu.
        if (openSub !== null || !menu.open || panel.current?.matches(":focus-within") === false)
          return;
        setActive(null);
        panel.current?.focus({ preventScroll: true });
      }, onPointerLeave)}
    >
      <SurfaceContext value={surface}>
        <SubHost value={subHost}>
          {!menu.sub && !menu.point && !keepTrigger && Boolean(scene && !scene.error) && (
            <div
              ref={faceHostRef}
              data-lg-menu-face-proxy=""
              data-lg-ignore=""
              aria-hidden="true"
            />
          )}
          {/* Labels are composited by the browser. Recapturing them while they move
              wastes work and makes the submenu refract a second copy of the text. */}
          <div ref={clip} inert={covered} data-lg-menu-clip="" data-lg-ignore="">
            {scrollCue.up && (
              <div
                data-lg-scroll-cue="up"
                aria-hidden="true"
                onClick={() => content.current?.scrollBy({ top: -140, behavior: "smooth" })}
              >
                <svg viewBox="0 0 16 16">
                  <path d="M4.5 9.75 8 6.25l3.5 3.5" />
                </svg>
              </div>
            )}
            <div
              ref={content}
              data-lg-menu-content=""
              data-scroll-top={scrollCue.up ? "" : undefined}
              data-scroll-bottom={scrollCue.down ? "" : undefined}
              onScroll={syncScrollCue}
            >
              <RowHighlight target={covered || !menu.open ? null : active} />
              {menu.stacked && (
                <>
                  <div
                    data-lg-menu-back=""
                    data-lg-menu-item=""
                    role="menuitem"
                    tabIndex={-1}
                    onClick={() => menu.setOpen(false, "trigger")}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        menu.setOpen(false, "trigger");
                      }
                    }}
                  >
                    {menu.back}
                    <svg data-lg-menu-chevron="" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M5 9L12 16L19 9" />
                    </svg>
                  </div>
                  <GlassMenuSeparator />
                </>
              )}
              {children}
            </div>
            {scrollCue.down && (
              <div
                data-lg-scroll-cue="down"
                aria-hidden="true"
                onClick={() => content.current?.scrollBy({ top: 140, behavior: "smooth" })}
              >
                <svg viewBox="0 0 16 16">
                  <path d="M4.5 6.25 8 9.75l3.5-3.5" />
                </svg>
              </div>
            )}
          </div>
        </SubHost>
      </SurfaceContext>
    </div>
  );
}

// Light only the target row. A travelling pill sweeps across unrelated
// actions, especially when entering the horizontal action group.
function RowHighlight({ target }: { target: HTMLElement | null }) {
  useIsomorphicLayoutEffect(() => {
    if (!target) return;
    target.setAttribute("data-lg-menu-active", "");
    if (target.dataset.lgTint) target.style.setProperty("--lg-row-tint", target.dataset.lgTint);
    return () => {
      target.removeAttribute("data-lg-menu-active");
      target.style.removeProperty("--lg-row-tint");
    };
  }, [target]);
  return null;
}

export interface GlassMenuItemProps extends Omit<
  ComponentPropsWithRef<"div">,
  "role" | "onSelect"
> {
  /**
   * Called when the item is chosen; the menu closes after unless it calls `preventDefault` (or
   * `closeOnSelect` is false).
   */
  onSelect?: (event: Event) => void;
  /** Close the menu once the item is chosen. Default: true. */
  closeOnSelect?: boolean;
  disabled?: boolean;
  /** A symbol before the label. */
  icon?: ReactNode;
  /** A second line of supporting text. */
  subtitle?: ReactNode;
  /** Use the destructive action color. Default: false. */
  destructive?: boolean;
  /** Text at the end of the row, such as a shortcut. */
  detail?: ReactNode;
  /** A choice among several (`menuitemradio`), an on/off choice (`menuitemcheckbox`), or neither. */
  role?: "menuitem" | "menuitemradio" | "menuitemcheckbox";
  /** For a radio or checkbox item: chosen. It shows a leading checkmark. */
  checked?: boolean;
  /** The row for what's open now (the current page): it rests on a pill of its own. */
  current?: boolean;
  /** The color of the pill under the row when it is lit, such as a faint red for a destructive row. */
  tint?: string | null;
  /** The text typing a row's first letters matches. Default: the row's text. */
  label?: string;
  /** Render this element as the row (a link), with the item's props merged into it. */
  render?: ReactElement;
}

/** One row of the menu. */
export function GlassMenuItem({
  onSelect,
  closeOnSelect = true,
  disabled = false,
  icon,
  subtitle,
  destructive,
  detail,
  role = "menuitem",
  checked,
  current,
  tint,
  label,
  render,
  children,
  onClick,
  onKeyDown,
  ref,
  ...props
}: GlassMenuItemProps) {
  const menu = useMenu("GlassMenuItem");
  const press = useActionPress(disabled, "row");
  const row = useRef<HTMLElement | null>(null);
  const mergedRef = useMergedRef<HTMLElement>(row, ref, refOf(render));
  const choose = () => {
    if (disabled) return;
    const event = new Event("select", { cancelable: true });
    onSelect?.(event);
    if (closeOnSelect && !event.defaultPrevented) menu.closeAll();
  };
  const own = {
    role,
    tabIndex: -1,
    "aria-checked": role === "menuitem" ? undefined : (checked ?? false),
    "aria-disabled": disabled || undefined,
    "aria-current": current ? ("page" as const) : undefined,
    "data-lg-menu-item": "",
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => {
      props.onPointerDown?.(event);
      press(event);
    },
    "data-lg-menu-destructive": destructive ? "" : undefined,
    "data-lg-menu-current": current ? "" : undefined,
    "data-lg-tint": tint ?? undefined,
    "data-lg-label": label ?? (typeof children === "string" ? children : undefined),
    onClick: chain(
      (event: MouseEvent<HTMLElement>) => {
        if (disabled) {
          event.preventDefault();
          return;
        }
        if (!event.defaultPrevented) choose();
      },
      disabled ? undefined : onClick,
    ),
    onKeyDown: chain(
      (event: KeyboardEvent<HTMLElement>) => {
        if (!event.defaultPrevented && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          row.current?.click();
        }
      },
      disabled ? undefined : onKeyDown,
    ),
  };
  const inner = (
    <>
      {icon !== undefined && (
        <span data-lg-menu-icon="" aria-hidden="true">
          {icon}
        </span>
      )}
      <span data-lg-menu-label="">
        {children}
        {subtitle != null && <span data-lg-menu-subtitle="">{subtitle}</span>}
      </span>
      {detail !== undefined && <span data-lg-menu-detail="">{detail}</span>}
      {role !== "menuitem" && (
        <svg data-lg-menu-check="" viewBox="0 0 24 24" aria-hidden="true">
          {checked && <path d="M5 14L8.5 17.5L19 6.5" />}
        </svg>
      )}
    </>
  );
  if (render && isValidElement(render)) {
    const merged = mergeProps(propsOf(render), { ...props, ...own });
    if (disabled) {
      merged.onClick = own.onClick;
      merged.onKeyDown = own.onKeyDown;
    }
    return cloneElement(asAny(render), { ...merged, ref: mergedRef }, inner);
  }
  return (
    <div {...props} {...own} ref={mergedRef}>
      {inner}
    </div>
  );
}

/** A horizontal strip of equally sized icon and label actions. */
export function GlassMenuActions(props: ComponentPropsWithRef<"div">) {
  return <div role="group" data-lg-menu-actions="" {...props} />;
}

/** A small title over a group of items. */
export function GlassMenuHeading(props: ComponentPropsWithRef<"div">) {
  return <div role="presentation" data-lg-menu-heading="" {...props} />;
}

/** A rule between groups of items. */
export function GlassMenuSeparator(props: ComponentPropsWithRef<"div">) {
  return <div role="separator" data-lg-menu-separator="" {...props} />;
}

export interface GlassMenuSubmenuProps extends ComponentPropsWithRef<"div"> {
  /** Expand over the row or open a separate panel beside it. Default: "stack". */
  presentation?: "stack" | "side";
  /** Called when the submenu opens or closes. */
  onOpenChange?: (open: boolean) => void;
}

/** A nested menu that expands in place by default. */
export function GlassMenuSubmenu({
  onOpenChange,
  presentation = "stack",
  children,
  ...props
}: GlassMenuSubmenuProps) {
  const parent = useMenu("GlassMenuSubmenu");
  const host = useContext(SubHost);
  const id = useId();
  const changed = useRef(onOpenChange);
  useIsomorphicLayoutEffect(() => {
    changed.current = onOpenChange;
  }, [onOpenChange]);
  const trigger = useRef<HTMLElement | null>(null);
  const focusOnOpen = useRef<FocusOnOpen | null>(null);
  const open = host?.openSub === id;
  const stacked = presentation === "stack";
  const header = Children.toArray(children).find(
    (part): part is ReactElement<GlassMenuSubmenuTriggerProps> =>
      isValidElement(part) && part.type === GlassMenuSubmenuTrigger,
  )?.props;
  const restore = useRef(false);
  useIsomorphicLayoutEffect(() => {
    if (!open && restore.current) {
      restore.current = false;
      trigger.current?.focus({ preventScroll: true });
    }
  }, [open]);
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current === open) return;
    wasOpen.current = open;
    changed.current?.(open);
  }, [open]);
  const setOpen = useCallback(
    (next: boolean, focus?: FocusOnOpen | "trigger") => {
      if (next) focusOnOpen.current = focus === "trigger" ? null : (focus ?? "none");
      restore.current = !next && focus === "trigger";
      host?.setOpenSub(next ? id : null, next && stacked);
    },
    [host, id, stacked],
  );
  const context = useMemo<MenuContext>(
    () => ({
      open,
      setOpen,
      closeAll: parent.closeAll,
      sub: true,
      rootId: parent.rootId,
      stacked,
      dismissing: host?.closing,
      back: (
        <>
          {header?.icon && (
            <span data-lg-menu-icon="" aria-hidden="true">
              {header.icon}
            </span>
          )}
          <span data-lg-menu-label="">{header?.children ?? "Back"}</span>
        </>
      ),
      instant: (host?.swapped ?? false) || (host?.closing ?? false),
      triggerId: `${id}-trigger`,
      popupId: `${id}-popup`,
      trigger,
      point: null,
      focusOnOpen,
      setFaceHost: () => {},
    }),
    [
      open,
      setOpen,
      parent.rootId,
      parent.closeAll,
      host?.swapped,
      host?.closing,
      id,
      header,
      stacked,
    ],
  );
  return (
    <div data-lg-menu-submenu="" {...props}>
      <Context value={context}>
        <FaceHostContext value={null}>{children}</FaceHostContext>
      </Context>
    </div>
  );
}

export interface GlassMenuSubmenuTriggerProps extends Omit<
  GlassMenuItemProps,
  "onSelect" | "role" | "closeOnSelect" | "checked" | "render"
> {}

/** The row that opens a submenu: its label, the value it holds (`detail`) and a chevron. */
export function GlassMenuSubmenuTrigger({
  icon,
  subtitle,
  destructive,
  detail,
  disabled = false,
  tint,
  label,
  current,
  children,
  ref,
  onClick,
  onKeyDown,
  ...props
}: GlassMenuSubmenuTriggerProps) {
  const menu = useMenu("GlassMenuSubmenuTrigger");
  const press = useActionPress(disabled, "row");
  const mergedRef = useMergedRef<HTMLDivElement>(
    menu.trigger as React.RefObject<HTMLDivElement | null>,
    ref,
  );
  const sub = menu.popupId.slice(0, -"-popup".length);
  return (
    <div
      role="menuitem"
      tabIndex={-1}
      aria-haspopup="menu"
      aria-expanded={menu.open}
      aria-controls={menu.open ? menu.popupId : undefined}
      aria-disabled={disabled || undefined}
      id={menu.triggerId}
      data-lg-menu-item=""
      data-lg-menu-subtrigger=""
      data-lg-menu-destructive={destructive ? "" : undefined}
      data-lg-menu-stack={menu.stacked ? "" : undefined}
      data-lg-submenu={sub}
      data-lg-menu-open={menu.open ? "" : undefined}
      data-lg-menu-current={current ? "" : undefined}
      data-lg-tint={tint ?? undefined}
      data-lg-label={label}
      {...props}
      ref={mergedRef}
      onPointerDown={(event) => {
        props.onPointerDown?.(event);
        press(event);
      }}
      onClick={chain(
        (event: MouseEvent<HTMLDivElement>) => {
          if (!disabled && !event.defaultPrevented)
            menu.setOpen(!menu.open, menu.stacked ? "panel" : "none");
        },
        disabled ? undefined : onClick,
      )}
      onKeyDown={chain(
        (event: KeyboardEvent<HTMLDivElement>) => {
          if (disabled || event.defaultPrevented) return;
          const forward =
            getComputedStyle(event.currentTarget).direction === "rtl" ? "ArrowLeft" : "ArrowRight";
          if (event.key === forward || event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            menu.setOpen(true, "first");
          }
        },
        disabled ? undefined : onKeyDown,
      )}
    >
      {icon !== undefined && (
        <span data-lg-menu-icon="" aria-hidden="true">
          {icon}
        </span>
      )}
      <span data-lg-menu-label="">
        {children}
        {subtitle != null && <span data-lg-menu-subtitle="">{subtitle}</span>}
      </span>
      {detail !== undefined && <span data-lg-menu-detail="">{detail}</span>}
      <svg data-lg-menu-chevron="" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M9 6L15 12L9 18" />
      </svg>
    </div>
  );
}

export interface GlassMenuSubmenuPopupProps extends Omit<
  GlassMenuPopupProps,
  "align" | "container"
> {
  /** Which side of its row it opens on; it moves to the other when there's no room. Default: "right". */
  side?: "left" | "right";
  /**
   * In side presentation, how far the panel sits past its menu's edge, px. Default: -8: like a
   * desktop context menu's, it overlaps the menu a little.
   */
  offset?: number;
}

/** The nested panel. In side presentation its first row lines up with its trigger. */
export function GlassMenuSubmenuPopup({
  side = "right",
  offset = -8,
  ...props
}: GlassMenuSubmenuPopupProps) {
  return <GlassMenuPopup side={side} align="start" offset={offset} {...props} />;
}
