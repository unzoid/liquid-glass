import { memo, useEffect, useRef, useState } from "react";
import type { PointerEvent, ReactNode } from "react";
import {
  DeleteGlyph,
  DictateGlyph,
  GlobeGlyph,
  LockedShiftGlyph,
  SearchGlyph,
  ShiftGlyph,
  ShiftOffGlyph,
  SmileGlyph,
} from "./symbols";

const LAYERS = {
  letters: ["qwertyuiop", "asdfghjkl", "zxcvbnm"],
  numbers: ["1234567890", '-/:;()$&@"', ".,?!'"],
  symbols: ["[]{}#%^*+=", "_\\|~<>€£¥•", ".,?!'"],
} as const;
type Layer = keyof typeof LAYERS;

/** Two taps on shift this close together lock it, ms. */
const DOUBLE_TAP = 300;
/** A held delete key repeats, ms. */
const REPEAT = { after: 420, every: 85 };
/** The letter over a key stays at least this long, so a quick tap shows it, ms. */
const LINGER = 70;
/** The balloon over a pressed key, pt. */
const BALLOON = { width: 58, rise: 57, side: 5 };

interface KeyboardProps {
  /** Nothing is typed yet: the first letter is a capital. */
  readonly empty: boolean;
  /** One character, or "back". */
  readonly onKey: (key: string) => void;
  readonly onSearch: () => void;
}

/**
 * The iPhone's keyboard, measured from a real one. The page's own input keeps the focus and the
 * caret. A key counts when the finger lifts, and it can slide to another one first.
 */
