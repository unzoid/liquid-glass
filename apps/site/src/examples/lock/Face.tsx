import { GlassSurface } from "@moerat/liquid-glass/react";
import { memo, useId, useMemo } from "react";
import { LinkGlyph, RainGlyph } from "../symbols";
import { CLOCK, clockFace } from "./clock";
import { wallpaperOf } from "./wallpapers";
import type { Card } from "./wallpapers";

export const CLOCK_TOP = 114;
/** Margin around the clock so its 5 px drop shadow is never clipped by the SVG box. */
const SHADOW_PAD = 16;

interface FaceProps {
  readonly card: Card;
  readonly time: string;
  readonly date: string;
  readonly width: number;
  readonly height: number;
  /** Draw the Focus button as glass: for the cards near the middle. */
  readonly live: boolean;
}

/**
 * A lock screen: the wallpaper, the date and clock, whatever stands in front of the clock, and
 * the widgets. Always laid out full size; the gallery scales it.
 */
export const Face = memo(function Face({ card, time, date, width, height, live }: FaceProps) {
  const id = useId();
  const { wallpaper } = card;
  const clock = useMemo(
    () => clockFace(time, width / 2, CLOCK_TOP, card.height, card.weight, width - 62),
    [time, width, card.height, card.weight],
  );
  const glass = card.style === "glass";
  const bounds = {
    x: 0,
    y: CLOCK_TOP,
    width,
    height: card.height,
  };
  // Tightly bound the SVG to the clock + its drop shadow instead of rasterizing the full screen.
  const svgLeft = Math.max(0, Math.floor(clock.left - SHADOW_PAD));
  const svgRight = Math.min(width, Math.ceil(clock.left + clock.width + SHADOW_PAD));
  const svgTop = Math.max(0, CLOCK_TOP - SHADOW_PAD);
  const svgBottom = Math.min(height, Math.ceil(CLOCK_TOP + card.height + SHADOW_PAD + 2));
  const svgWidth = Math.max(1, svgRight - svgLeft);
  const svgHeight = Math.max(1, svgBottom - svgTop);
  const loading = live ? "eager" : "lazy";
  return (
    <>
      <img
        className="lk-paper"
        src={wallpaperOf(wallpaper.id)}
        alt=""
        loading={loading}
        decoding="async"
        draggable={false}
      />
      <p className="lk-date">{date}</p>
      <svg
        className="lk-clock"
        style={{ top: svgTop, left: svgLeft }}
        width={svgWidth}
        height={svgHeight}
        viewBox={`${svgLeft} ${svgTop} ${svgWidth} ${svgHeight}`}
        role="img"
        aria-label={time}
      >
        <defs>
          <clipPath id={`${id}c`}>
            <rect {...bounds} />
          </clipPath>
          <mask id={`${id}m`} maskUnits="userSpaceOnUse" {...bounds}>
            <Strokes path={clock.outer} dots={clock.dots} weight={card.weight} color="#fff" />
          </mask>
          <mask id={`${id}r`} maskUnits="userSpaceOnUse" {...bounds}>
            <Strokes path={clock.outer} dots={clock.dots} weight={card.weight} color="#fff" />
            <Strokes
              path={clock.inner}
              dots={clock.dots}
              weight={card.weight - 2 * CLOCK.rim}
              inset={CLOCK.rim}
              color="#000"
            />
          </mask>
          <linearGradient id={`${id}l`} x1="0" y1="0" x2="0.35" y2="1">
            <stop offset="0" stopColor="#fff" stopOpacity="0.95" />
            <stop offset="0.4" stopColor="#fff" stopOpacity="0.3" />
            <stop offset="0.72" stopColor="#fff" stopOpacity="0.45" />
            <stop offset="1" stopColor="#fff" stopOpacity="0.95" />
          </linearGradient>
          <linearGradient id={`${id}s`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#fff" stopOpacity="0" />
            <stop offset="0.72" stopColor="#fff" stopOpacity="0.32" />
            <stop offset="1" stopColor="#fff" stopOpacity="0.12" />
          </linearGradient>
        </defs>
        <g clipPath={`url(#${id}c)`}>
          {glass ? (
            <>
              <g mask={`url(#${id}m)`}>
                <image
                  href={wallpaperOf(wallpaper.id, "lit")}
                  x={0}
                  y={0}
                  width={width}
                  height={height}
                  preserveAspectRatio="xMidYMid slice"
                />
                <rect {...bounds} fill={`url(#${id}s)`} />
              </g>
              <rect {...bounds} fill={`url(#${id}l)`} mask={`url(#${id}r)`} />
            </>
          ) : (
            <Strokes path={clock.outer} dots={clock.dots} weight={card.weight} color={card.color} />
          )}
        </g>
      </svg>
      {wallpaper.depth && (
        <img
          className="lk-paper"
          src={wallpaperOf(wallpaper.id, "front")}
          alt=""
          loading={loading}
          decoding="async"
          draggable={false}
        />
      )}
      <div className="lk-widgets">
        <div className="lk-weather">
          <b>
            <RainGlyph size={24} /> 7°
          </b>
          <span>Drizzle</span>
          <span className="lk-dim">↑8° ↓6°</span>
        </div>
        <div className="lk-next">
          <b>Up Next</b>
          <span className="lk-next-pill">Lunch, 12:30</span>
        </div>
      </div>
      {live ? (
        <GlassSurface className="lk-focus" radius="capsule" appearance="dark" adaptive={false}>
          <LinkGlyph size={20} /> Focus
        </GlassSurface>
      ) : (
        <div className="lk-focus lk-focus-still">
          <LinkGlyph size={20} /> Focus
        </div>
      )}
    </>
  );
});

function Strokes({
  path,
  dots,
  weight,
  inset = 0,
  color,
}: {
  readonly path: string;
  readonly dots: ReturnType<typeof clockFace>["dots"];
  readonly weight: number;
  readonly inset?: number;
  readonly color: string;
}) {
  return (
    <>
      <path d={path} fill="none" stroke={color} strokeWidth={weight} strokeMiterlimit={3} />
      {dots.map((dot) => (
        <circle key={dot.y} cx={dot.x} cy={dot.y} r={dot.r - inset} fill={color} />
      ))}
    </>
  );
}
