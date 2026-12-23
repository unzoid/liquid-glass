import { Children, useRef } from "react";
import { GlassGroup, morphPose, morphScale, type GlassGroupProps } from "./group";
import { glideStyle, useGlassScene, useIsomorphicLayoutEffect, useMergedRef } from "./hooks";
import type { Ahead } from "../scene/ios/forecast";
import { useGlassTransition } from "./transition";

export interface GlassMorphProps extends GlassGroupProps {
  /** Split the first piece into a group, or gather the group back into the first piece. */
  expanded: boolean;
  /** Distance between the expanded pieces in pixels. Default: 16. */
  gap?: number;
  /** Axis along which pieces spread out. Default: "horizontal". */
  orientation?: "horizontal" | "vertical";
}

/** The size of the pieces that split off, `progress` of the way out. */
function pieceScale(progress: number): number {
  const folded = 1 - Math.min(1, Math.max(0, progress));
  return 1 - folded * folded;
}

/** Lay out glass children in a stable footprint. The first is also the collapsed control. */
export function GlassMorph({
  expanded,
  gap = 16,
  orientation = "horizontal",
  spacing = 12,
  style,
  children,
  ref,
  ...props
}: GlassMorphProps) {
  const host = useRef<HTMLDivElement>(null);
  const merged = useMergedRef(host, ref);
  const scene = useGlassScene();
  const offsets = useRef<{ piece: HTMLElement; x: number; y: number }[]>([]);
  const draw = (progress: number, ahead?: Ahead<number>) => {
    const root = host.current;
    if (!root) return;
    const scale = pieceScale(progress);
    const remaining = 1 - progress;
    const fade = Math.max(0, Math.min(1, (progress - 0.25) * 2));
    const fadeOpacity = String(fade * fade * (3 - 2 * fade));
    const controllers = !!scene?.controllers;
    morphScale.set(root, scale);
    const list = offsets.current;
    for (let i = 0; i < list.length; i += 1) {
      const { piece, x, y } = list[i]!;
      const px = x * remaining;
      const py = y * remaining;
      const ps = i === 0 ? 1 : scale;
      if (controllers) morphPose.set(piece, { x: px, y: py, scale: ps });
      else if (morphPose.has(piece)) morphPose.delete(piece);
      const plan = ahead
        ? ahead.plan((p) => {
            const f = Math.max(0, Math.min(1, (p - 0.25) * 2));
            return {
              transform: `translate(${x * (1 - p)}px,${y * (1 - p)}px) scale(${i === 0 ? 1 : pieceScale(p)})`,
              opacity: i === 0 ? "1" : String(f * f * (3 - 2 * f)),
            };
          })
        : undefined;
      glideStyle(
        scene,
        piece,
        {
          transform: `translate(${px}px,${py}px) scale(${ps})`,
          opacity: i === 0 ? "1" : fadeOpacity,
        },
        plan,
      );
    }
  };
  const spring = useGlassTransition(expanded, expanded, draw, {
    openResponse: 0.46,
    openDamping: 0.91,
    closeResponse: 0.42,
  });
  const drawRef = useRef(draw);
  useIsomorphicLayoutEffect(() => {
    drawRef.current = draw;
  });
  const observerRef = useRef<ResizeObserver | null>(null);
  const observedPieces = useRef<HTMLElement[]>([]);
  const layoutConfig = useRef({ gap, orientation, scene });
  useIsomorphicLayoutEffect(() => {
    const root = host.current;
    if (!root) return;
    const pieces = Array.from(root.querySelectorAll<HTMLElement>(":scope > [data-lg-piece]"));
    const prev = observedPieces.current;
    const samePieces =
      prev.length === pieces.length && pieces.every((piece, i) => prev[i] === piece);
    const sameLayout =
      layoutConfig.current.gap === gap &&
      layoutConfig.current.orientation === orientation &&
      layoutConfig.current.scene === scene;
    const layout = () => {
      // Measure the resting layout together; transforms never change these offsets.
      const x = root.clientWidth / 2,
        y = root.clientHeight / 2;
      offsets.current = observedPieces.current.map((piece) => ({
        piece,
        x: x - piece.offsetLeft - piece.offsetWidth / 2,
        y: y - piece.offsetTop - piece.offsetHeight / 2,
      }));
      drawRef.current(spring.current.value);
      layoutConfig.current.scene?.requestFrame();
    };
    if (!samePieces || !sameLayout || !observerRef.current) {
      observedPieces.current = pieces;
      layoutConfig.current = { gap, orientation, scene };
      layout();
      if (typeof ResizeObserver !== "undefined") {
        if (!observerRef.current) {
          observerRef.current = new ResizeObserver(layout);
          observerRef.current.observe(root);
        }
        if (!samePieces) {
          observerRef.current.disconnect();
          observerRef.current.observe(root);
          for (let i = 0; i < pieces.length; i += 1) observerRef.current.observe(pieces[i]!);
        }
      }
    }
  }, [children, gap, orientation, scene, spring]);
  useIsomorphicLayoutEffect(
    () => () => {
      observerRef.current?.disconnect();
      observerRef.current = null;
      observedPieces.current = [];
    },
    [],
  );
  return (
    <GlassGroup
      {...props}
      ref={merged}
      spacing={spacing}
      data-lg-morph=""
      data-expanded={expanded}
      style={{ gap, flexDirection: orientation === "horizontal" ? "row" : "column", ...style }}
    >
      {Children.toArray(children).map((child, i) => (
        <div
          key={typeof child === "object" && "key" in child ? child.key : i}
          data-lg-piece=""
          inert={!expanded && i > 0}
        >
          {child}
        </div>
      ))}
    </GlassGroup>
  );
}
