import {
  contentBlur,
  morphFrame,
  retarget,
  setFilter,
  stepMorph,
  type Morph,
} from "../motion/menu";
import type { Rect, Rgba } from "../protocol";
import type { GlassScene, GlassSurfaceHandle } from "../scene/scene";
import { pressBodies, prefersReducedMotion, runMotion } from "./hooks";

export type PanelGeometry = Pick<Parameters<typeof morphFrame>[1], "panel" | "button" | "side">;

type MorphView = ReturnType<typeof morphFrame>;

/** Matches `GlassSelectTrigger`'s default invalid tint so the morphing trigger stays red-tinted. */
const INVALID_SELECT_TINT: Rgba = [1, 59 / 255, 48 / 255, 0.1];

export function menuBody(
  rect: Rect,
  radius: number,
  merge: number,
  alpha = 1,
  tint: Rgba | null = null,
) {
  const corner = Math.min(radius, rect.width / 2, rect.height / 2);
  return {
    role: "body" as const,
    rect,
    radii: [corner, corner, corner, corner] as const,
    lift: 0,
    magnify: 1,
    alpha,
    merge,
    tint,
    light: 0,
  };
}

export function resetTrigger(trigger: HTMLElement) {
  trigger.removeAttribute("data-lg-hidden");
  trigger.style.removeProperty("--lg-menu-icon");
  trigger.style.removeProperty("--lg-menu-icon-transform");
}

export function syncFaceProxy(host: HTMLElement | null, button: Rect, trigger: HTMLElement) {
  if (!host) return;
  const cs = getComputedStyle(trigger);
  host.style.left = `${button.x}px`;
  host.style.top = `${button.y}px`;
  // The portal no longer inherits the trigger's layout constraints (e.g. a
  // narrow select inside a popover). Its measured border box is authoritative.
  host.style.minWidth = host.style.minHeight = "0";
  host.style.width = `${button.width}px`;
  host.style.height = `${button.height}px`;
  host.style.padding = cs.padding;
  host.style.borderRadius = cs.borderRadius;
  host.style.color = cs.color;
  host.style.font = cs.font;
  host.style.letterSpacing = cs.letterSpacing;
  host.style.justifyContent = cs.justifyContent;
  host.style.gap = cs.gap;
  host.style.textAlign = cs.textAlign;
  for (const attr of ["data-lg-select-trigger", "data-placeholder", "data-invalid"]) {
    if (trigger.hasAttribute(attr)) host.setAttribute(attr, "");
    else host.removeAttribute(attr);
  }
  const sizeAttr = trigger.getAttribute("data-size");
  if (sizeAttr !== null) host.setAttribute("data-size", sizeAttr);
  else host.removeAttribute("data-size");
}

