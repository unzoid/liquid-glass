// @vitest-environment jsdom
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";
import {
  GlassButton,
  GlassColorPicker,
  GlassDialog,
  GlassDialogPopup,
  GlassDialogTrigger,
  GlassGroup,
  GlassHighlight,
  GlassMenu,
  GlassMenuItem,
  GlassMenuPopup,
  GlassMenuTrigger,
  GlassMorph,
  GlassPopover,
  GlassPopoverPopup,
  GlassPopoverTrigger,
  GlassSearchField,
  GlassSegmented,
  GlassSegmentedItem,
  GlassSelect,
  GlassSelectOption,
  GlassSelectPopup,
  GlassSelectTrigger,
  GlassSlider,
  GlassSwitch,
  GlassToolbar,
  GlassToolbarButton,
  GlassToolbarSpacer,
} from "../src/react";
import * as engine from "../src/react/engine";
import { tipRect } from "../src/react/callout";
import { growingCallout } from "../src/react/panel-transition";
import { SceneContext, chain, runMotion, useMergedRef } from "../src/react/hooks";
import { fitSearchRing } from "../src/react/search-ring";
import { snapValue } from "../src/motion/range";
import { tabAt } from "../src/motion/selection";
import { createDeform } from "../src/motion/deform";
import { createPressMachine } from "../src/motion/press";
import { createLensMachine } from "../src/motion/lens";
import { createHighlightMachine } from "../src/motion/highlight";
import { createMorph, retarget, stepMorph } from "../src/motion/menu";
import type { Shape } from "../src/protocol";
import type { GlassScene } from "../src/scene/scene";
import { createTelemetry } from "../src/scene/telemetry";
import { writeInline } from "../src/scene/ios/glide";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function createMockScene(controllers = false) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const motionQuery = { matches: false };
  vi.stubGlobal("matchMedia", () => motionQuery);
  const steps = new Set<Parameters<GlassScene["animate"]>[0]>();
  const shapes = new Map<HTMLElement, readonly Shape[]>();
  let layoutChanged = false;
  const addSurface = vi.fn((element: HTMLElement) => {
    const handle = {
      id: addSurface.mock.calls.length,
      element,
      size: { width: 120, height: 40 },
      radii: [20, 20, 20, 20] as const,
      smoothing: 1,
      tone: "light" as const,
      onTone: () => () => {},
      setShapes(next: readonly Shape[]) {
        shapes.set(element, next);
      },
      update: vi.fn(),
      remove: vi.fn(() => {
        shapes.delete(element);
      }),
    };
    return handle;
  });
  const glide = vi.fn((el: HTMLElement, style: Parameters<GlassScene["glide"]>[1]) => {
    if (style) writeInline(el, style);
  });
  const animate = vi.fn((step: Parameters<GlassScene["animate"]>[0]) => {
    steps.add(step);
    return () => {
      steps.delete(step);
    };
  });
  const scene: GlassScene = {
    root: document.body,
    material: "regular",
    appearance: "light",
    controllers,
    error: null,
    reducedMotion: false,
    get layoutChanged() {
      return layoutChanged;
    },
    telemetry: createTelemetry({ enabled: false }),
    glide,
    frameOf: () => ({ next: 1, shown: 1 }),
    addSurface,
    animate,
    createDragPad: () => null,
    surfaceOf: () => null,
    configure() {},
    requestFrame() {},
    invalidate() {},
    destroy() {},
    drawn: () => Promise.resolve(),
    addSource: () => () => {},
  };
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const render = (node: ReactNode) =>
    act(() => {
      root.render(
        createElement(
          SceneContext,
          { value: { scene, engine, root: document.body, fallback: null } },
          node,
        ),
      );
    });
  let now = 1000;
  const tick = (count = 1) =>
    act(() => {
      for (let i = 0; i < count; i += 1) {
        now += 16;
        for (const step of Array.from(steps)) step(now, 1 / 60);
      }
    });
  return {
    scene,
    setLayoutChanged(value: boolean) {
      layoutChanged = value;
    },
    addSurface,
    glide,
    animate,
    steps,
    shapes,
    render,
    tick,
    unmount: () => act(() => root.unmount()),
  };
}