export const Keyboard = memo(function Keyboard({ empty, onKey, onSearch }: KeyboardProps) {
  const board = useRef<HTMLDivElement>(null);
  const [layer, setLayer] = useState<Layer>("letters");
  const [shift, setShift] = useState<"auto" | "on" | "off" | "lock">("auto");
  const [down, setDown] = useState<string | null>(null);
  const [balloon, setBalloon] = useState<{ text: string; x: number; y: number; w: number } | null>(
    null,
  );
  const held = useRef<string | null>(null);
  const timers = useRef({ shiftAt: 0, repeat: 0, linger: 0 });
  const keyRects = useRef<
    { key: HTMLElement; left: number; right: number; top: number; bottom: number; height: number }[] | null
  >(null);
  const upper = shift === "lock" || shift === "on" || (shift === "auto" && empty);

  useEffect(() => {
    const running = timers.current;
    return () => {
      window.clearTimeout(running.repeat);
      window.clearTimeout(running.linger);
    };
  }, []);

  const readKeyRects = () => {
    const list: {
      key: HTMLElement;
      left: number;
      right: number;
      top: number;
      bottom: number;
      height: number;
    }[] = [];
    for (const key of board.current?.querySelectorAll<HTMLElement>("[data-key]") ?? []) {
      const { left, right, top, bottom, height } = key.getBoundingClientRect();
      list.push({ key, left, right, top, bottom, height });
    }
    return list;
  };

  const keyAt = (event: PointerEvent, rects?: ReturnType<typeof readKeyRects>) => {
    // The nearest one: a finger lands between two keys as often as on one.
    let near: { key: HTMLElement; off: number } | null = null;
    for (const { key, left, right, top, bottom, height } of rects ?? readKeyRects()) {
      const x = Math.max(left - event.clientX, 0, event.clientX - right);
      const y = Math.max(top - event.clientY, 0, event.clientY - bottom);
      const off = Math.hypot(x, y);
      if (off < height * 0.35 && (!near || off < near.off)) near = { key, off };
    }
    return near?.key ?? null;
  };

  const hold = (key: HTMLElement | null) => {
    const name = key?.dataset.key ?? null;
    if (name === held.current) return;
    held.current = name;
    window.clearTimeout(timers.current.linger);
    setDown(name);
    setBalloon(
      key?.hasAttribute("data-letter")
        ? {
            text: key.textContent ?? "",
            x: key.offsetLeft,
            y: key.offsetTop,
            w: key.offsetWidth,
          }
        : null,
    );
  };

  const press = (event: PointerEvent<HTMLDivElement>) => {
    // The field above keeps the focus.
    event.preventDefault();
    if (event.button) return;
    const rects = readKeyRects();
    keyRects.current = rects;
    const key = keyAt(event, rects);
    if (!key) {
      keyRects.current = null;
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    hold(key);
    if (key.dataset.key === "back") {
      onKey("back");
      const again = () => {
        onKey("back");
        timers.current.repeat = window.setTimeout(again, REPEAT.every);
      };
      timers.current.repeat = window.setTimeout(again, REPEAT.after);
    }
  };

  const slide = (event: PointerEvent<HTMLDivElement>) => {
    if (held.current === null || held.current === "back") return;
    const key = keyAt(event, keyRects.current ?? undefined);
    // Only between characters: a slide never ends on a key that does something else.
    if (key?.hasAttribute("data-letter")) hold(key);
  };

  const lift = (event: PointerEvent<HTMLDivElement>) => {
    const name = held.current;
    held.current = null;
    keyRects.current = null;
    window.clearTimeout(timers.current.repeat);
    timers.current.linger = window.setTimeout(() => {
      setDown(null);
      setBalloon(null);
    }, LINGER);
    if (name === null || name === "back" || event.type === "pointercancel") return;
    if (name === "shift") {
      const quick = event.timeStamp - timers.current.shiftAt < DOUBLE_TAP;
      timers.current.shiftAt = event.timeStamp;
      setShift(quick ? "lock" : upper ? "off" : "on");
    } else if (name === "go") onSearch();
    else if (name in LAYERS) setLayer(name as Layer);
    else {
      onKey(layer === "letters" && upper ? name.toUpperCase() : name);
      if (shift !== "lock") setShift("auto");
      // A space after a number goes back to the letters.
      if (name === " " && layer !== "letters") setLayer("letters");
    }
  };

  const key = (name: string, label: ReactNode, kind?: string) => (
    <span
      key={name}
      className="ph-key"
      data-key={name}
      data-kind={kind}
      data-letter={kind ? undefined : ""}
      data-down={down === name ? "" : undefined}
    >
      {label}
    </span>
  );
  const letters = (row: string) =>
    [...row].map((name) => key(name, <b>{upper ? name.toUpperCase() : name}</b>));
  const rows = LAYERS[layer];
  const other = layer === "numbers" ? "symbols" : "numbers";

  return (
    <div
      ref={board}
      className="ph-kb"
      data-case={layer === "letters" && !upper ? "lower" : undefined}
      aria-hidden="true"
      onPointerDown={press}
      onPointerMove={slide}
      onPointerUp={lift}
      onPointerCancel={lift}
      onMouseDown={(event) => event.preventDefault()}
    >
      <div className="ph-keys">
        <div>{letters(rows[0])}</div>
        <div>{letters(rows[1])}</div>
        <div data-row="third">
          {layer === "letters"
            ? key(
                "shift",
                shift === "lock" ? (
                  <LockedShiftGlyph size={27} />
                ) : upper ? (
                  <ShiftGlyph size={27} />
                ) : (
                  <ShiftOffGlyph size={27} />
                ),
                "wide",
              )
            : key(other, other === "symbols" ? "#+=" : "123", "wide")}
          <div>{letters(rows[2])}</div>
          {key("back", <DeleteGlyph size={25} />, "wide")}
        </div>
        <div>
          {layer === "letters" ? key("numbers", "123", "side") : key("letters", "ABC", "side")}
          <span className="ph-key" data-kind="side">
            <SmileGlyph size={24} />
          </span>
          {key(" ", <small>EN</small>, "space")}
          {key("go", <SearchGlyph size={23} />, "go")}
        </div>
        <div className="ph-keys-foot">
          <GlobeGlyph size={32.5} />
          <DictateGlyph size={33} />
        </div>
      </div>
      {balloon && <Balloon {...balloon} />}
    </div>
  );
});

/** The letter in large over the pressed key, grown out of it in one outline. */
function Balloon({ text, x, y, w }: { text: string; x: number; y: number; w: number }) {
  const { width, rise, side } = BALLOON;
  // It leans inward over the keys at the sides.
  const left = Math.max(side - x, Math.min(393 - side - width - x, (w - width) / 2));
  const right = left + width;
  const foot = 43;
  const outline = [
    `M${left + 17} ${-rise}H${right - 17}`,
    `C${right - 6} ${-rise} ${right} ${-rise + 6} ${right} ${-rise + 17}V-19`,
    `C${right} -4 ${w} -3 ${w} 12V${foot - 9}C${w} ${foot - 3} ${w - 3} ${foot} ${w - 9} ${foot}`,
    `H9C3 ${foot} 0 ${foot - 3} 0 ${foot - 9}V12`,
    `C0 -3 ${left} -4 ${left} -19V${-rise + 17}C${left} ${-rise + 6} ${left + 6} ${-rise} ${left + 17} ${-rise}Z`,
  ].join("");
  return (
    <div className="ph-balloon" style={{ left: x, top: y }}>
      <svg width="1" height="1" overflow="visible">
        <path d={outline} />
      </svg>
      <b style={{ left, width, top: -rise }}>{text}</b>
    </div>
  );
}
