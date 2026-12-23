import { useCallback, useMemo, useRef, useState } from "react";
import type {
  CSSProperties,
  ComponentPropsWithRef,
  KeyboardEvent,
  MouseEvent,
  PointerEvent,
} from "react";
import type { Appearance, MaterialKind } from "../protocol";
import type { SwitchMachine } from "../motion/switch";
import { forecast, lookAhead } from "../scene/ios/forecast";
import { placeThumb, thumbRoom, thumbTransform, useThumbStage } from "./thumb-stage";
import {
  capturePointer,
  chain,
  containerBasis,
  fitFace,
  pointIn,
  pointInBasis,
  prefersReducedMotion,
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

export interface GlassSwitchProps extends Omit<
  ComponentPropsWithRef<"button">,
  "onChange" | "value" | "defaultChecked" | "role"
> {
  checked?: boolean;
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  /** The thumb's lens material. Default: "clear". */
  material?: MaterialKind;
  /**
   * The track's color while on, any CSS color. Default: system green (`--lg-switch-on`). The
   * thumb stays clear glass.
   */
  tint?: string | null;
  /** Light or dark glass whatever the scene's appearance. Default: the scene's. */
  appearance?: Appearance;
  /** Highlights on the lens that follow the pointer (or device tilt). Default: the scene's. */
  specular?: boolean;
  /** Submit in forms under this name while on. */
  name?: string;
  /** The value submitted while on. Default: "on". */
  value?: string;
}

/**
 * An on/off switch. The thumb springs between sides and lifts into a glass lens while
 * held; it can be dragged across.
 */
export function GlassSwitch({
  checked: checkedProp,
  defaultChecked = false,
  onCheckedChange,
  material = "clear",
  tint,
  appearance,
  specular,
  name,
  value = "on",
  disabled,
  ref,
  onClick,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onLostPointerCapture,
  onKeyDown,
  onKeyUp,
  onBlur,
  ...props
}: GlassSwitchProps) {
  const scene = useGlassScene();
  const engine = useGlassEngine();
  const [checked, setChecked] = useControllable(checkedProp, defaultChecked, onCheckedChange);
  const [root, setRoot] = useState<HTMLButtonElement | null>(null);
  const rootRef = useMergedRef<HTMLButtonElement>(setRoot, ref);
  const {
    fixed,
    knob,
    setKnob,
    size: thumbSize,
    setSize: setThumbSize,
  } = useThumbStage(scene, { width: 37, height: 24 });
  const rtl = useRef(false);
  const {
    ref: thumbRef,
    surface,
    element,
  } = useGlassSurface({
    radius: "capsule",
    material,
    tint: null,
    appearance,
    specular,
    body: false,
    lensHeight: Math.ceil(thumbSize.height * 1.7),
    ...thumbRoom(thumbSize, fixed ? 12 : 0),
    labelsInGlass: undefined,
    bleed: undefined,
    floating: undefined,
  });
  const thumb = fixed ? knob : element;
  const well = useRef<HTMLSpanElement | null>(null);
  const face = useRef<HTMLSpanElement | null>(null);
  const machine: SwitchMachine | null = useMemo(
    () => engine?.createSwitchMachine(checked, { reducedMotion: prefersReducedMotion }) ?? null,
    // One machine per engine (the switch's life); `checked` changes are sent below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [engine],
  );
  const pointer = useRef<number | null>(null);
  const pointerBasis = useRef<ContainerBasis | null>(null);
  const clickGuard = useClickGuard();
  const applied = useRef({ offset: NaN, face: NaN, on: checked, well: NaN });

  // At rest the thumb sleeps; input, layout and new props wake it.
  const step = useCallback(
    (now: number, dt: number, s: { size: { width: number; height: number }; element: HTMLElement }) => {
      if (!machine || !engine || (fixed && !thumb)) return { shapes: [], moving: false };
      const frame = machine.advance(dt, now);
      if (!fixed && thumb && frame.offset !== applied.current.offset) {
        applied.current.offset = frame.offset;
        thumb.style.translate = `${frame.offset}px 0`;
      }
      if (well.current && applied.current.well !== frame.well) {
        applied.current.well = frame.well;
        well.current.style.opacity = String(frame.well);
      }
      const faceOpacity = 1 - frame.progress;
      const ahead =
        fixed && frame.moving
          ? lookAhead(machine.revision, () =>
              forecast(machine, (t, at) => machine.advance(t, now + at * 1000)),
            )
          : undefined;
      if (face.current && (ahead || faceOpacity !== applied.current.face)) {
        applied.current.face = faceOpacity;
        if (scene)
          scene.glide(
            face.current,
            { opacity: String(faceOpacity) },
            ahead?.plan((f) => ({ opacity: String(1 - f.progress) })),
          );
        else face.current.style.opacity = String(faceOpacity);
      }
      if (root && frame.on !== applied.current.on) {
        applied.current.on = frame.on;
        root.toggleAttribute("data-lg-on", frame.on);
      }
      if (fixed && scene && thumb) {
        const base = rtl.current ? s.size.width - thumbSize.width : 0;
        const shapes = engine.thumbShapes(thumbSize, frame);
        return {
          shapes: placeThumb(
            scene,
            thumb,
            thumbSize,
            shapes,
            base,
            frame.offset,
            ahead?.plan((f) => ({
              transform: thumbTransform(thumbSize, engine.thumbShapes(thumbSize, f), f.offset),
            })),
          ),
          moving: frame.moving,
        };
      }
      if (s.size.width !== thumbSize.width || s.size.height !== thumbSize.height)
        setThumbSize(s.size);
      const shapes = engine.thumbShapes(s.size, frame);
      if (faceOpacity > 0 || !s.element.hasAttribute("data-lg-entered"))
        fitFace(face.current, s.size, shapes);
      return { shapes, moving: frame.moving };
    },
    [machine, engine, fixed, thumb, scene, root, thumbSize, setThumbSize],
  );
  const wake = useSurfaceMotion(surface, "thumb", step, "still", { movesLayout: !fixed });

  // Thumb travel from the switch's own layout (its CSS sizes), in either writing direction.
  const measure = () => {
    if (!root || !thumb) return null;
    // Keep fractional insets and widths at non-integer zoom levels. offsetLeft
    // and offsetWidth round them independently and shift the far stop.
    const trackStyle = getComputedStyle(root);
    const thumbStyle = getComputedStyle(thumb);
    const width = Number.parseFloat(trackStyle.width) || root.clientWidth;
    const inset = Number.parseFloat(thumbStyle.insetInlineStart) || 0;
    const thumbWidth = Number.parseFloat(thumbStyle.width) || thumb.offsetWidth;
    return {
      width,
      thumbSize: {
        width: thumbWidth,
        height: Number.parseFloat(thumbStyle.height) || thumb.offsetHeight || 24,
      },
      travel: Math.max(0, width - thumbWidth - inset * 2),
      rtl: trackStyle.direction === "rtl",
    };
  };
  const layout = () => {
    const measured = measure();
    if (!measured || !thumb) return;
    rtl.current = measured.rtl;
    machine?.layout(measured);
    if (fixed && measured.thumbSize.width > 0) {
      setThumbSize((prev) =>
        prev.width === measured.thumbSize.width && prev.height === measured.thumbSize.height
          ? prev
          : measured.thumbSize,
      );
    }
  };
  useIsomorphicLayoutEffect(() => {
    if (!root || !thumb) return;
    layout();
    if (typeof ResizeObserver === "undefined") return;
    const resize = new ResizeObserver(() => {
      layout();
      wake();
    });
    resize.observe(root);
    resize.observe(thumb);
    return () => resize.disconnect();
    // `layout` reads only refs and stable values.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, thumb, wake, machine]);

  // Until the engine (and the machine) arrives, the thumb still sits on its side.
  useIsomorphicLayoutEffect(() => {
    if (!thumb) return;
    if (machine) {
      if (fixed) thumb.style.translate = "";
      return;
    }
    const measured = measure();
    const offset = checked && measured ? measured.travel * (measured.rtl ? -1 : 1) : 0;
    thumb.style.translate = offset ? `${offset}px 0` : "";
    // `measure` reads only refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [machine, thumb, root, checked, fixed]);

  useIsomorphicLayoutEffect(() => {
    if (!machine) return;
    machine.setChecked(checked);
    wake();
  }, [checked, machine, wake]);

  const press = (x: number) => {
    if (disabled || !machine || machine.pressed) return false;
    layout();
    machine.press(x, performance.now());
    wake();
    return true;
  };
  const drag = (x: number) => {
    machine?.drag(x);
    wake();
  };
  const release = (commit: boolean) => {
    if (!machine?.pressed) return;
    const result = machine.release(commit, performance.now());
    if (result !== null) {
      clickGuard.mark();
      setChecked(result);
      // Controlled switches can decline a change. Follow the prop until it updates.
      if (checkedProp !== undefined) machine.setChecked(checkedProp);
    }
    wake();
  };

  useIsomorphicLayoutEffect(() => {
    if (!disabled || !machine?.pressed) return;
    pointer.current = null;
    pointerBasis.current = null;
    machine.release(false, performance.now());
    wake();
  }, [disabled, machine, wake]);

  const padded = useDragPad(
    scene,
    root,
    { down: (point) => press(point.x), move: (point) => drag(point.x), up: release },
    !disabled,
  );

  return (
    <>
      <button
        {...props}
        ref={rootRef}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        style={tint ? ({ ...props.style, "--lg-switch-on": tint } as CSSProperties) : props.style}
        data-lg-switch=""
        data-lg-on={checked || undefined}
        onClick={chain((event: MouseEvent<HTMLButtonElement>) => {
          // A pointer press already decided; keyboard and assistive clicks toggle here.
          if (clickGuard.consume()) return;
          if (!event.defaultPrevented) setChecked(!checked);
        }, onClick)}
        onPointerDown={chain((event: PointerEvent<HTMLButtonElement>) => {
          if (event.defaultPrevented || event.button !== 0 || pointer.current !== null || !root)
            return;
          if (padded && event.pointerType === "touch") return;
          const basis = containerBasis(root);
          if (!press(pointInBasis(event, basis).x)) return;
          pointer.current = event.pointerId;
          pointerBasis.current = basis;
          capturePointer(root, event.pointerId);
        }, onPointerDown)}
        onPointerMove={chain((event: PointerEvent<HTMLButtonElement>) => {
          if (event.pointerId === pointer.current && root) {
            const basis = pointerBasis.current;
            drag(basis ? pointInBasis(event, basis).x : pointIn(event, root).x);
          }
        }, onPointerMove)}
        onPointerUp={chain((event: PointerEvent<HTMLButtonElement>) => {
          if (event.pointerId !== pointer.current) return;
          pointer.current = null;
          pointerBasis.current = null;
          release(true);
        }, onPointerUp)}
        onPointerCancel={chain((event: PointerEvent<HTMLButtonElement>) => {
          if (event.pointerId !== pointer.current) return;
          pointer.current = null;
          pointerBasis.current = null;
          release(false);
        }, onPointerCancel)}
        onLostPointerCapture={chain((event: PointerEvent<HTMLButtonElement>) => {
          if (event.pointerId !== pointer.current) return;
          pointer.current = null;
          pointerBasis.current = null;
          release(false);
        }, onLostPointerCapture)}
        onKeyDown={chain((event: KeyboardEvent<HTMLButtonElement>) => {
          // The thumb lifts while the key is held, like a press.
          if (
            !event.repeat &&
            (event.key === " " || event.key === "Enter") &&
            !disabled &&
            machine
          ) {
            layout();
            machine.press(0, performance.now());
            wake();
          }
        }, onKeyDown)}
        onKeyUp={chain((event: KeyboardEvent<HTMLButtonElement>) => {
          if (
            (event.key === " " || event.key === "Enter") &&
            machine?.pressed &&
            pointer.current === null
          ) {
            machine.release(false, performance.now());
            wake();
          }
        }, onKeyUp)}
        onBlur={chain(() => {
          if (machine?.pressed && pointer.current === null) {
            machine.release(false, performance.now());
            wake();
          }
        }, onBlur)}
      >
        <span data-lg-switch-track="off" aria-hidden="true" />
        <span ref={well} data-lg-switch-track="on" aria-hidden="true" />
        {fixed && <span ref={thumbRef} data-lg-thumb-stage="" aria-hidden="true" />}
        <span
          ref={fixed ? setKnob : thumbRef}
          data-lg-switch-thumb=""
          data-lg-ignore={fixed ? "" : undefined}
        >
          <span ref={face} data-lg-thumb-face="" data-lg-ignore="" />
        </span>
      </button>
      {name !== undefined && checked && (
        <input type="hidden" name={name} value={value} disabled={disabled} />
      )}
    </>
  );
}
