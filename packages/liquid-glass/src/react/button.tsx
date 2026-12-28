import { useCallback, useContext, useMemo, useRef } from "react";
import type { ComponentPropsWithRef, KeyboardEvent, PointerEvent } from "react";
import type { Appearance, MaterialKind, Radii, Rect } from "../protocol";
import type { PressMachine } from "../motion/press";
import type { RadiusSpec } from "../core/geometry";
import { forecast, lookAhead } from "../scene/ios/forecast";
import {
  GroupContext,
  capturePointer,
  containerBasis,
  glideStyle,
  pointInBasis,
  pressAhead,
  pressBodies,
  useIsomorphicLayoutEffect,
  SurfaceContext,
  chain,
  pointIn,
  prefersReducedMotion,
  useGlassEngine,
  useGlassScene,
  useGlassSurface,
  useMergedRef,
  useSurfaceMotion,
  type ContainerBasis,
} from "./hooks";

export function faceTransform(body: Rect, width: number, height: number) {
  if (!width || !height) return "";
  const dx = body.x + (body.width - width) / 2;
  const dy = body.y + (body.height - height) / 2;
  if (!dx && !dy && width === body.width && height === body.height) return "";
  return `translate3d(${dx}px,${dy}px,0) scale(${body.width / width},${body.height / height})`;
}

/** Percentages resolve against each axis separately, so the scaled ring has circular corners. */
function ringRadius({ width, height }: Rect, radii: Radii) {
  if (width <= 0 || height <= 0) return "";
  const axis = (length: number) => radii.map((r) => `${(r / length) * 100}%`).join(" ");
  return `${axis(width)} / ${axis(height)}`;
}

export interface GlassButtonProps extends ComponentPropsWithRef<"button"> {
  /**
   * Highlights along the rim that follow the pointer, or the device's tilt where the browser
   * reports it. Default: the scene's.
   */
  specular?: boolean;
  material?: MaterialKind;
  tint?: string | null;
  /** Default: the button's own border-radius. */
  radius?: RadiusSpec;
  labelsInGlass?: boolean;
  bleed?: number;
  /** Light or dark glass whatever the scene's appearance. Default: the scene's. */
  appearance?: Appearance;
  /** Adapt to what is behind this button. Default: the scene's. */
  adaptive?: boolean;
  /**
   * Scale at full press. By default, the long side grows by up to 16 px.
   */
  pressScale?: number;
}

