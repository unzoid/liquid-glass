import { useCallback, useContext, useMemo, useRef } from "react";
import type { ComponentPropsWithRef } from "react";
import type { Appearance, MaterialKind, Radii, Rect, Shape } from "../protocol";
import type { GlassSurfaceHandle, SurfaceOptions } from "../scene/scene";
import type { GroupJoin } from "./hooks";
import {
  GroupContext,
  SceneContext,
  SurfaceContext,
  rectIn,
  rectInBasis,
  useGlassSurface,
  useMergedRef,
  useSurfaceMotion,
  type ContainerBasis,
} from "./hooks";

export interface GlassGroupProps extends ComponentPropsWithRef<"div"> {
  material?: MaterialKind;
  tint?: string | null;
  appearance?: Appearance;
  /** The glass floats above content (a tab bar over a scrolling page). */
  floating?: boolean;
  /**
   * How far apart pieces start to melt together, px: at this gap they begin to bridge, and they
   * are fully joined by the time they touch. Default: 7.33.
   */
  spacing?: number;
  /** Draw all members' labels in the glass instead of using native text and icons. Default: false. */
  labelsInGlass?: boolean;
  /** The group's shadow will lift to a floating one (a menu): keep room for it from the start. */
  liftable?: boolean;
  /** Adapt to what is behind this group. Default: the scene's. */
  adaptive?: boolean;
}

/** The merge radius for a spacing: 24 px at the default 7.33. */
const MERGE_PER_SPACING = 24 / 7.33;

/** Fraction of the merge radius remaining as the satellite pieces fold in. */
export const morphScale = new WeakMap<HTMLElement, number>();

// A composited piece is displayed a little behind its spring. The worker needs
// the spring's pose this tick, even when the displayed piece still has scale 0.
export const morphPose = new WeakMap<HTMLElement, { x: number; y: number; scale: number }>();

export function morphRect(
  element: HTMLElement,
  host: HTMLElement,
  hostBasis?: ContainerBasis,
): Rect {
  const piece = element.closest<HTMLElement>("[data-lg-piece]");
  const pose = piece && morphPose.get(piece);
  if (!piece || !pose || piece.parentElement !== host)
    return hostBasis ? rectInBasis(element, hostBasis) : rectIn(element, host);
  const { x, y, scale } = pose;
  const local =
    element.offsetParent === piece
      ? {
          x: element.offsetLeft,
          y: element.offsetTop,
          width: element.offsetWidth,
          height: element.offsetHeight,
        }
      : rectIn(element, piece);
  return {
    x: piece.offsetLeft + x + (piece.offsetWidth * (1 - scale)) / 2 + local.x * scale,
    y: piece.offsetTop + y + (piece.offsetHeight * (1 - scale)) / 2 + local.y * scale,
    width: local.width * scale,
    height: local.height * scale,
  };
}

interface Member {
  readonly id: number;
  readonly element: HTMLElement;
  options: SurfaceOptions;
  readonly layers: Map<string, readonly Shape[]>;
  /** The element's size as last read, replaced only when it changes. */
  size: { readonly width: number; readonly height: number };
  /** Live computed style so ancestor/theme/media-query corner changes are always noticed. */
  style: CSSStyleDeclaration | null;
  radiiKey: string;
  radii: Radii | null;
}

/** A member's size now: the same object while it doesn't change. */
function sizeOf(member: Member): Member["size"] {
  const width = member.element.offsetWidth;
  const height = member.element.offsetHeight;
  if (width !== member.size.width || height !== member.size.height) {
    member.size = { width, height };
    member.radii = null;
  }
  return member.size;
}

let nextMember = 0;

/**
 * A group of glass that melts together. Put glass components inside it (a `GlassTabBar` and a
 * round `GlassButton` beside it, a row of buttons): they are drawn as one piece of glass whose
 * parts bridge when they come within `spacing` of each other, as when a pressed button grows
 * towards its neighbour. Lay the members out with CSS; the group is a plain `div`.
 */
