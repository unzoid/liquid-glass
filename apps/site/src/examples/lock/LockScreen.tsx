import {
  GlassButton,
  GlassMenu,
  GlassMenuHeading,
  GlassMenuItem,
  GlassMenuPopup,
  GlassMenuTrigger,
  GlassScene,
  GlassSegmented,
  GlassSegmentedItem,
  GlassSlider,
  GlassSurface,
} from "@moerat/liquid-glass/react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, PointerEvent } from "react";
import { flushSync } from "react-dom";
import { SCREEN } from "../frames";
import { usePresence } from "../presence";
import { createStage, createTracker, project, rubber, springCss } from "../spring";
import type { Look, SpringSpec } from "../spring";
import {
  CameraFillGlyph,
  CheckGlyph,
  CloseGlyph,
  LockGlyph,
  PlusGlyph,
  TorchGlyph,
  TrashGlyph,
} from "../symbols";
import { CLOCK, clockFace } from "./clock";
import { CLOCK_TOP, Face } from "./Face";
import { COLORS, FIRST_CARDS, newCard, WALLPAPERS, wallpaperOf } from "./wallpapers";
import type { Card } from "./wallpapers";
import "./lock.css";

type Mode = "gallery" | "lock" | "edit";

const ZOOM: SpringSpec = { damping: 0.88, response: 0.46 };
const SNAP: SpringSpec = { damping: 1, response: 0.4 };
const LIFT = 104;
const HOLD_MS = 420;
const SPRING = springCss({ damping: 0.86, response: 0.44 });
const STYLE = { "--move": SPRING.easing, "--move-t": SPRING.duration } as CSSProperties;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

function formatNow(now: Date) {
  return {
    time: now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).slice(0, -3),
    date: now
      .toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })
      .replace(",", ""),
  };
}

function useNow() {
  const [clock, setClock] = useState(() => formatNow(new Date()));
  useEffect(() => {
    let timer = 0;
    const schedule = () => {
      const now = new Date();
      const msToMinute = (60 - now.getSeconds()) * 1000 - now.getMilliseconds() + 50;
      timer = window.setTimeout(() => {
        const next = formatNow(new Date());
        setClock((prev) =>
          prev.time === next.time && prev.date === next.date ? prev : next,
        );
        schedule();
      }, msToMinute);
    };
    schedule();
    return () => window.clearTimeout(timer);
  }, []);
  return clock;
}