test("changing an inline ref on a GlassButton never destroys or recreates its glass surface", () => {
  const ctx = createMockScene();
  const seenA: (HTMLButtonElement | null)[] = [];
  const seenB: (HTMLButtonElement | null)[] = [];
  const cleanupA = vi.fn();

  ctx.render(
    createElement(
      GlassButton,
      {
        ref: (el: HTMLButtonElement | null) => {
          seenA.push(el);
          return cleanupA;
        },
      },
      "Tap",
    ),
  );
  expect(ctx.addSurface).toHaveBeenCalledTimes(1);
  const firstHandle = ctx.addSurface.mock.results[0].value;
  expect(seenA.length).toBe(1);
  expect(seenA[0]).toBeInstanceOf(HTMLButtonElement);

  ctx.render(
    createElement(
      GlassButton,
      {
        ref: (el: HTMLButtonElement | null) => {
          seenB.push(el);
        },
      },
      "Tap",
    ),
  );
  expect(ctx.addSurface).toHaveBeenCalledTimes(1);
  expect(firstHandle.remove).not.toHaveBeenCalled();
  expect(cleanupA).toHaveBeenCalledTimes(1);
  expect(seenB).toEqual([seenA[0]]);

  ctx.unmount();
  expect(firstHandle.remove).toHaveBeenCalledTimes(1);
  expect(seenB).toEqual([seenA[0], null]);
});

test("useMergedRef cleans up on manual null invocation and preserves unchanged refs", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const aCalls: (HTMLElement | null)[] = [];
  const bCalls: (HTMLElement | null)[] = [];
  const refA = (n: HTMLElement | null) => {
    aCalls.push(n);
  };
  let merged!: (n: HTMLElement | null) => void;
  function Probe({ extra }: { extra: (n: HTMLElement | null) => void }) {
    merged = useMergedRef(refA, extra);
    return null;
  }
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const node = document.createElement("div");
  act(() => root.render(createElement(Probe, { extra: (n) => bCalls.push(n) })));
  merged(node);
  expect(aCalls).toEqual([node]);
  expect(bCalls).toEqual([node]);
  merged(null);
  expect(aCalls).toEqual([node, null]);
  expect(bCalls).toEqual([node, null]);
  act(() => root.unmount());
});

test("closed menu, popover, and dialog popups do not mount portals or glass surfaces until opened", () => {
  const ctx = createMockScene();
  ctx.render(
    createElement(
      "div",
      null,
      createElement(
        GlassMenu,
        null,
        createElement(GlassMenuTrigger, null, "Menu"),
        createElement(
          GlassMenuPopup,
          null,
          createElement(GlassMenuItem, null, "Item 1"),
        ),
      ),
      createElement(
        GlassPopover,
        null,
        createElement(GlassPopoverTrigger, null, "Popover"),
        createElement(GlassPopoverPopup, null, "Body"),
      ),
      createElement(
        GlassDialog,
        null,
        createElement(GlassDialogTrigger, null, "Dialog"),
        createElement(GlassDialogPopup, null, "Alert"),
      ),
    ),
  );
  // Only the 3 triggers create surfaces while all 3 popups are closed.
  expect(ctx.addSurface).toHaveBeenCalledTimes(3);
  expect(document.querySelector("[data-lg-menu-popup]")).toBeNull();
  expect(document.querySelector("[data-lg-popover]")).toBeNull();
  expect(document.querySelector("[data-lg-dialog-popup]")).toBeNull();
  ctx.unmount();
});