/** A real `<button>` that is glass: it grows, lights up under the pointer and springs back. */
export function GlassButton({
  specular,
  material,
  tint,
  radius,
  labelsInGlass,
  bleed,
  appearance,
  adaptive,
  pressScale,
  ref,
  type = "button",
  children,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onLostPointerCapture,
  onKeyDown,
  onKeyUp,
  onBlur,
  ...props
}: GlassButtonProps) {
  const engine = useGlassEngine();
  const scene = useGlassScene();
  const group = useContext(GroupContext);
  const {
    ref: surfaceRef,
    surface,
    element,
  } = useGlassSurface({
    specular,
    radius,
    material,
    tint,
    labelsInGlass,
    bleed,
    appearance,
    adaptive,
    // Room for the full growth plus the rubber-band pull.
    overhang: engine ? 11 + engine.press.pullLimit * 1.8 : undefined,
    body: true,
    floating: undefined,
    lensHeight: undefined,
  });
  const mergedRef = useMergedRef<HTMLButtonElement>(surfaceRef, ref);
  // Null until the engine has loaded; until then a press does nothing but click.
  const machine = useMemo(
    () => engine?.createPressMachine({ scale: pressScale, reducedMotion: prefersReducedMotion }),
    [engine, pressScale],
  );
  const pointer = useRef<number | null>(null);
  const pointerBasis = useRef<ContainerBasis | null>(null);
  const applied = useRef({
    faceTransform: "",
    ringRadius: "",
    ringTransform: "",
    pressAttr: false,
  });

  const face = useRef<HTMLSpanElement>(null);
  const ring = useRef<HTMLSpanElement>(null);
  const select = "data-lg-select-trigger" in props;
  // Still, the button sleeps until a press, a pointer move or a new size wakes it.
  const step = useCallback(
    (_now: number, dt: number, s: { size: { width: number; height: number }; radii: Radii; element: HTMLElement }) => {
      if (!machine || !engine) return { shapes: [], moving: false };
      machine.size(s.size.width, s.size.height);
      const frame = machine.advance(dt);
      const resting = !frame.moving && !machine.pressed && frame.light === 0 && frame.scale === 1;
      const shapes = resting ? [] : engine.pressShapes(frame, s.radii);
      const { width, height } = s.size;
      const transform = faceTransform(frame.body, width, height);
      const ahead =
        scene?.controllers && frame.moving
          ? lookAhead(machine.revision, () => forecast(machine, (t) => machine.advance(t)))
          : undefined;
      if (transform) pressBodies.set(s.element, frame.body);
      else pressBodies.delete(s.element);
      if (ahead) pressAhead.set(s.element, ahead);
      else pressAhead.delete(s.element);
      const follow = ahead?.plan((f) => ({ transform: faceTransform(f.body, width, height) }));
      const inGlass = labelsInGlass && !group;
      // The face and the ring follow the body the worker draws: through the scene, which keeps
      // them at the display's rate where the page is painted at half of it.
      const nextFaceTransform = inGlass ? "" : transform;
      const facePlan = inGlass ? undefined : follow;
      if (face.current && (facePlan || nextFaceTransform !== applied.current.faceTransform)) {
        applied.current.faceTransform = nextFaceTransform;
        glideStyle(scene, face.current, { transform: nextFaceTransform }, facePlan);
      }
      if (
        ring.current &&
        (transform ||
          select ||
          applied.current.ringRadius ||
          applied.current.ringTransform ||
          ring.current.style.borderRadius ||
          ring.current.style.transform ||
          s.element === s.element.ownerDocument.activeElement)
      ) {
        const nextRadius = transform && shapes[0] ? ringRadius(frame.body, shapes[0].radii) : "";
        if (nextRadius !== applied.current.ringRadius) {
          applied.current.ringRadius = nextRadius;
          if (ring.current.style.borderRadius !== nextRadius)
            ring.current.style.borderRadius = nextRadius;
        }
        if (follow || transform !== applied.current.ringTransform) {
          applied.current.ringTransform = transform;
          glideStyle(scene, ring.current, { transform }, follow);
        }
      }
      if (resting && applied.current.pressAttr) {
        applied.current.pressAttr = false;
        s.element.removeAttribute("data-lg-press");
      }
      return { shapes, moving: frame.moving };
    },
    [machine, engine, scene, labelsInGlass, group, select],
  );
  const wake = useSurfaceMotion(surface, "press", step, "still");

  useIsomorphicLayoutEffect(() => {
    return () => {
      pointer.current = null;
      pointerBasis.current = null;
      applied.current.pressAttr = false;
      element?.removeAttribute("data-lg-press");
      if (element) {
        pressBodies.delete(element);
        pressAhead.delete(element);
      }
    };
  }, [element, machine]);

  // Keep the original hit target. A new press must also paint above a
  // neighbour that is still springing back after its pointer was released.
  const start = (point?: { x: number; y: number }) => {
    if (props.disabled || !machine) return;
    applied.current.pressAttr = true;
    element?.setAttribute("data-lg-press", "held");
    machine.press(point);
    wake();
  };
  const end = useCallback(() => {
    pointer.current = null;
    pointerBasis.current = null;
    if (!machine?.pressed) return;
    applied.current.pressAttr = true;
    element?.setAttribute("data-lg-press", "return");
    machine.release();
    wake();
  }, [element, machine, wake]);

  useIsomorphicLayoutEffect(() => {
    if (props.disabled) end();
  }, [props.disabled, end]);

  // Ordinary buttons must leave native scrolling and click dispatch intact.
  // Follow any extra touch samples Safari delivers before a pan takes over.
  useIsomorphicLayoutEffect(() => {
    if (!scene?.controllers || !element || !machine) return;
    const follow = (event: TouchEvent) => {
      const touch = event.targetTouches[0];
      if (!touch || event.targetTouches.length !== 1 || pointer.current === null) return;
      const basis = pointerBasis.current;
      machine.move(basis ? pointInBasis(touch, basis) : pointIn(touch, element));
      wake();
    };
    element.addEventListener("touchmove", follow, { passive: true });
    return () => element.removeEventListener("touchmove", follow);
  }, [scene, element, machine, wake]);

  return (
    <button
      {...props}
      type={type}
      ref={mergedRef}
      data-lg-button=""
      onPointerDown={chain((event: PointerEvent<HTMLButtonElement>) => {
        if (event.defaultPrevented || event.button !== 0 || pointer.current !== null) return;
        pointer.current = event.pointerId;
        capturePointer(event.currentTarget, event.pointerId);
        const basis = containerBasis(event.currentTarget);
        pointerBasis.current = basis;
        start(pointInBasis(event, basis));
      }, onPointerDown)}
      onPointerMove={chain((event: PointerEvent<HTMLButtonElement>) => {
        if (event.pointerId !== pointer.current || !element || !machine) return;
        const basis = pointerBasis.current;
        machine.move(basis ? pointInBasis(event, basis) : pointIn(event, element));
        wake();
      }, onPointerMove)}
      onPointerUp={chain((event: PointerEvent<HTMLButtonElement>) => {
        if (event.pointerId === pointer.current) end();
      }, onPointerUp)}
      onPointerCancel={chain((event: PointerEvent<HTMLButtonElement>) => {
        if (event.pointerId === pointer.current) end();
      }, onPointerCancel)}
      onLostPointerCapture={chain((event: PointerEvent<HTMLButtonElement>) => {
        if (event.pointerId === pointer.current) end();
      }, onLostPointerCapture)}
      onKeyDown={chain((event: KeyboardEvent<HTMLButtonElement>) => {
        if (!event.repeat && (event.key === " " || event.key === "Enter")) start();
      }, onKeyDown)}
      onKeyUp={chain((event: KeyboardEvent<HTMLButtonElement>) => {
        if (event.key === " " || event.key === "Enter") end();
      }, onKeyUp)}
      onBlur={chain(() => {
        if (machine?.pressed) end();
      }, onBlur)}
    >
      <SurfaceContext value={surface}>
        <span ref={face} data-lg-button-face="">
          {children}
        </span>
        <span
          ref={ring}
          data-lg-button-ring=""
          data-lg-select-ring={select ? "" : undefined}
          data-lg-ignore=""
          aria-hidden="true"
        />
      </SurfaceContext>
    </button>
  );
}