/** A single clock for the merging glass bodies, the trigger face and the clipped content. */
export function animatePanelMorph({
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
  replace,
  popupTint,
  immediate = false,
  onClosed,
}: {
  state: Morph;
  opening: boolean;
  geometry: React.RefObject<PanelGeometry | null>;
  trigger: HTMLElement;
  mask: HTMLElement;
  inner: HTMLElement;
  proxy: React.RefObject<HTMLElement | null>;
  scene: GlassScene | null;
  surface: GlassSurfaceHandle | null;
  radius: number;
  replace: boolean;
  popupTint?: React.RefObject<string | null | undefined>;
  immediate?: boolean;
  onClosed: () => void;
}) {
  if (opening && scene?.controllers && !scene.error && !surface) return;
  const instant = immediate || prefersReducedMotion() || !!scene?.error;
  retarget(state, opening, instant);
  const glass = replace && trigger.hasAttribute("data-lg-button");
  const start = geometry.current;
  if (!start) return;
  if (surface && glass) {
    const b = start.button;
    const p = start.panel;
    const pull = pressBodies.get(trigger);
    const reach = pull
      ? Math.max(-pull.x, -pull.y, pull.x + pull.width - b.width, pull.y + pull.height - b.height)
      : 0;
    // Allocate once. Resizing the worker's canvas partway through the melt drops a frame.
    surface.update({
      overhang: Math.ceil(
        Math.max(0, -b.x, -b.y, b.x + b.width - p.width, b.y + b.height - p.height) +
          20 +
          Math.max(8, reach),
      ),
    });
    trigger.setAttribute("data-lg-hidden", "");
  }
  if (glass) syncFaceProxy(proxy.current, start.button, trigger);
  const ios = scene?.controllers;
  const popover = mask.hasAttribute("data-lg-popover-clip");
  if (popover && ios && surface && !instant) surface.element.setAttribute("data-lg-revealing", "");
  const release = () => {
    if (popover && surface?.element.hasAttribute("data-lg-revealing")) {
      surface.element.removeAttribute("data-lg-revealing");
      scene?.invalidate(surface.element);
    }
  };
  let faceGone = false;
  let lastClip: string | null = null;
  let lastOrigin: string | null = null;
  let lastTransform: string | null = null;
  let lastFade: string | null = null;
  let lastHostOpacity: string | null = null;
  let lastHostTransform: string | null = null;
  let lastRing: string | null = null;
  let lastIconTransform: string | null = null;
  let lastIconOpacity: string | null = null;
  // The pacer can advance the springs without submitting a frame when the worker
  // is busy. Keep the reveal, labels and trigger face on the same glass frame.
  const pending: { frame: number; view: MorphView }[] = [];
  const apply = (final = false) => {
    const at = geometry.current;
    if (!at) return;
    let view = morphFrame(state, {
      ...at,
      pressed: glass ? pressBodies.get(trigger) : undefined,
      seedless: !glass,
      popover,
      radius,
    });
    const buttonTint =
      !popupTint?.current && trigger.hasAttribute("data-invalid") ? INVALID_SELECT_TINT : null;
    const shapes = [
      menuBody(view.panel, view.corner, view.merge, glass ? 1 : Math.min(1, view.grown / 0.35)),
    ];
    if (glass && view.buttonScale > 0.01)
      shapes.push(menuBody(view.button, Infinity, view.merge, 1, buttonTint));
    surface?.setShapes(shapes, "morph");
    if (ios && scene && surface && !instant && !final) {
      const { next, shown } = scene.frameOf(surface.element);
      // Several unposted steps can have the same sequence. Only the last
      // sample for that sequence can ever appear on the canvas.
      if (pending.at(-1)?.frame === next) pending.pop();
      pending.push({ frame: next, view });
      let visible: MorphView | undefined;
      while (pending[0] && pending[0].frame <= shown) visible = pending.shift()!.view;
      if (!visible) {
        // Seed the mask before the first paint. On a reversal keep the
        // previous styles until the worker has presented the new direction.
        if (state.open.value !== 0 || !opening) return;
      } else view = visible;
    }
    const p = view.panel;
    const { width: w, height: h } = at.panel;
    const nextClip =
      view.grown >= 0.998 && opening
        ? ""
        : `inset(${p.y}px ${w - p.x - p.width}px ${h - p.y - p.height}px ${p.x}px round ${view.corner}px)`;
    if (nextClip !== lastClip) {
      lastClip = nextClip;
      mask.style.clipPath = nextClip;
    }
    if (!popover) {
      const still =
        Math.abs(view.contentScale - 1) < 0.0005 &&
        Math.abs(view.shift.x) < 0.05 &&
        Math.abs(view.shift.y) < 0.05;
      const nextOrigin = still ? "" : view.anchorRest;
      const nextTransform = still
        ? ""
        : `translate3d(${view.shift.x}px,${view.shift.y}px,0) scale(${view.contentScale})`;
      if (nextOrigin !== lastOrigin) {
        lastOrigin = nextOrigin;
        inner.style.transformOrigin = nextOrigin;
      }
      if (nextTransform !== lastTransform) {
        lastTransform = nextTransform;
        inner.style.transform = nextTransform;
      }
      setFilter(inner, opening ? contentBlur(view.blur, view.contentAlpha) : "");
    }
    const fade = popover ? mask : inner;
    const nextFade = view.contentAlpha >= 0.999 ? "" : String(view.contentAlpha);
    if (nextFade !== lastFade) {
      lastFade = nextFade;
      fade.style.opacity = nextFade;
    }
    if (popover && opening && view.grown >= 0.998 && view.contentAlpha >= 0.999) release();
    if (!replace) return;
    const iconTransform =
      glass && view.buttonScale > 0.01
        ? `translate3d(${view.tx}px,${view.ty}px,0) scale(${view.buttonScale},${view.buttonScaleY})`
        : "";
    const iconOpacity = view.iconAlpha < 0.01 ? "0" : String(view.iconAlpha);
    const host = proxy.current;
    if (host && glass) {
      if (
        ios &&
        faceGone &&
        view.buttonScale <= 0.01 &&
        trigger.hasAttribute("data-lg-face-proxied")
      )
        return;
      faceGone = view.buttonScale <= 0.01;
      const nextHostOpacity = view.buttonScale > 0.01 ? iconOpacity : "0";
      const nextHostTransform =
        view.buttonScale === 1 && view.buttonScaleY === 1 && !view.tx && !view.ty
          ? ""
          : iconTransform || "scale(0)";
      if (nextHostOpacity !== lastHostOpacity) {
        lastHostOpacity = nextHostOpacity;
        host.style.opacity = nextHostOpacity;
      }
      if (nextHostTransform !== lastHostTransform) {
        lastHostTransform = nextHostTransform;
        host.style.transform = nextHostTransform;
      }
      // Dissolve the invalid ring before the droplet neck forms, and restore it once absorbed.
      if (host.hasAttribute("data-invalid")) {
        const ring = Math.max(0, Math.min(1, 1 - view.grown / 0.14));
        const nextRing = ring < 0.01 ? "0" : String(ring);
        if (nextRing !== lastRing) {
          lastRing = nextRing;
          host.style.setProperty("--_lg-ring", nextRing);
        }
      }
      // While the face is proxied inside the ignored host, the trigger's own face is hidden:
      // writing CSS vars onto the trigger would wake the scene's MutationObserver every frame.
      if (trigger.hasAttribute("data-lg-face-proxied")) return;
    }
    if (iconTransform && iconTransform !== lastIconTransform) {
      lastIconTransform = iconTransform;
      trigger.style.setProperty("--lg-menu-icon-transform", iconTransform);
    }
    if (iconOpacity !== lastIconOpacity) {
      lastIconOpacity = iconOpacity;
      trigger.style.setProperty("--lg-menu-icon", iconOpacity);
    }
  };
  const finish = () => {
    release();
    if (opening) {
      surface?.setShapes([], "morph");
      return;
    }
    resetTrigger(trigger);
    onClosed();
  };
  apply();
  if (instant) {
    finish();
    return;
  }
  let last = performance.now();
  const tick = (now: number) => {
    const dt = Math.max(0, (now - last) / 1000);
    last = Math.max(now, last);
    const moving = stepMorph(state, dt);
    // The label spring has a long, subpixel tail. Don't redraw overlapping
    // glass underneath a submenu while the last fractions of a pixel settle.
    const settled =
      ios &&
      opening &&
      Math.abs(state.open.value - 1) < 0.00015 &&
      Math.abs(state.open.velocity) < 0.004 &&
      Math.abs(state.scale.value - 1) < 0.0005 &&
      Math.abs(state.scale.velocity) < 0.01 &&
      Math.abs(state.kick.value) < 0.0003 &&
      Math.abs(state.round.value) < 0.001;
    if (settled) retarget(state, true, true);
    apply(!moving || !!settled);
    if (
      !moving ||
      settled ||
      (!opening &&
        state.open.value <= 0.006 &&
        (!glass || Math.abs(1 - state.trigger.value) < 0.012))
    ) {
      finish();
      return false;
    }
    return true;
  };
  // Update both the DOM and the two glass bodies on the renderer's clock.
  const stop = runMotion(scene, tick, !popover && !mask.hasAttribute("data-lg-ignore"));
  return () => {
    stop();
    release();
  };
}