test("idle spacer-free GlassToolbar never polls document.getAnimations during ticks", () => {
  const getAnimations = vi.fn(() => []);
  Object.defineProperty(document, "getAnimations", { configurable: true, value: getAnimations });
  const ctx = createMockScene();

  ctx.render(
    createElement(
      GlassToolbar,
      null,
      createElement(GlassToolbarButton, { "aria-label": "Bold" }, "B"),
      createElement(GlassToolbarButton, { "aria-label": "Italic" }, "I"),
    ),
  );
  ctx.tick(10);
  expect(getAnimations).not.toHaveBeenCalled();

  // Adding a spacer enables layout tracking for clusters.
  ctx.render(
    createElement(
      GlassToolbar,
      null,
      createElement(GlassToolbarButton, { "aria-label": "Bold" }, "B"),
      createElement(GlassToolbarSpacer),
      createElement(GlassToolbarButton, { "aria-label": "Italic" }, "I"),
    ),
  );
  ctx.tick(2);
  expect(getAnimations).toHaveBeenCalled();
  ctx.unmount();
});

test("GlassHighlight stays dormant until a target is passed and stops polling getAnimations after fading out", () => {
  const getAnimations = vi.fn(() => []);
  Object.defineProperty(document, "getAnimations", { configurable: true, value: getAnimations });
  const ctx = createMockScene();
  const target = document.body.appendChild(document.createElement("button"));
  target.getBoundingClientRect = () => new DOMRect(10, 4, 40, 32);

  ctx.render(
    createElement(
      GlassToolbar,
      null,
      createElement(GlassHighlight, { target: null }),
    ),
  );
  const initialAnimates = ctx.animate.mock.calls.length;
  ctx.tick(5);
  expect(getAnimations).not.toHaveBeenCalled();

  ctx.render(
    createElement(
      GlassToolbar,
      null,
      createElement(GlassHighlight, { target }),
    ),
  );
  expect(ctx.animate.mock.calls.length).toBe(initialAnimates + 1);
  ctx.tick(3);

  ctx.render(
    createElement(
      GlassToolbar,
      null,
      createElement(GlassHighlight, { target: null }),
    ),
  );
  ctx.tick(120);
  getAnimations.mockClear();
  ctx.tick(10);
  expect(getAnimations).not.toHaveBeenCalled();
  ctx.unmount();
});

test("GlassGroup batches host getBoundingClientRect once per compose and stays asleep across unrelated parent re-renders", () => {
  const ctx = createMockScene();
  const tree = (label: string) =>
    createElement(
      GlassGroup,
      { "aria-label": label },
      createElement(GlassButton, null, "One"),
      createElement(GlassButton, null, "Two"),
      createElement(GlassButton, null, "Three"),
      createElement(GlassButton, null, "Four"),
      createElement(GlassButton, null, "Five"),
    );
  ctx.render(tree("first"));
  const groupEl = document.querySelector<HTMLElement>("[data-lg-group]")!;
  Object.defineProperties(groupEl, { offsetWidth: { value: 300 }, offsetHeight: { value: 44 } });
  const hostRect = vi.fn(() => new DOMRect(0, 0, 300, 44));
  groupEl.getBoundingClientRect = hostRect;
  ctx.setLayoutChanged(true);
  ctx.tick(1);
  expect(hostRect).toHaveBeenCalledTimes(1);

  // Unrelated parent re-render keeps GlassGroup asleep (memoized step).
  ctx.setLayoutChanged(false);
  hostRect.mockClear();
  ctx.render(tree("second"));
  ctx.tick(3);
  expect(hostRect).not.toHaveBeenCalled();
  ctx.unmount();
});