/**
 * A native action on an existing piece of glass. Deform its own face without
 * creating a canvas or changing which button receives the click on release.
 */
export function ActionButton({
  onPointerDown,
  disabled,
  ...props
}: ComponentPropsWithRef<"button">) {
  const press = useActionPress(disabled);
  return (
    <button
      {...props}
      disabled={disabled}
      onPointerDown={(event) => {
        onPointerDown?.(event);
        press(event);
      }}
    />
  );
}

const noopPress = () => {};

/** Animate the entire element for native actions and custom pressable surfaces. */
export function useActionPress(disabled = false, kind: "action" | "surface" | "row" = "action") {
  const scene = useGlassScene();
  const engine = useGlassEngine();
  const current = useRef<PressMachine | null>(null);
  const stop = useRef<(() => void) | null>(null);
  const end = useRef<(() => void) | null>(null);
  useIsomorphicLayoutEffect(
    () => () => {
      end.current?.();
      stop.current?.();
      current.current = null;
    },
    [scene, engine, kind],
  );
  useIsomorphicLayoutEffect(() => {
    if (disabled) end.current?.();
  }, [disabled]);

  if (disabled || !scene || !engine) return noopPress;

  const press = (event: PointerEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.button !== 0 || end.current || prefersReducedMotion())
      return;
    const { currentTarget: node, pointerId } = event;
    if (node.matches(":disabled,[aria-disabled=true]")) return;
    if (kind === "surface" && event.target instanceof Element) {
      const inner = event.target.closest(
        "button,a,input,select,textarea,[role=button],[data-lg-segmented],[data-lg-slider]",
      );
      if (inner && inner !== node && node.contains(inner)) return;
    }
    const machine = (current.current ??= engine.createPressMachine({
      scale: kind === "surface" ? undefined : kind === "row" ? 0.98 : 0.945,
      pullLimit: kind === "surface" ? engine.press.pullLimit : engine.press.actionLimit,
      reducedMotion: prefersReducedMotion,
    }));
    const view = node.ownerDocument.defaultView;
    if (!view) return;
    stop.current?.();
    const box = node.getBoundingClientRect();
    const width = node.offsetWidth;
    const height = node.offsetHeight;
    if (!box.width || !box.height) return;
    const follow = (e: Touch | globalThis.PointerEvent) => {
      machine.move({
        x: ((e.clientX - box.left) * width) / box.width,
        y: ((e.clientY - box.top) * height) / box.height,
      });
      scene.requestFrame();
    };
    const move = (e: globalThis.PointerEvent) => {
      if (e.pointerId === pointerId) follow(e);
    };
    const touchMove = (e: TouchEvent) => {
      if (e.targetTouches.length === 1 && e.targetTouches[0]) follow(e.targetTouches[0]);
    };
    const up = (e: globalThis.PointerEvent) => {
      if (e.pointerId === pointerId) release();
    };
    const release = () => {
      view.removeEventListener("pointermove", move, true);
      node.removeEventListener("touchmove", touchMove);
      view.removeEventListener("pointerup", up, true);
      view.removeEventListener("pointercancel", up, true);
      view.removeEventListener("blur", release);
      end.current = null;
      machine.release();
      scene.requestFrame();
    };
    end.current = release;
    view.addEventListener("pointermove", move, { capture: true, passive: true });
    if (scene.controllers && event.pointerType === "touch")
      node.addEventListener("touchmove", touchMove, { passive: true });
    view.addEventListener("pointerup", up, { capture: true, passive: true });
    view.addEventListener("pointercancel", up, { capture: true, passive: true });
    view.addEventListener("blur", release, { passive: true });
    machine.size(width, height);
    machine.press({
      x: ((event.clientX - box.left) * width) / box.width,
      y: ((event.clientY - box.top) * height) / box.height,
    });
    // Do not replace an author's own inline transform.
    const playback =
      scene.controllers &&
      !node.style.transform &&
      !node.closest("[data-lg-menu-submenu],[data-lg-menu-subpanel]");
    let lastTransform = "";
    const cancel = scene.animate(
      (_now, dt) => {
        const frame = machine.advance(dt);
        const transform = faceTransform(frame.body, width, height);
        if (playback) {
          if (frame.moving || transform !== lastTransform) {
            lastTransform = transform;
            scene.glide(
              node,
              { transform },
              frame.moving
                ? lookAhead(machine.revision, () =>
                    forecast(machine, (t) => machine.advance(t)),
                  ).plan((f) => ({ transform: faceTransform(f.body, width, height) }))
                : undefined,
            );
          }
        } else if (transform !== lastTransform) {
          lastTransform = transform;
          if (transform) node.style.setProperty("--_lg-action-transform", transform);
          else node.style.removeProperty("--_lg-action-transform");
        }
        if (!machine.pressed && !frame.moving) stop.current?.();
        return frame.moving;
      },
      { movesLayout: kind === "surface" || node.hasAttribute("data-lg-toolbar-item") },
    );
    stop.current = () => {
      cancel();
      if (playback) {
        scene.glide(node, null);
        node.style.transform = "";
      }
      node.style.removeProperty("--_lg-action-transform");
      stop.current = null;
    };
  };
  return press;
}