export default function LockScreen() {
  const { time, date } = useNow();
  const [cards, setCards] = useState(FIRST_CARDS);
  const [index, setIndex] = useState(1);
  const [mode, setMode] = useState<Mode>("gallery");
  const [lifted, setLifted] = useState(false);
  /** Being dragged up. */
  const [raised, setRaised] = useState(false);
  const [torch, setTorch] = useState(false);
  const [size, setSize] = useState<{ width: number; height: number }>(SCREEN);
  const nextKey = useRef(100);
  /** What the editor's Cancel goes back to. */
  const before = useRef<Card | null>(null);

  const root = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const card = cards[Math.min(index, cards.length - 1)]!;

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const measure = () =>
      setSize({ width: el.clientWidth || SCREEN.width, height: el.clientHeight || SCREEN.height });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // The gallery's geometry. `at` is the card in the middle, fractions included; `open` goes from
  // the gallery (0) to a card that fills the screen (1); `lift` raises the middle card.
  const layout = useRef({ size, count: cards.length });
  layout.current = { size, count: cards.length };
  const [m] = useState(() =>
    createStage({ at: 1, open: 0, lift: 0, press: 1 }, ({ at, open, lift, press }) => {
      const { width, height } = layout.current.size;
      const top = height * 0.15;
      const small = (height - 128 - top) / height;
      const scale = mix(small, 1, open) * press;
      const y = mix(top + (height - 128 - top) / 2 - height / 2, 0, open);
      const step = mix(width * small + 24.5, width + 60, Math.max(0, open));
      const children = track.current?.children;
      if (!children) return [];
      const out: (readonly [HTMLElement, Look])[] = [];
      const cull = width * 1.5;
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        if (!(child instanceof HTMLElement)) continue;
        const x = (i - at) * step;
        const raise = lift * Math.max(0, 1 - Math.abs(i - at));
        out.push([
          child,
          {
            transform: `translate3d(${x}px,${y - raise}px,0) scale(${scale})`,
            visibility: Math.abs(x) > cull ? "hidden" : "visible",
          },
        ]);
      }
      return out;
    }),
  );
  useLayoutEffect(() => m.draw(), [m, cards, size]);
  useEffect(() => () => m.stop(), [m]);

  const goTo = useCallback(
    (to: number, velocity?: number) => {
      const next = Math.max(0, Math.min(layout.current.count - 1, to));
      setIndex(next);
      void m.to({ at: next }, SNAP, { at: velocity });
    },
    [m],
  );
  const drop = useCallback(() => {
    setLifted(false);
    void m.to({ lift: 0 }, SNAP);
  }, [m]);
  const show = useCallback(
    (next: Mode) => {
      setMode(next);
      setLifted(false);
      void m.to({ lift: 0 }, SNAP);
      void m.to({ open: next === "gallery" ? 0 : 1 }, ZOOM);
    },
    [m],
  );

  const change = (next: Partial<Card>) =>
    setCards((all) => all.map((one) => (one.key === card.key ? { ...one, ...next } : one)));
  const edit = () => {
    before.current = card;
    show("edit");
  };
  const cancel = () => {
    const was = before.current;
    if (was) setCards((all) => all.map((one) => (one.key === was.key ? was : one)));
    show("gallery");
  };
  const add = (id: string) => {
    const wallpaper = WALLPAPERS.find((one) => one.id === id);
    if (!wallpaper) return;
    const key = (nextKey.current += 1);
    layout.current.count = cards.length + 1;
    setCards([...cards, newCard(key, wallpaper)]);
    requestAnimationFrame(() => goTo(cards.length));
  };
  const remove = () => {
    if (cards.length < 2) return;
    setLifted(false);
    const gone = index;
    // It leaves upward, then the cards after it close the gap.
    void m.to({ lift: size.height }, SNAP, { lift: 1800 }).then(() => {
      const rest = cards.filter((_, i) => i !== gone);
      const to = Math.min(gone, rest.length - 1);
      layout.current.count = rest.length;
      flushSync(() => {
        setCards(rest);
        setIndex(to);
      });
      m.set({ lift: 0, at: to === gone ? gone - 1 + 0.001 : gone });
      void m.to({ at: to }, SNAP);
    });
  };

  // One gesture on the cards: sideways browses, up lifts the card off, a tap opens it, and
  // holding a full screen shrinks it back into the gallery.
  const drag = useRef<{
    id: number;
    x: number;
    y: number;
    at: number;
    lift: number;
    axis: "x" | "y" | null;
    k: number;
    held: boolean;
  } | null>(null);
  const tracker = useRef(createTracker());
  const hold = useRef(0);
  useEffect(() => () => window.clearTimeout(hold.current), []);
  const step = () => size.width * ((size.height * 0.85 - 128) / size.height) + 24.5;

  const onDown = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current || event.button !== 0 || mode === "edit") return;
    const el = root.current;
    const k = el ? el.offsetWidth / el.getBoundingClientRect().width : 1;
    const here = m.now();
    drag.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      at: here.at,
      lift: here.lift,
      axis: null,
      k,
      held: false,
    };
    tracker.current.start(event.timeStamp, event.clientX * k, event.clientY * k);
    if (mode === "gallery") m.set({ at: here.at });
    else {
      void m.to({ press: 0.97 }, { damping: 1, response: 0.5 });
      hold.current = window.setTimeout(() => {
        if (!drag.current) return;
        drag.current.held = true;
        void m.to({ press: 1 }, ZOOM);
        show("gallery");
      }, HOLD_MS);
    }
  };
  const onMove = (event: PointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    if (!state || event.pointerId !== state.id || state.held) return;
    const dx = (event.clientX - state.x) * state.k;
    const dy = (event.clientY - state.y) * state.k;
    if (mode !== "gallery") {
      if (Math.hypot(dx, dy) > 12) window.clearTimeout(hold.current);
      return;
    }
    if (!state.axis) {
      if (Math.hypot(dx, dy) < 6) return;
      state.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
      event.currentTarget.setPointerCapture(event.pointerId);
      if (state.axis === "x" && lifted) drop();
      if (state.axis === "y") setRaised(true);
    }
    tracker.current.add(event.timeStamp, event.clientX * state.k, event.clientY * state.k);
    if (state.axis === "x") {
      const to = state.at - dx / step();
      const last = cards.length - 1;
      const over = to < 0 ? to : to > last ? to - last : 0;
      const next = over ? to - over + rubber(over * step(), size.width) / step() : to;
      m.set({ at: next });
      const nearest = Math.max(0, Math.min(last, Math.round(next)));
      if (nearest !== index) setIndex(nearest);
    } else {
      const to = state.lift - dy;
      m.set({ lift: to > 0 ? to : rubber(to, 200) });
    }
  };
  const onUp = (event: PointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    if (!state || event.pointerId !== state.id) return;
    drag.current = null;
    setRaised(false);
    window.clearTimeout(hold.current);
    void m.to({ press: 1 }, ZOOM);
    if (mode !== "gallery" || state.held) return;
    const v = tracker.current.velocity(event.timeStamp);
    if (state.axis === "x") {
      const wide = step();
      const speed = -v.x / wide;
      const end = m.now().at - project(v.x, 0.99) / wide;
      // A flick turns one card, however hard it is.
      const from = Math.round(state.at);
      goTo(Math.max(from - 1, Math.min(from + 1, Math.round(end))), speed);
      return;
    }
    if (state.axis === "y") {
      const up = m.now().lift - project(v.y, 0.99) > LIFT * 0.6 && cards.length > 1;
      setLifted(up);
      void m.to({ lift: up ? LIFT : 0 }, SNAP, { lift: -v.y });
      return;
    }
    if (event.type === "pointercancel") {
      goTo(index);
      return;
    }
    if (lifted) {
      drop();
      return;
    }
    // A tap: the middle card opens, one beside it comes to the middle.
    const box = root.current!.getBoundingClientRect();
    const x = (state.x - box.left) * state.k - size.width / 2;
    const side = Math.round(x / step());
    if (side) goTo(index + side);
    else {
      goTo(index);
      show("lock");
    }
  };

  const gallery = mode === "gallery";
  const trashLayer = usePresence(lifted, 500);
  const cornersLayer = usePresence(mode === "lock", 260);
  const editorLayer = usePresence(mode === "edit", 500);
  const clock = useMemo(
    () =>
      editorLayer.mounted
        ? clockFace(time, size.width / 2, CLOCK_TOP, card.height, card.weight, size.width - 62)
        : null,
    [editorLayer.mounted, time, size.width, card.height, card.weight],
  );
  const stretch = useRef<{
    id: number;
    y: number;
    from: number;
    k: number;
    pending: number | null;
    raf: number;
  } | null>(null);
  useEffect(
    () => () => {
      if (stretch.current?.raf) cancelAnimationFrame(stretch.current.raf);
    },
    [],
  );

  return (
    <GlassScene ref={root} className="lk" appearance="dark" data-mode={mode} style={STYLE}>
      <div
        className="lk-stage"
        role="group"
        aria-roledescription="carousel"
        aria-label="Wallpapers"
        tabIndex={mode === "edit" ? -1 : 0}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === "ArrowRight" && gallery) goTo(index + 1);
          else if (event.key === "ArrowLeft" && gallery) goTo(index - 1);
          else if (event.key === "Enter" && gallery) show("lock");
          else if (event.key === "Escape" && mode === "lock") show("gallery");
          else return;
          event.preventDefault();
        }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
      >
        <div ref={track} className="lk-track">
          {cards.map((one, i) => (
            <div
              key={one.key}
              className="lk-card"
              aria-label={one.wallpaper.name}
              aria-hidden={i !== index}
              style={{ width: size.width, height: size.height }}
            >
              <Face
                card={one}
                time={time}
                date={date}
                width={size.width}
                height={size.height}
                live={Math.abs(i - index) <= 1}
              />
            </div>
          ))}
        </div>
      </div>

      <div className="lk-gallery" inert={!gallery}>
        <p className="lk-name" key={card.key} data-covered={lifted || raised ? "" : undefined}>
          {card.wallpaper.name}
        </p>
        {trashLayer.mounted && (
          <GlassButton
            className="lk-trash"
            radius="capsule"
            tint="#ff453a"
            aria-label={`Delete ${card.wallpaper.name}`}
            data-shown={trashLayer.shown ? "" : undefined}
            inert={!lifted}
            onClick={remove}
          >
            <TrashGlyph size={24} />
          </GlassButton>
        )}
        <div className="lk-dots">
          {cards.map((one, i) => (
            <button
              key={one.key}
              type="button"
              aria-label={one.wallpaper.name}
              aria-current={i === index ? "true" : undefined}
              // Past eleven dots, the ones at the ends shrink as they leave the row.
              data-far={Math.min(3, Math.max(0, Math.abs(i - index) - 4)) || undefined}
              onClick={() => goTo(i)}
            />
          ))}
        </div>
        <div className="lk-actions">
          <GlassButton className="lk-customize" radius="capsule" onClick={edit}>
            Customize
          </GlassButton>
          <GlassMenu>
            <GlassMenuTrigger className="lk-add" radius="capsule" aria-label="Add a wallpaper">
              <PlusGlyph size={27} />
            </GlassMenuTrigger>
            <GlassMenuPopup
              aria-label="Add a wallpaper"
              align="end"
              side="top"
              width={216}
              maxHeight={420}
            >
              <GlassMenuHeading>Add New Wallpaper</GlassMenuHeading>
              {WALLPAPERS.map((wallpaper) => (
                <GlassMenuItem
                  key={wallpaper.id}
                  icon={<img className="lk-swatch" src={wallpaperOf(wallpaper.id, "lit")} alt="" />}
                  onSelect={() => add(wallpaper.id)}
                >
                  {wallpaper.name}
                </GlassMenuItem>
              ))}
            </GlassMenuPopup>
          </GlassMenu>
        </div>
      </div>

      {cornersLayer.mounted && (
        <div
          className="lk-corners"
          data-shown={cornersLayer.shown ? "" : undefined}
          inert={mode !== "lock"}
        >
          <GlassButton
            radius="capsule"
            aria-label="Flashlight"
            aria-pressed={torch}
            tint={torch ? "rgb(255 255 255 / .92)" : undefined}
            onClick={() => setTorch(!torch)}
          >
            <span style={{ display: "flex", color: torch ? "#0a6cff" : undefined }}>
              <TorchGlyph size={25} />
            </span>
          </GlassButton>
          <GlassButton radius="capsule" aria-label="Camera">
            <CameraFillGlyph size={27} />
          </GlassButton>
        </div>
      )}

      {editorLayer.mounted && clock && (
        <div
          className="lk-editor"
          data-shown={editorLayer.shown ? "" : undefined}
          inert={mode !== "edit"}
        >
          <span
            className="lk-frame"
            style={{ top: 78, left: size.width / 2 - 82, width: 164, height: 32 }}
          />
          <span
            className="lk-frame lk-frame-clock"
            style={{
              top: CLOCK_TOP - 1,
              left: clock.left - 14,
              width: clock.width + 28,
              height: card.height + 13,
            }}
          >
            <span
              className="lk-grip"
              role="slider"
              tabIndex={0}
              aria-label="Clock height"
              aria-orientation="vertical"
              aria-valuemin={CLOCK.min}
              aria-valuemax={CLOCK.max}
              aria-valuenow={Math.round(card.height)}
              onKeyDown={(event) => {
                const by = event.key === "ArrowDown" ? 12 : event.key === "ArrowUp" ? -12 : 0;
                if (!by) return;
                event.preventDefault();
                change({ height: Math.max(CLOCK.min, Math.min(CLOCK.max, card.height + by)) });
              }}
              onPointerDown={(event) => {
                const el = root.current!;
                event.currentTarget.setPointerCapture(event.pointerId);
                stretch.current = {
                  id: event.pointerId,
                  y: event.clientY,
                  from: card.height,
                  k: el.offsetWidth / el.getBoundingClientRect().width,
                  pending: null,
                  raf: 0,
                };
              }}
              onPointerMove={(event) => {
                const state = stretch.current;
                if (!state || event.pointerId !== state.id) return;
                const to = state.from + (event.clientY - state.y) * state.k;
                state.pending = Math.max(CLOCK.min, Math.min(CLOCK.max, to));
                if (!state.raf) {
                  state.raf = requestAnimationFrame(() => {
                    const current = stretch.current;
                    if (!current || current.pending === null) return;
                    const height = current.pending;
                    current.pending = null;
                    current.raf = 0;
                    change({ height });
                  });
                }
              }}
              onPointerUp={() => {
                const state = stretch.current;
                if (state) {
                  if (state.raf) cancelAnimationFrame(state.raf);
                  if (state.pending !== null) change({ height: state.pending });
                }
                stretch.current = null;
              }}
              onPointerCancel={() => {
                if (stretch.current?.raf) cancelAnimationFrame(stretch.current.raf);
                stretch.current = null;
              }}
            />
          </span>
          <div className="lk-editor-top">
            <GlassButton radius="capsule" aria-label="Cancel" onClick={cancel}>
              <CloseGlyph size={23} />
            </GlassButton>
            <GlassButton
              radius="capsule"
              tint="#0a84ff"
              aria-label="Done"
              onClick={() => show("lock")}
            >
              <CheckGlyph size={24} />
            </GlassButton>
          </div>
          <GlassSurface className="lk-panel" radius={44} floating>
            <GlassSegmented
              kind="radio"
              aria-label="Clock style"
              value={card.style}
              onValueChange={(style) => change({ style: style === "solid" ? "solid" : "glass" })}
            >
              <GlassSegmentedItem value="glass">Glass</GlassSegmentedItem>
              <GlassSegmentedItem value="solid">Solid</GlassSegmentedItem>
            </GlassSegmented>
            <label className="lk-weight">
              <span>Weight</span>
              <GlassSlider
                aria-label="Clock weight"
                min={12}
                max={28}
                step={0}
                value={card.weight}
                onValueChange={(weight) => change({ weight })}
                tint="#fff"
              />
            </label>
            <div
              className="lk-colors"
              role="group"
              aria-label="Clock color"
              data-off={card.style === "glass" ? "" : undefined}
            >
              {COLORS.map((color) => (
                <button
                  key={color}
                  type="button"
                  aria-label={color}
                  aria-pressed={card.style === "solid" && card.color === color}
                  style={{ backgroundColor: color }}
                  onClick={() => change({ color, style: "solid" })}
                />
              ))}
            </div>
          </GlassSurface>
        </div>
      )}

      <div className="lk-status" data-shown={mode === "lock" ? "" : undefined}>
        <span className="lk-lock">
          <LockGlyph size={21} />
        </span>
      </div>
    </GlassScene>
  );
}
