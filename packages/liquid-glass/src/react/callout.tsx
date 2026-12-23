import type { ComponentPropsWithRef, RefObject } from "react";
import type { Appearance, MaterialKind, Radii, Rect, Shape } from "../protocol";
import {
  pressBodies,
  rectIn,
  SurfaceContext,
  useGlassScene,
  useGlassSurface,
  useIsomorphicLayoutEffect,
  useMergedRef,
  useSurfaceMotion,
} from "./hooks";

export interface GlassCalloutProps extends ComponentPropsWithRef<"div"> {
  /**
   * The element the tip points at: the tip sits on whichever edge faces its centre, across from
   * it. Without one, or with its centre inside the callout, there is no tip.
   */
  pointAt?: Element | null;
  /** Corner radius, px. Default: 22. */
  radius?: number;
  /** Default: the scene's material. */
  material?: MaterialKind;
  /** CSS color mixed into the panel and its tip. */
  tint?: string | null;
  /** Light or dark glass whatever the scene's appearance. */
  appearance?: Appearance;
  /** Adapt to what is behind this callout. Default: the scene's. */
  adaptive?: boolean;
}

/** How far the tip stands off the edge, and how wide it is. */
const reach = 11;
const width = 10;
const TIP_RADII: Radii = [5, 5, 5, 5];

/** The tip's box in the callout's px, on the edge facing `target`, or null if none faces it. */
export function tipRect(size: { width: number; height: number }, radius: number, target: Rect) {
  const x = target.x + target.width / 2;
  const y = target.y + target.height / 2;
  // How far past each edge the centre is, outwards; the edge it is furthest past faces it.
  const p0 = -y;
  const p1 = x - size.width;
  const p2 = y - size.height;
  const p3 = -x;
  let most = p0;
  let side = 0;
  if (p1 > most) {
    most = p1;
    side = 1;
  }
  if (p2 > most) {
    most = p2;
    side = 2;
  }
  if (p3 > most) {
    most = p3;
    side = 3;
  }
  if (most <= 0) return null;
  const along = side % 2 === 0 ? size.width : size.height;
  // Clear of the corners, where the tip would sit on the curve.
  const at = Math.min(Math.max(side % 2 === 0 ? x : y, radius), along - radius) - width / 2;
  if (side === 0) return { x: at, y: -reach, width, height: reach + 1 };
  if (side === 2) return { x: at, y: size.height - 1, width, height: reach + 1 };
  if (side === 1) return { x: size.width - 1, y: at, width: reach + 1, height: width };
  return { x: -reach, y: at, width: reach + 1, height: width };
}

/** The panel and its tip in one field, so the rim runs continuously around both. */
export function calloutShapes(
  size: { width: number; height: number },
  radii: Radii,
  tip: Rect | null,
): Shape[] {
  const body: Shape = {
    role: "body",
    rect: { x: 0, y: 0, width: size.width, height: size.height },
    radii,
    lift: 0,
    magnify: 1,
    alpha: 1,
    merge: 18,
    tint: null,
    light: 0,
  };
  return tip ? [body, { ...body, rect: tip, radii: TIP_RADII }] : [body];
}

/**
 * A floating panel of glass with a tip that points at what it came from (a popover's trigger).
 * The tip is part of the same glass, so the rim runs on around it. Give it its own scroller
 * inside: glass that scrolls its content moves its canvas out of the panel.
 */
export function GlassCallout({
  pointAt,
  radius = 22,
  material,
  tint,
  appearance,
  adaptive,
  ref,
  children,
  ...rest
}: GlassCalloutProps) {
  const { merged, surface } = useCalloutSurface({
    pointAt,
    radius,
    material,
    tint,
    appearance,
    adaptive,
    ref,
  });
  return (
    <div {...rest} ref={merged}>
      <SurfaceContext value={surface}>{children}</SurfaceContext>
    </div>
  );
}

export function useCalloutSurface({
  pointAt,
  radius = 22,
  material,
  tint,
  appearance,
  adaptive,
  ref,
  held,
}: GlassCalloutProps & {
  /** Shapes a popover draws while it opens or closes, in place of the resting ones. */
  held?: RefObject<Shape[] | null>;
}) {
  const {
    ref: surfaceRef,
    element,
    surface,
  } = useGlassSurface({
    radius,
    floating: true,
    appearance,
    material,
    tint,
    adaptive,
    overhang: reach + 3,
  });
  const merged = useMergedRef<HTMLDivElement>(surfaceRef, ref);
  const scene = useGlassScene();
  useIsomorphicLayoutEffect(() => scene?.requestFrame(), [scene, pointAt]);

  // The tip is placed again each frame the layout may have moved, so it follows the panel as it
  // moves, flips and scales in; otherwise it stays where it is.
  // Without a tip the default surface body suffices. A replacing popover
  // can then drive its own shapes without a second, stationary rectangle.
  useSurfaceMotion(
    pointAt ? surface : null,
    "callout",
    (_now, _dt, s) => {
      if (held?.current) return { shapes: held.current, moving: true };
      if (!pointAt?.isConnected || !element)
        return { shapes: calloutShapes(s.size, s.radii, null), moving: false };
      const target = rectIn(pointAt, element);
      const pressed = pressBodies.get(pointAt);
      const tip = tipRect(
        s.size,
        radius,
        pressed ? { ...pressed, x: target.x + pressed.x, y: target.y + pressed.y } : target,
      );
      return { shapes: calloutShapes(s.size, s.radii, tip), moving: false };
    },
    "layout",
    { anchor: pointAt },
  );

  return { merged, surface };
}
