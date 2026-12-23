import { useState } from "react";
import type { Shape } from "../protocol";
import type { GlidePlan } from "../scene/ios/glide";
import type { GlassScene } from "../scene/scene";
import { useIsomorphicLayoutEffect } from "./hooks";

type Size = { width: number; height: number };

/** Only the long axis follows a pull. Across it even a 1.5x lift spring
 * (1 + .6 * 1.5) stretched by Flex (1.4) fits inside three thumb heights. */
export function thumbRoom(size: Size, pull: number) {
  const overhang = Math.ceil(size.width * 0.62 + pull);
  return { overhang, overhangY: Math.min(overhang, Math.ceil(size.height)) };
}

// On iOS the surface spans the travel. Measure the separate, untransformed knob
// only on resize. Its DOM box still owns focus and pointer hit testing.
export function useThumbStage(scene: GlassScene | null, initial: Size) {
  const fixed = !!scene?.controllers;
  const [knob, setKnob] = useState<HTMLElement | null>(null);
  const [size, setSize] = useState(initial);
  useIsomorphicLayoutEffect(() => {
    if (!fixed || !knob) return;
    const measure = () => {
      const width = knob.offsetWidth;
      const height = knob.offsetHeight;
      if (width && height)
        setSize((prev) =>
          prev.width === width && prev.height === height ? prev : { width, height },
        );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(knob);
    return () => observer.disconnect();
  }, [fixed, knob]);
  return { fixed, knob, setKnob, size, setSize };
}

/** The CSS that puts the fading face where the lens is. */
export function thumbTransform(size: Size, shapes: readonly Shape[], travel: number): string {
  const rect = shapes[0]?.rect;
  const dx = rect ? rect.x + (rect.width - size.width) / 2 : 0;
  const dy = rect ? rect.y + (rect.height - size.height) / 2 : 0;
  const scale = rect ? ` scale(${rect.width / size.width},${rect.height / size.height})` : "";
  return `translate3d(${travel + dx}px,${dy}px,0)${scale}`;
}

const lastThumbTransform = new WeakMap<HTMLElement, { scene: GlassScene; transform: string }>();
const EMPTY_SHAPES: Shape[] = [];

/** Place the lens in the fixed canvas and fit the fading face to the same rect. */
export function placeThumb(
  scene: GlassScene,
  knob: HTMLElement,
  size: Size,
  shapes: Shape[],
  base: number,
  travel: number,
  plan?: GlidePlan,
): Shape[] {
  const transform = thumbTransform(size, shapes, travel);
  const prev = lastThumbTransform.get(knob);
  if (plan || !prev || prev.scene !== scene || prev.transform !== transform) {
    lastThumbTransform.set(knob, { scene, transform });
    scene.glide(knob, { transform }, plan);
  }
  if (shapes.length === 0) return EMPTY_SHAPES;
  const shift = base + travel;
  const out: Shape[] = [];
  for (let i = 0; i < shapes.length; i += 1) {
    const shape = shapes[i]!;
    out.push({
      ...shape,
      rect: {
        x: shape.rect.x + shift,
        y: shape.rect.y,
        width: shape.rect.width,
        height: shape.rect.height,
      },
    });
  }
  return out;
}

/** Same end easing as the CSS clamp on the fill, expressed in unscaled track pixels. */
export function sliderFill(travel: number, half: number, fraction: number): number {
  const effective = half * Math.min(1, fraction / 0.02, (1 - fraction) / 0.02);
  return effective + fraction * (travel + 2 * (half - effective));
}