export function GlassGroup({
  material,
  tint,
  appearance,
  floating,
  spacing = 7.33,
  labelsInGlass = false,
  liftable,
  adaptive,
  ref,
  children,
  ...props
}: GlassGroupProps) {
  const engine = useContext(SceneContext)?.engine ?? null;
  const members = useRef(new Map<number, Member>());
  const group = useRef<{ surface: GlassSurfaceHandle | null; element: HTMLElement | null }>({
    surface: null,
    element: null,
  });
  /** How far shapes reached past the group's box last time, rounded up: the canvas's room. */
  const extent = useRef(0);
  const reach = () => {
    let overhang = 0;
    let overhangY = 0;
    let lensHeight = 0;
    for (const member of members.current.values()) {
      overhang = Math.max(overhang, member.options.overhang ?? 0);
      overhangY = Math.max(overhangY, member.options.overhangY ?? member.options.overhang ?? 0);
      lensHeight = Math.max(lensHeight, member.options.lensHeight ?? 0);
    }
    return {
      overhang: Math.max(overhang + 2, extent.current),
      overhangY: Math.max(overhangY + 2, extent.current),
      lensHeight,
    };
  };
  /**
   * The look: the group's own, else the first member's that sets one, so a group made by a
   * component (a menu) takes the look its parts were given.
   */
  const look = () => {
    const first = <K extends "material" | "tint" | "appearance" | "specular">(key: K) => {
      for (const member of members.current.values())
        if (member.options[key] !== undefined && member.options[key] !== null)
          return member.options[key];
      return undefined;
    };
    return {
      material: material ?? first("material"),
      tint: tint ?? first("tint") ?? null,
      appearance: appearance ?? first("appearance"),
      specular: first("specular"),
    };
  };
  const {
    ref: surfaceRef,
    surface,
    element,
  } = useGlassSurface({
    body: false,
    ...look(),
    floating,
    liftable,
    adaptive,
    labelsInGlass,
    ...reach(),
    radius: undefined,
    smoothing: undefined,
    bleed: undefined,
  });
  group.current = { surface, element };
  const mergedRef = useMergedRef<HTMLDivElement>(surfaceRef, ref);

  const radiiOf = useCallback(
    (member: Member): Radii => {
      const size = sizeOf(member);
      if (!engine) return [0, 0, 0, 0];
      if (member.options.radius !== undefined && member.options.radius !== null) {
        member.radii ??= engine.resolveRadii(member.options.radius, size);
        return member.radii;
      }
      const style = (member.style ??= getComputedStyle(member.element));
      const key = `${style.borderTopLeftRadius}|${style.borderTopRightRadius}|${style.borderBottomRightRadius}|${style.borderBottomLeftRadius}`;
      if (!member.radii || member.radiiKey !== key) {
        member.radiiKey = key;
        member.radii = engine.computedRadii(style, size.width, size.height);
      }
      return member.radii;
    },
    [engine],
  );

  /** Every member's shapes, in the group's px; bodies carry the merge radius. */
  const compose = useCallback((): Shape[] => {
    const host = group.current.element;
    if (!host) return [];
    // A full smooth-min radius inflates the last body even when the other
    // shapes are nearly points. Taper it before those shapes disappear.
    const merge = Math.max(0, spacing) * MERGE_PER_SPACING * (morphScale.get(host) ?? 1);
    const shapes: Shape[] = [];
    const morph = host.hasAttribute("data-lg-morph");
    // Read host geometry once for all members instead of per-member in rectIn.
    const hostBox = host.getBoundingClientRect();
    const w = host.offsetWidth;
    const h = host.offsetHeight;
    const hostBasis: ContainerBasis = {
      left: hostBox.left,
      top: hostBox.top,
      sx: w / (hostBox.width || 1),
      sy: h / (hostBox.height || 1),
    };
    let past = 0;
    for (const member of members.current.values()) {
      const groupShaped = member.element.hasAttribute("data-lg-group-shaped");
      const hidden = !member.element.isConnected || member.element.hasAttribute("data-lg-hidden");
      if (hidden && !groupShaped) continue;
      const at = morph
        ? morphRect(member.element, host, hostBasis)
        : rectInBasis(member.element, hostBasis);
      if (groupShaped) {
        const grow = Math.max(at.width, at.height) / 3;
        past = Math.max(
          past,
          -at.x + grow,
          -at.y + grow,
          at.x + at.width - w + grow,
          at.y + at.height - h + grow,
        );
      }
      // A member another part draws for a while (a menu's button while it morphs) is skipped.
      if (hidden) continue;
      // Morph pieces scale around their centers. Their local press shapes and radii
      // need the same transform as the DOM labels, in the group's coordinate space.
      const scale = morph ? at.width / (member.element.offsetWidth || 1) : 1;
      if (scale <= 0.001) continue;
      const groupedBody = !groupShaped;
      let hasBody = false;
      for (const layerShapes of member.layers.values()) {
        for (let i = 0; i < layerShapes.length; i += 1) {
          if (layerShapes[i]!.role === "body") {
            hasBody = true;
            break;
          }
        }
        if (hasBody) break;
      }
      if ((member.options.body ?? true) && groupedBody && !hasBody) {
        const radii = radiiOf(member);
        shapes.push({
          role: "body",
          stretchLabels: false,
          taperMerge: morph,
          rect: { x: at.x, y: at.y, width: at.width, height: at.height },
          radii:
            scale === 1
              ? radii
              : [radii[0] * scale, radii[1] * scale, radii[2] * scale, radii[3] * scale],
          lift: 0,
          magnify: 1,
          alpha: 1,
          merge,
          tint: null,
          light: 0,
        });
      }
      for (const layerShapes of member.layers.values()) {
        for (let i = 0; i < layerShapes.length; i += 1) {
          const s = layerShapes[i]!;
          shapes.push({
            ...s,
            // The texture belongs to the whole group, never one pressed member.
            stretchLabels: false,
            taperMerge: morph && groupedBody && s.role === "body",
            rect: {
              x: s.rect.x * scale + at.x,
              y: s.rect.y * scale + at.y,
              width: s.rect.width * scale,
              height: s.rect.height * scale,
            },
            radii:
              scale === 1
                ? s.radii
                : [s.radii[0] * scale, s.radii[1] * scale, s.radii[2] * scale, s.radii[3] * scale],
            // A member that shapes itself (a menu's morph) sets its own melt.
            merge: s.role === "body" && groupedBody ? merge : s.merge,
          });
        }
      }
    }
    // Keep room on the canvas for everything drawn, in steps so it rarely resizes. A member that
    // draws its own shapes (a menu panel) gets room for its whole box, a third more for its
    // overshoot, from its first frame, so the canvas is sized once rather than as it grows.
    for (let i = 0; i < shapes.length; i += 1) {
      const s = shapes[i]!;
      past = Math.max(
        past,
        -s.rect.x,
        -s.rect.y,
        s.rect.x + s.rect.width - w,
        s.rect.y + s.rect.height - h,
      );
    }
    const needed = Math.ceil((past + 4) / 32) * 32;
    if (needed > extent.current) {
      extent.current = needed;
      group.current.surface?.update(reach());
    }
    return shapes;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [radiiOf, spacing]);

  // Re-measure members when layout moves or a member updates its own shapes, sleeping when only
  // unrelated shape-only glass elsewhere on the page animates.
  const step = useCallback(() => ({ shapes: compose(), moving: false }), [compose]);
  const wake = useSurfaceMotion(surface, "members", step, "layout");

  const push = useCallback(() => {
    group.current.surface?.setShapes(compose(), "members");
    wake();
  }, [compose, wake]);

  const join = useMemo<GroupJoin>(
    () => ({
      join(memberElement, options) {
        const member: Member = {
          id: (nextMember += 1),
          element: memberElement,
          options,
          layers: new Map(),
          size: { width: 0, height: 0 },
          style: null,
          radiiKey: "",
          radii: null,
        };
        members.current.set(member.id, member);
        const handle: GlassSurfaceHandle = {
          id: -member.id,
          element: memberElement,
          get size() {
            return sizeOf(member);
          },
          get radii() {
            return radiiOf(member);
          },
          get smoothing() {
            return group.current.surface?.smoothing ?? 1;
          },
          get tone() {
            return group.current.surface?.tone ?? options.appearance ?? "light";
          },
          onTone(listener) {
            return group.current.surface?.onTone(listener) ?? (() => {});
          },
          setShapes(shapes, layer = "default") {
            member.layers.set(layer, shapes);
            push();
          },
          update(next) {
            member.options = { ...member.options, ...next };
            member.radii = null;
            group.current.surface?.update({ ...reach(), ...look() });
            push();
          },
          remove() {
            members.current.delete(member.id);
            push();
          },
        };
        return handle;
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [push, radiiOf],
  );

  return (
    <div data-lg-group="" {...props} ref={mergedRef}>
      <SurfaceContext value={surface}>
        <GroupContext value={join}>{children}</GroupContext>
      </SurfaceContext>
    </div>
  );
}