test("pointer drag on slider, switch, button, segmented, and color picker avoids per-move getBoundingClientRect", () => {
  const ctx = createMockScene();
  ctx.render(
    createElement(
      "div",
      null,
      createElement(GlassButton, null, "Btn"),
      createElement(GlassSlider, { defaultValue: 20 }),
      createElement(GlassSwitch),
      createElement(
        GlassSegmented,
        { defaultValue: "a" },
        createElement(GlassSegmentedItem, { value: "a" }, "A"),
        createElement(GlassSegmentedItem, { value: "b" }, "B"),
      ),
      createElement(GlassColorPicker, { size: 200 }),
    ),
  );

  const dragElement = (el: HTMLElement, spyTarget: HTMLElement = el) => {
    Object.defineProperties(spyTarget, {
      offsetWidth: { configurable: true, value: 200 },
      offsetHeight: { configurable: true, value: 40 },
    });
    const rectSpy = vi.fn(() => new DOMRect(0, 0, 200, 40));
    spyTarget.getBoundingClientRect = rectSpy;
    const down = new MouseEvent("pointerdown", {
      bubbles: true,
      button: 0,
      clientX: 50,
      clientY: 20,
    });
    Object.defineProperty(down, "pointerId", { value: 7 });
    act(() => {
      el.dispatchEvent(down);
    });
    const readsAfterDown = rectSpy.mock.calls.length;
    for (let i = 1; i <= 10; i += 1) {
      const move = new MouseEvent("pointermove", {
        bubbles: true,
        button: 0,
        clientX: 50 + i * 10,
        clientY: 20,
      });
      Object.defineProperty(move, "pointerId", { value: 7 });
      act(() => {
        el.dispatchEvent(move);
      });
    }
    const up = new MouseEvent("pointerup", { bubbles: true, button: 0, clientX: 150, clientY: 20 });
    Object.defineProperty(up, "pointerId", { value: 7 });
    act(() => {
      el.dispatchEvent(up);
    });
    expect(rectSpy.mock.calls.length).toBe(readsAfterDown);
  };

  dragElement(document.querySelector<HTMLElement>("[data-lg-button]")!);
  const rail = document.querySelector<HTMLElement>("[data-lg-slider-rail]")!;
  rail.getBoundingClientRect = () => new DOMRect(0, 0, 200, 40);
  dragElement(document.querySelector<HTMLElement>("[data-lg-slider]")!);
  dragElement(document.querySelector<HTMLElement>("[data-lg-switch]")!);
  dragElement(document.querySelector<HTMLElement>("[data-lg-segmented]")!);
  dragElement(document.querySelector<HTMLElement>("[data-lg-color-wheel]")!);
  ctx.unmount();
});

test("GlassMorph preserves ResizeObserver across expanded toggles when pieces do not change", () => {
  const disconnects = vi.fn();
  const observes = vi.fn();
  let instances = 0;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor() {
        instances += 1;
      }
      observe() {
        observes();
      }
      unobserve() {}
      disconnect() {
        disconnects();
      }
    },
  );
  const ctx = createMockScene();
  const view = (expanded: boolean) =>
    createElement(
      GlassMorph,
      { expanded },
      createElement(GlassButton, { key: "a" }, "A"),
      createElement(GlassButton, { key: "b" }, "B"),
    );
  ctx.render(view(false));
  const initialInstances = instances;
  const initialDisconnects = disconnects.mock.calls.length;
  ctx.render(view(true));
  ctx.render(view(false));
  ctx.render(view(true));
  expect(instances).toBe(initialInstances);
  expect(disconnects.mock.calls.length).toBe(initialDisconnects);
  ctx.unmount();
});

