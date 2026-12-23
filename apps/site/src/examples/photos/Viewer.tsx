import {
  GlassButton,
  GlassSurface,
  GlassToolbar,
  GlassToolbarButton,
} from "@moerat/liquid-glass/react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent, RefObject } from "react";
import { flushSync } from "react-dom";
import { createStage, createTracker, project, rubber } from "../spring";
import type { SpringSpec } from "../spring";
import {
  BackGlyph,
  HeartFillGlyph,
  HeartGlyph,
  InfoGlyph,
  ShareGlyph,
  TrashGlyph,
} from "../symbols";
import { fullOf, thumbOf } from "./library";
import type { Item } from "./library";

interface ViewerProps {
  readonly items: readonly Item[];
  readonly start: number;
  /** The screen the viewer fills. */
  readonly stage: RefObject<HTMLDivElement | null>;
  readonly favorites: ReadonlySet<number>;
  readonly onFavorite: (key: number) => void;
  readonly onShare: () => void;
  /** Asks to delete the photo; once it leaves `items`, the next one shows. */
  readonly onDelete: (key: number) => void;
  /** Which photo is open, so its cell in the grid stays empty; null once it is back. */
  readonly onShow: (key: number | null) => void;
  readonly onClose: () => void;
  /** Something is open over the viewer, so the keys are for that. */
  readonly covered: boolean;
}

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const OPEN: SpringSpec = { damping: 0.86, response: 0.4 };
const CLOSE: SpringSpec = { damping: 0.92, response: 0.36 };
const PAGE: SpringSpec = { damping: 1, response: 0.36 };
const GAP = 20;
const STRIP = 25;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** An element's box in the screen's own points, whatever the phone is scaled to. */
function boxIn(element: Element, stage: HTMLElement): Box {
  const r = element.getBoundingClientRect();
  const s = stage.getBoundingClientRect();
  const scale = s.width / stage.offsetWidth || 1;
  return {
    x: (r.left - s.left) / scale,
    y: (r.top - s.top) / scale,
    width: r.width / scale,
    height: r.height / scale,
  };
}

/** Where a photo rests: as large as fits, centered. */
function fit(aspect: number, width: number, height: number): Box {
  const w = Math.min(width, height * aspect);
  const h = w / aspect;
  return { x: (width - w) / 2, y: (height - h) / 2, width: w, height: h };
}

/**
 * One photo, full screen. It grows out of its cell and returns to it; a sideways swipe turns
 * the page, a downward one throws the photo back, a double tap zooms in.
 */
