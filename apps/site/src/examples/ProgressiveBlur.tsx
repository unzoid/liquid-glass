import { memo, useMemo } from "react";
import type { CSSProperties } from "react";

/** The least a layer blurs, px: finer ones hardly show, and each costs a phone a pass every frame. */
const LEAST = 3;
const TO = { top: "bottom", bottom: "top" } as const;
/** How much of the tint is left on the way out. Eased, as a straight fade shows where it ends. */
const TINT = [1, 0.95, 0.82, 0.62, 0.38, 0.16, 0.04, 0];

/** A color at one edge, gone at the other. */
export const fade = (tint: string, side: "top" | "bottom") =>
  `linear-gradient(to ${TO[side]}, ${TINT.map(
    (left, i) =>
      `color-mix(in srgb, ${tint} ${left * 100}%, transparent) ${(i / (TINT.length - 1)) * 100}%`,
  ).join(", ")})`;

interface ProgressiveBlurProps {
  /** The edge where it is strongest. */
  readonly side?: "top" | "bottom";
  /** The blur at that edge, px. */
  readonly blur?: number;
  /** How much of the height keeps the full blur, %. */
  readonly hold?: number;
  /** A color laid over it, fading out with the blur. */
  readonly tint?: string;
  readonly shown?: boolean;
  readonly className?: string;
}

/**
 * Blur that comes on gradually toward one edge. CSS has one radius per element, so this is a
 * stack of them: each layer blurs half as much as the one before it, and shows only in its own
 * band, crossfading into the next.
 *
 * Adapted from `progressive-blur` by Andrew Prifer (MIT): https://github.com/AndrewPrifer/progressive-blur
 */
export const ProgressiveBlur = memo(function ProgressiveBlur({
  side = "top",
  blur = 20,
  hold = 20,
  tint,
  shown = true,
  className = "",
}: ProgressiveBlurProps) {
  const layerStyles = useMemo<readonly CSSProperties[]>(() => {
    const layers = Math.floor(Math.log2(blur / LEAST)) + 1;
    const step = (100 - hold) / layers;
    const at = (n: number) => `${(hold + n * step).toFixed(2)}%`;
    return Array.from({ length: layers }, (_, i) => {
      const filter = `blur(${(blur / 2 ** i).toFixed(2)}px)`;
      const band =
        i < 2
          ? `#000 ${at(i)}, transparent ${at(i + 1)}`
          : `transparent ${at(i - 2)}, #000 ${at(i - 1)}, #000 ${at(i)}, transparent ${at(i + 1)}`;
      const mask = `linear-gradient(to ${TO[side]}, ${band})`;
      return {
        WebkitBackdropFilter: filter,
        backdropFilter: filter,
        WebkitMaskImage: mask,
        maskImage: mask,
      } as CSSProperties;
    });
  }, [blur, hold, side]);

  const tintStyle = useMemo<CSSProperties | null>(
    () => (tint ? { background: fade(tint, side) } : null),
    [side, tint],
  );

  return (
    // The layers fade, not the box: behind a see-through parent there is nothing left to blur.
    <div className={`pb ${className}`} data-shown={shown ? "" : undefined} aria-hidden="true">
      {layerStyles.map((style, i) => (
        <i key={i} style={style} />
      ))}
      {tintStyle && <i style={tintStyle} />}
    </div>
  );
});