test("the button ring follows press, drag and release without focus", () => {
  const ctx = createMockScene();
  ctx.render(createElement(GlassButton, null, "Press"));
  const button = document.querySelector<HTMLButtonElement>("[data-lg-button]")!;
  const face = button.querySelector<HTMLElement>("[data-lg-button-face]")!;
  const ring = button.querySelector<HTMLElement>("[data-lg-button-ring]")!;
  button.getBoundingClientRect = () => new DOMRect(0, 0, 120, 40);
  const pointer = (type: string, clientX: number) => {
    const event = new MouseEvent(type, { bubbles: true, button: 0, clientX, clientY: 20 });
    Object.defineProperty(event, "pointerId", { value: 7 });
    act(() => {
      button.dispatchEvent(event);
    });
  };

  pointer("pointerdown", 60);
  ctx.tick(30);
  expect(document.activeElement).not.toBe(button);
  const held = face.style.transform;
  expect(held).not.toBe("");
  expect(ring.style.transform).toBe(held);
  expect(ring.style.borderRadius).not.toBe("");
  pointer("pointermove", 95);
  ctx.tick(10);
  expect(face.style.transform).not.toBe(held);
  expect(ring.style.transform).toBe(face.style.transform);
  pointer("pointerup", 95);
  ctx.tick(2);
  expect(ring.style.transform).toBe(face.style.transform);
  ctx.tick(150);
  expect(ring.style.transform).toBe("");
  expect(ring.style.borderRadius).toBe("");
  ctx.unmount();
});

test("resting GlassButton does zero redundant glide writes on idle re-render wakes", () => {
  const ctx = createMockScene(true);
  ctx.render(createElement(GlassButton, null, "Rest"));
  ctx.tick(5);
  ctx.glide.mockClear();
  ctx.render(createElement(GlassButton, { title: "updated" }, "Rest"));
  ctx.tick(5);
  expect(ctx.glide).not.toHaveBeenCalled();
  ctx.unmount();
});

test("chain avoids wrapper when theirs is undefined, runMotion ignores ticks after stop, fitSearchRing caches size", () => {
  const own = vi.fn();
  expect(chain(own, undefined)).toBe(own);

  const callbacks: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => callbacks.push(cb));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  const tick = vi.fn(() => true);
  const stop = runMotion(null, tick);
  stop();
  for (const cb of callbacks) cb(performance.now());
  expect(tick).not.toHaveBeenCalled();

  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
  svg.append(p);
  const setAttr = vi.spyOn(p, "setAttribute");
  fitSearchRing(svg, 200, 40);
  expect(setAttr).toHaveBeenCalledTimes(1);
  fitSearchRing(svg, 200, 40);
  expect(setAttr).toHaveBeenCalledTimes(1);
  fitSearchRing(svg, 240, 40);
  expect(setAttr).toHaveBeenCalledTimes(2);
});

