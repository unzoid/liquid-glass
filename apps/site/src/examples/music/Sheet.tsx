import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, PointerEvent, ReactNode } from "react";
import { createStage, createTracker, project } from "../spring";
import type { SpringSpec } from "../spring";

/** Where a page grows out of, in points on the phone's screen. */
export interface Origin {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const OPEN: SpringSpec = { damping: 0.88, response: 0.46 };
const CLOSE: SpringSpec = { damping: 0.94, response: 0.4 };

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const unit = (n: number) => Math.min(1, Math.max(0, n));

interface SheetProps {
  /** Without one it slides in from the right. */
  readonly origin: Origin | null;
  readonly label: string;
  readonly look: "light" | "dark";
  /** The color of the page. */
  readonly ground?: string;
  readonly layer: number;
  readonly covered: boolean;
  readonly closing: boolean;
  readonly onBack: () => void;
  readonly onClosed: () => void;
  readonly children: ReactNode;
}

/**
 * A page over the one before it, as iOS opens an album: it grows out of the cover that was tapped
 * and shrinks back into it. A drag to the right takes hold of it and throws it back.
 */
export function Sheet({
  origin,
  label,
  look,
  ground,
  layer,
  covered,
  closing,
  onBack,
  onClosed,
  children,
}: SheetProps) {
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const shade = useRef<HTMLDivElement>(null);
  /** Which point of the page the finger holds, from 0 to 1. */
  const hold = useRef({ x: 0, y: 0 });
  const dims = useRef({ width: 393, height: 852 });
  const readDims = useCallback(() => {
    const el = box.current;
    if (el) dims.current = { width: el.offsetWidth || 393, height: el.offsetHeight || 852 };
  }, []);
  const [stage] = useState(() =>
    createStage({ out: 0, x: 0, y: 0 }, ({ out, x, y }) => {
      const { width, height } = dims.current;
      const away = unit(Math.hypot(x, y) / width);
      const dim = { opacity: 0.4 * unit(out) * (1 - away * 0.7) };
      if (!origin)
        return [
          [box.current, { transform: `translateX(${Math.max(0, (1 - out) * width + x)}px)` }],
          [shade.current, dim],
        ];
      const held = 1 - 0.32 * away;
      const from = origin.width / width;
      const left = mix(origin.x, x + (1 - held) * width * hold.current.x, out);
      const top = mix(origin.y, y + (1 - held) * height * hold.current.y, out);
      // Two frames slide against each other to cut the page to the cover's shape: the page stays
      // where it is, only transforms move, and the corners keep their curve.
      const cut = (1 - unit(out)) * Math.max(0, height - origin.height / from);
      return [
        [
          box.current,
          {
            transform: `translate(${left}px,${top}px) scale(${mix(from, held, out)})`,
            opacity: unit(out * 7),
          },
        ],
        [frame.current, { transform: `translateY(${-cut}px)` }],
        [page.current, { transform: `translateY(${cut}px)` }],
        [shade.current, dim],
      ];
    }),
  );
  /**
   * Rounded while it moves. At rest the screen's own corners do. A page that moves is captured
   * for the glass over it again and again, so its small print is left out of that until it rests.
   */
  const looseRef = useRef(false);
  const loosen = useCallback((loose: boolean) => {
    if (looseRef.current === loose) return;
    looseRef.current = loose;
    for (const part of box.current?.querySelectorAll("[data-fine]") ?? [])
      part.toggleAttribute("data-lg-ignore", loose);
    box.current?.toggleAttribute("data-loose", loose);
  }, []);

  useLayoutEffect(() => {
    readDims();
    stage.draw();
    loosen(true);
    void stage.to({ out: 1 }, OPEN).then(() => loosen(false));
    box.current?.focus({ preventScroll: true });
    return () => stage.stop();
  }, [loosen, readDims, stage]);

  const drag = useRef<{ id: number; x: number; y: number; scale: number; on: boolean } | null>(
    null,
  );
  const [tracker] = useState(createTracker);
  const thrown = useRef({ x: 0, y: 0 });

  const closed = useRef(onClosed);
  closed.current = onClosed;
  useLayoutEffect(() => {
    if (!closing) return;
    readDims();
    loosen(true);
    void stage.to({ out: 0, x: 0, y: 0 }, CLOSE, thrown.current).then(() => closed.current());
  }, [closing, loosen, readDims, stage]);

  const onDown = (event: PointerEvent<HTMLDivElement>) => {
    const el = event.target as Element;
    if (event.button !== 0 || closing || el.closest(".am-shelf")) return;
    const box = event.currentTarget;
    dims.current = { width: box.offsetWidth || 393, height: box.offsetHeight || 852 };
    const scale = box.getBoundingClientRect().width / dims.current.width || 1;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, scale, on: false };
    tracker.start(event.timeStamp, event.clientX / scale, event.clientY / scale);
  };
  const onMove = (event: PointerEvent<HTMLDivElement>) => {
    const now = drag.current;
    if (!now || event.pointerId !== now.id) return;
    const x = (event.clientX - now.x) / now.scale;
    const y = (event.clientY - now.y) / now.scale;
    tracker.add(event.timeStamp, event.clientX / now.scale, event.clientY / now.scale);
    if (!now.on) {
      if (Math.hypot(x, y) < 9) return;
      if (x < Math.abs(y) * 1.3) {
        drag.current = null;
        return;
      }
      now.on = true;
      // From here on, so the page doesn't jump by the distance it took to tell.
      now.x = event.clientX;
      now.y = event.clientY;
      const rect = event.currentTarget.getBoundingClientRect();
      hold.current = {
        x: unit((event.clientX - rect.left) / rect.width),
        y: unit((event.clientY - rect.top) / rect.height),
      };
      event.currentTarget.setPointerCapture(event.pointerId);
      loosen(true);
      return;
    }
    stage.set(origin ? { x, y } : { x: Math.max(0, x), y: 0 });
  };
  const onUp = (event: PointerEvent<HTMLDivElement>) => {
    const now = drag.current;
    if (!now || event.pointerId !== now.id) return;
    drag.current = null;
    if (!now.on) return;
    const speed =
      event.type === "pointercancel" ? { x: 0, y: 0 } : tracker.velocity(event.timeStamp);
    if (stage.now().x + project(speed.x, 0.994) > event.currentTarget.offsetWidth * 0.36) {
      thrown.current = origin ? speed : { x: speed.x, y: 0 };
      onBack();
    } else void stage.to({ x: 0, y: 0 }, OPEN, speed).then(() => loosen(false));
  };

  return (
    <div className="am-layer" style={{ zIndex: layer }} inert={covered || closing}>
      <div ref={shade} className="am-shade" />
      <div
        ref={box}
        className="am-sheet"
        data-look={look}
        style={{ "--page": ground } as CSSProperties}
        role="region"
        aria-label={label}
        tabIndex={-1}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
      >
        <div ref={frame} className="am-frame">
          <div ref={page} className="am-page">
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}
