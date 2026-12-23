// @vitest-environment jsdom
import { act } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, test } from "vite-plus/test";
import { Face, CLOCK_TOP } from "../src/examples/lock/Face";
import { FIRST_CARDS } from "../src/examples/lock/wallpapers";
import {
  artistOf,
  ARTISTS,
  RELEASES,
  releasesBy,
  topSongsOf,
  tunesOf,
} from "../src/examples/music/charts";
import { rangeOf } from "../src/examples/photos/library";
import { ProgressiveBlur } from "../src/examples/ProgressiveBlur";
import { createStage } from "../src/examples/spring";

let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLDivElement | null = null;

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

afterEach(() => {
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  host?.remove();
  host = null;
});

function mount(element: ReactNode): HTMLDivElement {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() => root!.render(element));
  return host;
}

describe("examples mobile optimizations", () => {
  test("rangeOf fast path formats all date range cases identically", () => {
    expect(rangeOf(new Date(2026, 11, 21), new Date(2026, 11, 21))).toBe("Dec 21, 2026");
    expect(rangeOf(new Date(2026, 4, 11), new Date(2026, 4, 17))).toBe("May 11 – 17, 2026");
    expect(rangeOf(new Date(2026, 4, 11), new Date(2026, 9, 17))).toBe("May 11 – Oct 17, 2026");
    expect(rangeOf(new Date(2025, 11, 28), new Date(2026, 0, 4))).toBe(
      "Dec 28, 2025 – Jan 4, 2026",
    );
  });

  test("music charts lookups are O(1) and return stable cached arrays", () => {
    const firstRelease = RELEASES[0];
    const firstArtist = ARTISTS[0];
    if (!firstRelease || !firstArtist) throw new Error("Missing chart fixtures");
    expect(artistOf(firstArtist.id)).toBe(firstArtist);
    expect(artistOf("missing-artist")).toBeUndefined();
    expect(releasesBy(firstArtist.id)).toBe(releasesBy(firstArtist.id));
    expect(releasesBy("missing-artist")).toEqual([]);
    expect(tunesOf(firstRelease)).toBe(tunesOf(firstRelease));
    expect(topSongsOf(firstArtist)).toBe(topSongsOf(firstArtist));
  });

  test("Face crops lock-screen clock SVG tightly around clock bounds while preserving viewBox coordinates", () => {
    const card = FIRST_CARDS[0];
    if (!card) throw new Error("Missing card fixture");
    const container = mount(
      <Face card={card} time="9:41" date="Tue Dec 23" width={393} height={852} live={false} />,
    );
    const svg = container.querySelector("svg.lk-clock");
    expect(svg).not.toBeNull();
    const w = Number(svg?.getAttribute("width"));
    const h = Number(svg?.getAttribute("height"));
    // Significantly smaller than full-screen 393x852 SVG while covering clock + shadow pad.
    expect(w).toBeLessThanOrEqual(393);
    expect(h).toBeGreaterThanOrEqual(card.height + 32);
    expect(h).toBeLessThan(320);
    const [vx, vy, vw, vh] = (svg?.getAttribute("viewBox") ?? "").split(" ").map(Number);
    expect(vw).toBe(w);
    expect(vh).toBe(h);
    expect(vy).toBe(CLOCK_TOP - 16);
    expect(svg?.getAttribute("style")).toContain(`top: ${vy}px`);
    expect(svg?.getAttribute("style")).toContain(`left: ${vx}px`);
    // Wallpaper images for non-live offscreen cards defer decoding lazily.
    const imgs = container.querySelectorAll("img.lk-paper");
    for (const img of imgs) {
      expect(img.getAttribute("loading")).toBe("lazy");
      expect(img.getAttribute("decoding")).toBe("async");
    }
  });

  test("ProgressiveBlur preserves layer count and masks across re-renders", () => {
    const container = mount(
      <ProgressiveBlur side="top" blur={14} hold={45} tint="rgb(0 0 0 / 0.7)" shown />,
    );
    const firstLayers = [...container.querySelectorAll(".pb > i")];
    expect(firstLayers.length).toBe(4);
    const firstStyle = firstLayers[0]?.getAttribute("style");
    act(() =>
      root?.render(
        <ProgressiveBlur side="top" blur={14} hold={45} tint="rgb(0 0 0 / 0.7)" shown />,
      ),
    );
    const secondLayers = [...container.querySelectorAll(".pb > i")];
    expect(secondLayers.length).toBe(4);
    expect(secondLayers[0]?.getAttribute("style")).toBe(firstStyle);
  });

  test("createStage avoids redundant style writes when set() values do not change", () => {
    const el = document.createElement("div");
    let current = "";
    let writes = 0;
    const stage = createStage({ x: 0 }, ({ x }) => [
      [el, { transform: `translateX(${x}px)`, visibility: "visible" }],
    ]);
    stage.set({ x: 10 });
    expect(el.style.transform).toBe("translateX(10px)");
    expect(el.style.visibility).toBe("visible");
    current = el.style.transform;
    Object.defineProperty(el.style, "transform", {
      configurable: true,
      get: () => current,
      set: (v: string) => {
        writes++;
        current = v;
      },
    });
    stage.set({ x: 10 });
    expect(writes).toBe(0);
    stage.set({ x: 20 });
    expect(writes).toBe(1);
    expect(current).toBe("translateX(20px)");
  });
});