test("optimized motion machines, snapValue, tabAt, tipRect, and growingCallout maintain exact parity", () => {
  expect(snapValue(33.4, { min: 0, max: 100, step: 1 })).toBe(33);
  expect(snapValue(0.30000000000000004, { min: 0, max: 1, step: 0.1 })).toBe(0.3);
  expect(snapValue(1.4, { min: 0.5, max: 5, step: 1 })).toBe(2);

  const deform = createDeform();
  for (let i = 0; i < 60; i += 1) deform.advance(1 / 120, i * 4, 58, 38);
  expect(Number.isFinite(deform.sx)).toBe(true);
  expect(Number.isFinite(deform.sy)).toBe(true);
  expect(Number.isFinite(deform.offset)).toBe(true);

  const press = createPressMachine();
  press.size(120, 44);
  press.press({ x: 60, y: 22 });
  press.move({ x: 80, y: 25 });
  const mid = press.advance(1 / 60);
  expect(mid.moving).toBe(true);
  expect(mid.scale).toBeGreaterThan(1);
  press.release();
  let last = mid;
  for (let i = 0; i < 180; i += 1) last = press.advance(1 / 60);
  expect(last.moving).toBe(false);
  expect(last.scale).toBe(1);

  const lens = createLensMachine(
    {
      bar: { x: 0, y: 0, width: 200, height: 40 },
      segments: [
        { x: 4, y: 4, width: 96, height: 32 },
        { x: 100, y: 4, width: 96, height: 32 },
      ],
      dpr: 2,
    },
    0,
    { profile: "segmented" },
  );
  lens.hover(1);
  const hf = lens.advance(1 / 60, 16);
  expect(hf.hoverPill).not.toBeNull();
  lens.hover(null);
  let lf = hf;
  for (let i = 2; i < 120; i += 1) lf = lens.advance(1 / 60, i * 16);
  expect(lf.hoverPill).toBeNull();
  expect(lf.moving).toBe(false);

  const hl = createHighlightMachine();
  hl.target({ x: 0, y: 0, width: 100, height: 32 }, "a");
  hl.advance(1 / 60);
  hl.target({ x: 0, y: 40, width: 100, height: 32 }, "b");
  const slide = hl.advance(1 / 60);
  expect(slide.moving).toBe(true);

  const morph = createMorph();
  retarget(morph, true, false);
  let moving = true;
  for (let i = 0; i < 180 && moving; i += 1) moving = stepMorph(morph, 1 / 60);
  expect(moving).toBe(false);
  expect(morph.open.value).toBe(1);

  const slots = [
    { x: 0, y: 0, width: 50, height: 40 },
    { x: 42, y: 0, width: 50, height: 40 },
  ];
  expect(tabAt(slots, 1, 45)).toBe(1);
  expect(tabAt(slots, 0, 45)).toBe(0);
  expect(tabAt(slots, 0, 80)).toBe(1);
  expect(tabAt(slots, 0, 200)).toBe(-1);

  expect(tipRect({ width: 200, height: 100 }, 20, { x: 80, y: -30, width: 40, height: 20 })).toEqual(
    { x: 95, y: -11, width: 10, height: 12 },
  );
  expect(
    tipRect({ width: 200, height: 100 }, 20, { x: 80, y: 40, width: 40, height: 20 }),
  ).toBeNull();

  const shapes = growingCallout(
    0.5,
    {
      panel: { x: 0, y: 0, width: 200, height: 100 },
      button: { x: 80, y: -30, width: 40, height: 20 },
      side: "bottom",
    },
    24,
    true,
  );
  expect(shapes.length).toBe(2);
  expect(shapes[0].alpha).toBe(1);
});

test("GlassSearchField typing keeps memoized SearchBody asleep without waking motion", () => {
  const ctx = createMockScene();
  ctx.render(
    createElement(GlassSearchField, { value: "", focusRing: true, onValueChange: () => {} }),
  );
  ctx.tick(5);
  const svg = document.querySelector<SVGSVGElement>("[data-lg-search-ring]")!;
  const path = svg.firstElementChild!;
  const setAttr = vi.spyOn(path, "setAttribute");
  ctx.render(
    createElement(GlassSearchField, { value: "h", focusRing: true, onValueChange: () => {} }),
  );
  ctx.render(
    createElement(GlassSearchField, { value: "he", focusRing: true, onValueChange: () => {} }),
  );
  ctx.render(
    createElement(GlassSearchField, { value: "hel", focusRing: true, onValueChange: () => {} }),
  );
  ctx.tick(5);
  expect(setAttr).not.toHaveBeenCalled();
  ctx.unmount();
});

test("GlassSelect option lookup and keyboard selection work cleanly without per-option merged refs", () => {
  const changes: string[] = [];
  const ctx = createMockScene();
  ctx.render(
    createElement(
      GlassSelect,
      { defaultValue: "b", defaultOpen: true, onValueChange: (v: string) => changes.push(v) },
      createElement(GlassSelectTrigger, { "aria-label": "Choice" }),
      createElement(
        GlassSelectPopup,
        null,
        createElement(GlassSelectOption, { value: "a" }, "Alpha"),
        createElement(GlassSelectOption, { value: "b" }, "Beta"),
      ),
    ),
  );
  expect(document.querySelector("[data-lg-select-text]")?.textContent).toBe("Beta");
  const alpha = document.querySelectorAll<HTMLElement>("[role=option]")[0];
  act(() => {
    alpha.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  });
  expect(changes).toEqual(["a"]);
  expect(document.querySelector("[data-lg-select-text]")?.textContent).toBe("Alpha");
  ctx.unmount();
});