export function Viewer({
  items,
  start,
  stage,
  favorites,
  onFavorite,
  onShare,
  onDelete,
  onShow,
  onClose,
  covered,
}: ViewerProps) {
  const [page, setIndex] = useState(() =>
    Math.max(
      0,
      items.findIndex((item) => item.key === start),
    ),
  );
  const index = Math.min(page, items.length - 1);
  const [chrome, setChrome] = useState(false);
  const [info, setInfo] = useState(false);
  const [paging, setPaging] = useState(false);
  const item = items[index]!;

  const backdrop = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const hero = useRef<HTMLDivElement>(null);
  const picture = useRef<HTMLDivElement>(null);
  const closing = useRef(false);
  const at = useRef(index);
  at.current = index;

  const stageSize = useRef({
    width: stage.current?.clientWidth || 393,
    height: stage.current?.clientHeight || 852,
  });
  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => {
      stageSize.current = { width: el.clientWidth || 393, height: el.clientHeight || 852 };
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [stage]);
  const size = useCallback(() => stageSize.current, []);

  const cellOf = useCallback(
    (key: number): Element | null => {
      const cells = stage.current?.querySelectorAll(`.ph-cell[data-key="${key}"]`) ?? [];
      // The page on top holds the last match; anything out of view is no place to return to.
      const cell = [...cells].findLast((el) => el.getClientRects().length > 0);
      if (!cell || !stage.current) return null;
      const box = boxIn(cell, stage.current);
      const { height } = size();
      return box.y + box.height > 60 && box.y < height - 40 ? cell : null;
    },
    [size, stage],
  );

  /** The cell the photo grows out of or shrinks into; null when that is out of view. */
  const from = useRef<Box | null>(null);
  const latest = useRef(items);
  latest.current = items;
  /**
   * Everything that moves, posed together: how far out of its cell the photo is, the drag, the
   * zoom, and the page being turned. The photo keeps its size and is scaled, its picture scaled
   * back inside it, so a square cell opens up without squashing what it shows.
   */
  const [m] = useState(() =>
    createStage({ grown: 0, x: 0, y: 0, scale: 1, page: 0 }, ({ grown, x, y, scale, page }) => {
      const shownItem = latest.current[at.current];
      if (!hero.current || !shownItem) return [];
      const { width, height } = size();
      const rest = fit(shownItem.aspect, width, height);
      const pull = Math.min(1, Math.max(0, y) / 320);
      const shrink = scale * (1 - 0.28 * pull);
      const cell = from.current ?? {
        x: rest.x + rest.width * 0.2,
        y: rest.y + rest.height * 0.2,
        width: rest.width * 0.6,
        height: rest.height * 0.6,
      };
      const w = Math.max(1, mix(cell.width, rest.width * shrink, grown)) / rest.width;
      const h = Math.max(1, mix(cell.height, rest.height * shrink, grown)) / rest.height;
      const left = mix(cell.x + cell.width / 2, rest.x + rest.width / 2 + x, grown);
      const top = mix(cell.y + cell.height / 2, rest.y + rest.height / 2 + y, grown);
      const cover = Math.max(w, h);
      const clamp = (value: number) => Math.min(1, Math.max(0, value));
      return [
        [
          hero.current,
          {
            transform: `translate(${left - rest.width / 2}px,${top - rest.height / 2}px) scale(${w},${h})`,
            opacity: from.current ? 1 : clamp(grown * 1.6),
          },
        ],
        [picture.current, { transform: `scale(${cover / w},${cover / h})` }],
        [backdrop.current, { opacity: clamp(grown) * (1 - 0.75 * pull) }],
        [track.current, { transform: `translate3d(${page}px,0,0)` }],
      ];
    }),
  );

  useLayoutEffect(() => {
    const cell = cellOf(start);
    from.current = cell && stage.current ? boxIn(cell, stage.current) : null;
    m.draw();
    onShow(start);
    void m.to({ grown: 1 }, OPEN);
    const id = window.setTimeout(() => setChrome(true), 60);
    return () => {
      window.clearTimeout(id);
      m.stop();
      onShow(null);
    };
    // Grows once, from the cell that was tapped.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!closing.current) onShow(item.key);
  }, [item.key, onShow]);

  const close = useCallback(
    (velocity = 0) => {
      if (closing.current) return;
      closing.current = true;
      setChrome(false);
      setInfo(false);
      const { y } = m.now();
      const cell = cellOf(items[at.current]!.key);
      from.current = cell && stage.current ? boxIn(cell, stage.current) : null;
      void m
        .to({ grown: 0, x: 0, y: Math.max(0, y), scale: 1, page: 0 }, CLOSE, { y: velocity })
        .then(() => {
          onShow(null);
          onClose();
        });
    },
    [cellOf, items, m, onClose, onShow, stage],
  );

  /** Which way the page is turning by itself. */
  const heading = useRef(0);
  const turn = useCallback(
    (step: number, velocity = 0) => {
      const next = Math.max(0, Math.min(items.length - 1, at.current + step));
      const { width } = size();
      setInfo(false);
      heading.current = next - at.current;
      if (next === at.current) {
        void m.to({ page: 0 }, PAGE, { page: velocity }).then(() => setPaging(false));
        return;
      }
      setPaging(true);
      void m
        .to({ page: (at.current - next) * (width + GAP) }, PAGE, { page: velocity })
        .then(() => {
          heading.current = 0;
          // Within one frame: the page returns to the middle as the next photo takes its place.
          flushSync(() => {
            setIndex(next);
            setPaging(false);
          });
          m.set({ page: 0 });
        });
    },
    [items.length, m, size],
  );

  useLayoutEffect(() => m.draw(), [m, index, items]);

  useEffect(() => {
    if (covered) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close();
      } else if (event.key === "ArrowRight") turn(1);
      else if (event.key === "ArrowLeft") turn(-1);
    };
    // Capture, so leaving a photo with Escape doesn't also leave the page around it.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [close, covered, turn]);

  const drag = useRef<{
    id: number;
    x: number;
    y: number;
    /** The photo's place and the turning page's, as the finger landed. */
    px: number;
    py: number;
    page: number;
    axis: "x" | "y" | "pan" | null;
    k: number;
  } | null>(null);
  const tracker = useRef(createTracker());
  const tap = useRef({ t: 0, x: 0, y: 0, timer: 0 });
  useEffect(() => () => window.clearTimeout(tap.current.timer), []);

  const onDown = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current || closing.current || event.button !== 0) return;
    const el = stage.current;
    const k = el ? el.offsetWidth / el.getBoundingClientRect().width : 1;
    const { x: px, y: py, page: turning } = m.now();
    let page = turning;
    if (page) {
      // Caught while turning: every flick counts from the photo the last one was heading for.
      const step = heading.current;
      if (step) {
        page += step * (size().width + GAP);
        flushSync(() => setIndex(at.current + step));
      }
      heading.current = 0;
      m.set({ page });
      setPaging(true);
    }
    drag.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      px,
      py,
      page,
      axis: null,
      k,
    };
    tracker.current.start(event.timeStamp, event.clientX * k, event.clientY * k);
  };
  const onMove = (event: PointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    if (!state || event.pointerId !== state.id) return;
    const dx = (event.clientX - state.x) * state.k;
    const dy = (event.clientY - state.y) * state.k;
    if (!state.axis) {
      if (Math.hypot(dx, dy) < 7) return;
      state.axis = m.now().scale > 1.01 ? "pan" : Math.abs(dx) > Math.abs(dy) ? "x" : "y";
      event.currentTarget.setPointerCapture(event.pointerId);
      if (state.axis === "x") setPaging(true);
      if (state.axis === "y" && dy > 0) setChrome(false);
    }
    tracker.current.add(event.timeStamp, event.clientX * state.k, event.clientY * state.k);
    const { width, height } = size();
    if (state.axis === "x") {
      const to = state.page + dx;
      const edge = (at.current === 0 && to > 0) || (at.current === items.length - 1 && to < 0);
      m.set({ page: edge ? rubber(to, width) : to });
    } else if (state.axis === "y") {
      m.set({ x: dy > 0 ? dx : 0, y: dy > 0 ? dy : rubber(dy, height) * 0.4 });
    } else {
      const rest = fit(items[at.current]!.aspect, width, height);
      const hold = (value: number, limit: number) =>
        Math.abs(value) <= limit
          ? value
          : Math.sign(value) * limit + rubber(value - Math.sign(value) * limit, width);
      const { scale } = m.now();
      m.set({
        x: hold(state.px + dx, Math.max(0, (rest.width * scale - width) / 2)),
        y: hold(state.py + dy, Math.max(0, (rest.height * scale - height) / 2)),
      });
    }
  };
  const onUp = (event: PointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    if (!state || event.pointerId !== state.id) return;
    drag.current = null;
    const v = tracker.current.velocity(event.timeStamp);
    const { width, height } = size();
    const here = m.now();
    if (state.axis === "x" || (!state.axis && here.page)) {
      const end = here.page + project(v.x, 0.99);
      const flicked = Math.abs(v.x) > 250;
      turn(flicked ? -Math.sign(v.x) : end < -width / 2 ? 1 : end > width / 2 ? -1 : 0, v.x);
      return;
    }
    if (state.axis === "y") {
      if (here.y > 90 || v.y > 500) close(v.y);
      else {
        void m.to({ x: 0, y: 0 }, OPEN, v);
        setChrome(true);
      }
      return;
    }
    if (state.axis === "pan") {
      const rest = fit(items[at.current]!.aspect, width, height);
      const end = (value: number, speed: number, limit: number) =>
        Math.max(-limit, Math.min(limit, value + project(speed, 0.99)));
      void m.to(
        {
          x: end(here.x, v.x, Math.max(0, (rest.width * here.scale - width) / 2)),
          y: end(here.y, v.y, Math.max(0, (rest.height * here.scale - height) / 2)),
        },
        PAGE,
        v,
      );
      return;
    }
    // A tap: once hides the buttons, twice zooms to the point tapped.
    const last = tap.current;
    window.clearTimeout(last.timer);
    if (event.timeStamp - last.t < 280 && Math.hypot(state.x - last.x, state.y - last.y) < 30) {
      last.t = 0;
      zoomTo(state.x, state.y);
      return;
    }
    tap.current = {
      t: event.timeStamp,
      x: state.x,
      y: state.y,
      timer: window.setTimeout(() => {
        setInfo(false);
        setChrome((shown) => !shown);
      }, 240),
    };
  };
  const zoomTo = (clientX: number, clientY: number) => {
    if (m.now().scale > 1.01) {
      void m.to({ scale: 1, x: 0, y: 0 }, OPEN);
      setChrome(true);
      return;
    }
    const { width, height } = size();
    const el = stage.current!;
    const box = el.getBoundingClientRect();
    const k = el.offsetWidth / box.width;
    const rest = fit(item.aspect, width, height);
    const scale = Math.max(2.2, height / rest.height);
    const px = (clientX - box.left) * k - width / 2;
    const py = (clientY - box.top) * k - height / 2;
    const limit = (value: number, room: number) => Math.max(-room, Math.min(room, value));
    void m.to(
      {
        scale,
        x: limit(-px * (scale - 1), Math.max(0, (rest.width * scale - width) / 2)),
        y: limit(-py * (scale - 1), Math.max(0, (rest.height * scale - height) / 2)),
      },
      OPEN,
    );
    setChrome(false);
  };

  // The strip shows a window of thumbnails around the open photo, and scrubs through them.
  const strip = useMemo(() => {
    const from = Math.max(0, index - 14);
    return items.slice(from, index + 15).map((entry, i) => ({ entry, at: from + i }));
  }, [index, items]);
  const scrub = useRef<{ id: number; x: number; from: number } | null>(null);

  const favorite = favorites.has(item.key);
  const { day, time } = useMemo(
    () => ({
      day: item.date.toLocaleDateString("en-US", {
        month: "long",
        day: "numeric",
        year: "numeric",
      }),
      time: item.date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }),
    }),
    [item.date],
  );
  const { width, height } = size();
  const resting = fit(item.aspect, width, height);

  return (
    <div
      className="ph-viewer"
      role="dialog"
      aria-label={item.label}
      data-chrome={chrome ? "" : undefined}
    >
      <div ref={backdrop} className="ph-viewer-back" />
      <div
        className="ph-viewer-touch"
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
      >
        <div ref={track} className="ph-viewer-track">
          {paging &&
            [index - 1, index + 1].map((i) => {
              const near = items[i];
              if (!near) return null;
              const rest = fit(near.aspect, width, height);
              return (
                <div
                  key={near.key}
                  className="ph-viewer-near"
                  style={{
                    left: rest.x + (i - index) * (width + GAP),
                    top: rest.y,
                    width: rest.width,
                    height: rest.height,
                    backgroundImage: `url(${thumbOf(near.picture)})`,
                  }}
                >
                  <img src={fullOf(near.picture)} alt="" decoding="async" draggable={false} />
                </div>
              );
            })}
          <div
            ref={hero}
            className="ph-viewer-hero"
            style={{ width: resting.width, height: resting.height }}
          >
            <div
              ref={picture}
              className="ph-viewer-picture"
              style={{ backgroundImage: `url(${thumbOf(item.picture)})` }}
            >
              <img
                key={item.key}
                src={fullOf(item.picture)}
                alt={item.label}
                decoding="async"
                draggable={false}
              />
            </div>
          </div>
        </div>
      </div>

      <div className="ph-viewer-top" inert={!chrome}>
        <GlassButton
          className="ph-round44"
          radius="capsule"
          aria-label="Back to the library"
          onClick={() => close()}
        >
          <BackGlyph size={24} />
        </GlassButton>
        <GlassSurface className="ph-viewer-date" radius="capsule">
          <b>{day}</b>
          <span>{time}</span>
        </GlassSurface>
      </div>

      {info && (
        <GlassSurface enter className="ph-viewer-info" radius={26} floating>
          <b>{item.label[0]!.toUpperCase() + item.label.slice(1)}</b>
          <span>
            {day} at {time}
          </span>
          <span>
            Photo {index + 1} of {items.length}
            {item.seconds === null ? "" : `, ${item.seconds} s video`}
          </span>
        </GlassSurface>
      )}

      <div className="ph-viewer-bottom" inert={!chrome}>
        <div
          className="ph-strip"
          aria-hidden="true"
          onPointerDown={(event) => {
            scrub.current = { id: event.pointerId, x: event.clientX, from: at.current };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            const state = scrub.current;
            const el = stage.current;
            if (!state || !el || event.pointerId !== state.id) return;
            const k = el.offsetWidth / el.getBoundingClientRect().width;
            const to = Math.round(state.from - ((event.clientX - state.x) * k) / STRIP);
            const next = Math.max(0, Math.min(items.length - 1, to));
            if (next !== at.current) setIndex(next);
          }}
          onPointerUp={() => (scrub.current = null)}
          onPointerCancel={() => (scrub.current = null)}
        >
          {strip.map(({ entry, at: i }) => (
            <span
              key={entry.key}
              data-current={i === index ? "" : undefined}
              style={{
                backgroundImage: `url(${thumbOf(entry.picture)})`,
                transform: `translateX(${(i - index) * STRIP + Math.sign(i - index) * 14}px)`,
              }}
            />
          ))}
        </div>
        <div className="ph-viewer-tools">
          <GlassButton className="ph-round" radius="capsule" aria-label="Share" onClick={onShare}>
            <ShareGlyph size={25} />
          </GlassButton>
          <GlassToolbar className="ph-viewer-bar" aria-label="Photo">
            <GlassToolbarButton
              aria-label={favorite ? "Remove from Favorites" : "Add to Favorites"}
              aria-pressed={favorite}
              onClick={() => onFavorite(item.key)}
            >
              <span className="ph-pop" key={String(favorite)}>
                {favorite ? <HeartFillGlyph size={25} /> : <HeartGlyph size={25} />}
              </span>
            </GlassToolbarButton>
            <GlassToolbarButton
              aria-label="Info"
              aria-expanded={info}
              onClick={() => setInfo(!info)}
            >
              <InfoGlyph size={25} />
            </GlassToolbarButton>
          </GlassToolbar>
          <GlassButton
            className="ph-round"
            radius="capsule"
            aria-label="Delete"
            onClick={() => onDelete(item.key)}
          >
            <TrashGlyph size={25} />
          </GlassButton>
        </div>
      </div>
    </div>
  );
}
