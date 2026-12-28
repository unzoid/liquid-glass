// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import {
  GlassButton,
  GlassGroup,
  GlassColorPicker,
  GlassMenu,
  GlassMenuTrigger,
  GlassMenuPopup,
  GlassMenuItem,
  GlassMenuSubmenu,
  GlassMenuSubmenuPopup,
  GlassMenuSubmenuTrigger,
  GlassPageControl,
  GlassSelect,
  GlassSelectOption,
  GlassSelectPopup,
  GlassSelectTrigger,
  GlassSlider,
  GlassSwitch,
  GlassActionSheet,
  GlassActionSheetPopup,
  GlassActionSheetTitle,
  GlassDialog,
  GlassDialogPopup,
  GlassTabBar,
  GlassTab,
  GlassToolbar,
  GlassToolbarButton,
  GlassToolbarSpacer,
  GlassPopover,
  GlassPopoverPopup,
  GlassPopoverTrigger,
} from "../src/react";
import * as engine from "../src/react/engine";
import { SceneContext } from "../src/react/hooks";
import { morphPose, morphRect } from "../src/react/group";
import { sliderFill } from "../src/react/thumb-stage";
import { resolveMaterial } from "../src/core/material";
import { arrangeShapes } from "../src/render/glass";
import type { Shape } from "../src/protocol";
import type { GlassScene, SurfaceOptions } from "../src/scene/scene";
import { createTelemetry } from "../src/scene/telemetry";
import { supportsIOSPacing } from "../src/scene/ios/detect";
import { createDragPad, type DragPadHandlers } from "../src/scene/ios/drag-pad";
import { writeInline } from "../src/scene/ios/glide";
import { panelBoxes, panelAnimationId, panelChildBox } from "../src/scene/ios/panel";
import { rankSurfaces } from "../src/scene/stacking";
import { injectStyles, padScrollerClass } from "../src/scene/styles";

const originalAnimate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "animate");

afterEach(() => {
  if (originalAnimate) Object.defineProperty(HTMLElement.prototype, "animate", originalAnimate);
  else Reflect.deleteProperty(HTMLElement.prototype, "animate");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const motionQuery = { matches: false };

function controls(children: ReactNode, controllers = true, reducedMotion = true) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  motionQuery.matches = reducedMotion;
  vi.stubGlobal("matchMedia", () => motionQuery);
  const played = new Set<HTMLElement>();
  const pads = new Map<HTMLElement, DragPadHandlers>();
  const steps = new Set<Parameters<GlassScene["animate"]>[0]>();
  const shapes = new Map<HTMLElement, readonly Shape[]>();
  const frames = { next: 1, shown: 0 };
  const options = new Map<HTMLElement, SurfaceOptions>();
  const scene: GlassScene = {
    root: document.body,
    material: "regular",
    appearance: "light",
    controllers,
    error: null,
    reducedMotion,
    layoutChanged: false,
    telemetry: createTelemetry({ enabled: false }),
    glide(el, style) {
      if (style) {
        played.add(el);
        writeInline(el, style);
      }
    },
    frameOf: () => frames,
    addSurface(element, initial) {
      options.set(element, initial ?? {});
      return {
        id: 1,
        element,
        size: element.closest("[data-lg-switch]")
          ? { width: 50, height: 20 }
          : { width: 237, height: 24 },
        radii: [10, 10, 10, 10],
        smoothing: 1,
        tone: "light",
        onTone: () => () => {},
        setShapes(next) {
          shapes.set(element, next);
        },
        update(next) {
          options.set(element, { ...options.get(element), ...next });
        },
        remove() {
          shapes.delete(element);
        },
      };
    },
    animate(step) {
      steps.add(step);
      return () => steps.delete(step);
    },
    createDragPad(element, handlers) {
      if (!controllers) return null;
      pads.set(element, handlers);
      return {
        element,
        active: false,
        destroy() {
          pads.delete(element);
        },
      };
    },
    surfaceOf: () => null,
    configure() {},
    requestFrame() {},
    invalidate() {},
    destroy() {},
    drawn: () => Promise.resolve(),
    addSource: () => () => {},
  };
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const render = (node: ReactNode) =>
    act(() =>
      root.render(
        <SceneContext value={{ scene, engine, root: document.body, fallback: null }}>
          {node}
        </SceneContext>,
      ),
    );
  render(children);
  let now = performance.now();
  const tick = (post = true) =>
    act(() => {
      now += 1000 / 120;
      for (const step of steps) step(now, 1 / 120);
      if (post) frames.shown = frames.next++;
    });
  tick();
  const settle = () => {
    for (let i = 0; i < 150; i++) tick();
  };
  return {
    pads,
    options,
    shapes,
    played,
    tick,
    settle,
    now: () => now,
    render,
    unmount: () => act(() => root.unmount()),
  };
}

const get = (selector: string) => document.querySelector<HTMLElement>(selector)!;

function recordPlayback(rejectTrack = -1) {
  const animations: {
    element: HTMLElement;
    frames: Keyframe[];
    id?: string;
    onfinish: (() => void) | null;
    currentTime: number;
    startTime?: number;
    cancel: ReturnType<typeof vi.fn>;
  }[] = [];
  Object.defineProperty(HTMLElement.prototype, "animate", {
    configurable: true,
    value(this: HTMLElement, frames: Keyframe[], options: KeyframeAnimationOptions) {
      if (animations.length === rejectTrack) throw new DOMException("Unsupported keyframe");
      const animation = {
        element: this,
        frames,
        id: options.id,
        onfinish: null,
        currentTime: 0,
        cancel: vi.fn(),
      };
      animations.push(animation);
      return animation;
    },
  });
  return animations;
}

test("the keyboard-pressed surface paints above later siblings until the spring rests", () => {
  injectStyles();
  const c = controls(
    <>
      <GlassButton>First</GlassButton>
      <GlassButton>Second</GlassButton>
    </>,
    false,
    false,
  );
  const first = get("button");
  const second = get("button:nth-of-type(2)");
  const rank = () => rankSurfaces([first, second]).get(first);
  const key = (type: string) =>
    act(() => {
      first.dispatchEvent(new KeyboardEvent(type, { key: " ", bubbles: true }));
    });
  expect(rank()).toBe(1);
  first.focus();
  key("keydown");
  c.tick();
  expect(rank()).toBe(2);
  key("keyup");
  c.tick();
  expect(rank()).toBe(2);
  c.settle();
  expect(rank()).toBe(1);
  c.unmount();
});

test("dragging either button joins the shader bodies, then releases above the resting row", () => {
  const box = (el: HTMLElement) => {
    if (el.hasAttribute("data-lg-group")) return new DOMRect(0, 0, 216, 32);
    if (el.textContent === "Cancel") return new DOMRect(0, 0, 88, 32);
    if (el.textContent === "Save") return new DOMRect(100, 0, 72, 32);
    return new DOMRect(184, 0, 32, 32);
  };
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    return box(this);
  });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return box(this).width;
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(32);
  const c = controls(
    <GlassGroup>
      <GlassButton radius="capsule">Cancel</GlassButton>
      <GlassButton radius="capsule">Save</GlassButton>
      <GlassButton radius="capsule">+</GlassButton>
    </GlassGroup>,
    false,
    false,
  );
  const group = get("[data-lg-group]");
  const first = get("button");
  const second = get("button:nth-of-type(2)");
  const size = { width: 216, height: 32 };
  const merges = () =>
    arrangeShapes({
      id: 1,
      rank: 1,
      size,
      screen: { x: 0, y: 0, ...size },
      shapes: c.shapes.get(group)!,
      material: resolveMaterial({ kind: "regular", appearance: "light", tint: null, ...size }),
      opacity: 1,
      bleed: [0, 0, 0, 0],
      labelsInGlass: false,
    }).merge;
  const pointer = (button: HTMLElement, type: string, clientX: number, clientY = 16) => {
    const event = new MouseEvent(type, { bubbles: true, clientX, clientY });
    Object.defineProperty(event, "pointerId", { value: 1 });
    act(() => {
      button.dispatchEvent(event);
    });
  };
  expect(merges()).toEqual([0, 0, 0]);
  // Pull Cancel down. The focus ring and the glass should both keep semicircular ends.
  first.focus();
  pointer(first, "pointerdown", 44);
  pointer(first, "pointermove", 44, 200);
  c.settle();
  const cancel = c.shapes.get(group)![0];
  const { width, height } = cancel.rect;
  expect(height).toBeGreaterThan(40);
  expect(cancel.radii[0]).toBeCloseTo(height / 2);
  const focusRing = get("[data-lg-button-ring]");
  const [rx, ry] = focusRing.style.borderRadius.split("/").map(parseFloat);
  expect((rx * width) / 100).toBeCloseTo(height / 2);
  expect(ry).toBeCloseTo(50);
  pointer(first, "pointerup", 44, 200);
  c.settle();
  expect(focusRing.style.borderRadius).toBe("");

  const third = get("button:nth-of-type(3)");
  for (const [button, other, x, joined] of [
    [first, second, 170, 1],
    // The middle button grows 8px on each side. Pull far enough to
    // separate its trailing edge from the other neighbour.
    [second, first, -70, 1],
    [second, third, 340, 2],
    [third, second, 80, 2],
  ] as const) {
    button.focus();
    const start = box(button);
    pointer(button, "pointerdown", start.x + start.width / 2);
    pointer(button, "pointermove", x);
    for (let i = 0; i < 24; i++) c.tick();
    expect(button.dataset.lgPress).toBe("held");
    expect(merges()[joined]).toBeGreaterThan(0);
    expect(merges()[joined === 1 ? 2 : 1]).toBe(0);
    const face = button.querySelector<HTMLElement>("[data-lg-button-face]")!;
    const ring = button.querySelector<HTMLElement>("[data-lg-button-ring]")!;
    expect(face.style.transform).toContain("translate3d");
    expect(ring.style.transform).toBe(face.style.transform);
    pointer(button, "pointerup", x);
    const next = box(other);
    pointer(other, "pointerdown", next.x + next.width / 2);
    expect(button.dataset.lgPress).toBe("return");
    expect(other.dataset.lgPress).toBe("held");
    pointer(other, "pointercancel", x);
    c.settle();
    expect(group.querySelector("[data-lg-press]")).toBeNull();
    expect(merges()).toEqual([0, 0, 0]);
    expect(ring.style.transform).toBe("");
  }
  c.unmount();
});

test("a stacked submenu reverses and dismisses on the scene clock without Web Animations", () => {
  const time = vi.spyOn(performance, "now").mockReturnValue(0);
  const animations = recordPlayback();
  const c = controls(
    <GlassMenu defaultOpen>
      <GlassMenuTrigger>Options</GlassMenuTrigger>
      <GlassMenuPopup>
        <GlassMenuSubmenu presentation="stack">
          <GlassMenuSubmenuTrigger>Sort By</GlassMenuSubmenuTrigger>
          <GlassMenuSubmenuPopup>
            <GlassMenuItem>Name</GlassMenuItem>
          </GlassMenuSubmenuPopup>
        </GlassMenuSubmenu>
      </GlassMenuPopup>
    </GlassMenu>,
    true,
    false,
  );
  const rootContent = get("[data-lg-menu-content]");
  const root = get("[data-lg-menu-popup]");
  expect(c.shapes.get(root)).toHaveLength(2);
  expect(root.querySelector("[data-lg-menu-face-proxy]")).not.toBeNull();
  expect(animations.some((a) => a.element === root || a.element === rootContent)).toBe(false);
  c.settle();
  expect(rootContent.style.filter).toBe("");
  expect(c.shapes.get(root)).toEqual([]);
  const row = get("[data-lg-menu-subtrigger]");
  time.mockImplementation(c.now);
  act(() => row.click());
  const panel = get("[data-lg-menu-stacked]");
  expect(panelBoxes.has(panel)).toBe(false);
  expect(row.hasAttribute("data-lg-stack-source")).toBe(true);
  for (let i = 0; i < 8; i++) c.tick();
  const before = root.style.scale;
  expect(Number(before)).toBeLessThan(1);
  expect(c.shapes.get(panel)).toHaveLength(1);
  // Only the submenu's glass moves: the menu under it is not measured or drawn again meanwhile.
  expect(root.hasAttribute("data-lg-receding")).toBe(true);
  const rows = panel.querySelector<HTMLElement>("[data-lg-menu-clip]")!;
  expect(rows.style.clipPath).toContain("inset(");
  // The row it repeats has made way for the copy at its top.
  expect(Number(rows.style.opacity)).toBeGreaterThan(0.5);
  expect(row.style.opacity).toBe("0");
  expect(panel.style.opacity).toBe("");
  act(() => get("[data-lg-menu-back]").click());
  expect(root.style.scale).toBe(before);
  c.settle();
  expect(panel.isConnected).toBe(false);
  expect(root.style.scale).toBe("");
  expect(root.hasAttribute("data-lg-receding")).toBe(false);
  expect(row.style.opacity).toBe("");
  expect(row.hasAttribute("data-lg-stack-source")).toBe(false);
  act(() => row.click());
  const second = get("[data-lg-menu-stacked]");
  c.settle();
  expect(c.shapes.get(second)).toEqual([]);
  act(() => get("[data-lg-menu-stacked] [data-lg-menu-item]:not([data-lg-menu-back])").click());
  expect(second.isConnected).toBe(true);
  c.tick();
  const fading = second.querySelector<HTMLElement>("[data-lg-menu-clip]")!.style.opacity;
  expect(Number(fading)).toBeGreaterThan(0);
  expect(Number(fading)).toBeLessThan(1);
  expect(c.shapes.get(second)![0].alpha).toBeLessThan(1);
  c.settle();
  expect(animations).toHaveLength(0);
  expect(c.played.has(second)).toBe(false);
  expect(c.played.has(panel)).toBe(false);
  expect(c.played.has(root)).toBe(false);
  expect(second.isConnected).toBe(false);
  expect(root.isConnected).toBe(false);
  expect(get("[aria-haspopup=menu]").hasAttribute("data-lg-hidden")).toBe(false);
  c.unmount();
});

test("a side submenu and its rows avoid both animation playback paths on iOS", () => {
  let clock = () => 0;
  vi.spyOn(performance, "now").mockImplementation(() => clock());
  const animations = recordPlayback();
  const c = controls(
    <GlassMenu defaultOpen>
      <GlassMenuTrigger>Options</GlassMenuTrigger>
      <GlassMenuPopup>
        <GlassMenuSubmenu presentation="side">
          <GlassMenuSubmenuTrigger>Sort By</GlassMenuSubmenuTrigger>
          <GlassMenuSubmenuPopup>
            <GlassMenuItem>Name</GlassMenuItem>
          </GlassMenuSubmenuPopup>
        </GlassMenuSubmenu>
      </GlassMenuPopup>
    </GlassMenu>,
    true,
    false,
  );
  clock = c.now;
  const press = (row: HTMLElement) => {
    row.getBoundingClientRect = () => new DOMRect(0, 0, 180, 44);
    for (const type of ["pointerdown", "pointerup"]) {
      act(() => {
        row.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: 20, clientY: 10 }));
      });
      c.tick();
    }
    expect(c.played.has(row)).toBe(false);
    act(() => row.click());
  };
  c.settle();
  press(get("[data-lg-menu-subtrigger]"));
  const child = get("[data-lg-menu-subpanel]");
  for (let i = 0; i < 6; i++) c.tick();
  // It grows as live glass, not as a scaled picture.
  expect(child.style.scale).toBe("");
  expect(c.shapes.get(child)).toHaveLength(1);
  c.settle();
  expect(c.shapes.get(child)).toEqual([]);
  expect(child.querySelector<HTMLElement>("[data-lg-menu-clip]")!.style.clipPath).toBe("");
  expect(child.style.scale).toBe("");
  expect(c.played.has(child)).toBe(false);
  press(child.querySelector<HTMLElement>("[data-lg-menu-item]")!);
  // Choosing a row fades it out with its menu.
  c.tick();
  expect(child.isConnected).toBe(true);
  expect(c.shapes.get(child)![0].alpha).toBeLessThan(1);
  c.settle();
  expect(animations).toHaveLength(0);
  expect(child.isConnected).toBe(false);
  c.unmount();
});

test("a popover grows as live glass around still content, without any playback", () => {
  const animations = recordPlayback();
  let clock = () => 0;
  vi.spyOn(performance, "now").mockImplementation(() => clock());
  const c = controls(
    <GlassPopover defaultOpen>
      <GlassPopoverTrigger>Settings</GlassPopoverTrigger>
      <GlassPopoverPopup aria-label="Settings">Options</GlassPopoverPopup>
    </GlassPopover>,
    true,
    false,
  );
  clock = c.now;
  const panel = get("[data-lg-popover]");
  const trigger = get("[aria-haspopup=dialog]");
  const read = vi
    .spyOn(trigger, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(40, 100, 44, 44));
  const scroll = document.body.appendChild(document.createElement("div"));
  scroll.className = padScrollerClass;
  scroll.dispatchEvent(new Event("scroll"));
  expect(read).not.toHaveBeenCalled();
  window.dispatchEvent(new Event("scroll"));
  expect(read).toHaveBeenCalledOnce();
  Object.defineProperty(panel, "offsetWidth", { value: 300 });
  Object.defineProperty(get("[data-lg-popover-content]"), "offsetHeight", { value: 180 });
  act(() => {
    window.dispatchEvent(new Event("resize"));
  });
  const clip = get("[data-lg-popover-clip]");
  const body = () => c.shapes.get(panel)![0];
  c.tick();
  c.tick();
  const early = body();
  expect(early.rect.width).toBeGreaterThan(48);
  expect(early.rect.width).toBeLessThan(300);
  expect(c.shapes.get(panel)).toHaveLength(2);
  expect(panel.hasAttribute("data-lg-revealing")).toBe(true);
  // What the page paints waits for the glass it belongs to.
  c.tick();
  expect(parseFloat(clip.style.clipPath.slice("inset(".length))).toBeCloseTo(early.rect.y);
  expect(body().rect.width).toBeGreaterThan(early.rect.width);
  c.settle();
  // At rest the callout has its glass back, at the size the scene measured.
  const resting = { rect: { x: 0, y: 0, width: 237, height: 24 }, alpha: 1 };
  expect(body()).toMatchObject(resting);
  expect(clip.style.clipPath).toBe("");
  expect(clip.style.opacity).toBe("");
  expect(panel.hasAttribute("data-lg-revealing")).toBe(false);
  const close = () =>
    act(() => {
      panel.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
  close();
  for (let i = 0; i < 6; i++) c.tick();
  const shrunk = body().rect.width;
  expect(shrunk).toBeLessThan(300);
  // Reopened halfway, it turns back from where it is.
  act(() => trigger.click());
  c.tick();
  expect(Math.abs(body().rect.width - shrunk)).toBeLessThan(40);
  c.settle();
  expect(body()).toMatchObject(resting);
  close();
  c.settle();
  expect(panel.isConnected).toBe(false);
  expect(panel.style.transform).toBe("");
  expect(animations.some((a) => a.element === panel || panel.contains(a.element))).toBe(false);
  // The next opening starts afresh.
  act(() => trigger.click());
  expect(get("[data-lg-popover-clip]").style.opacity).toBe("0");
  c.settle();
  expect(get("[data-lg-popover-clip]").style.clipPath).toBe("");
  c.unmount();
});

test("replacement popover reveals controls with the presented glass and reverses in place", () => {
  const animations = recordPlayback();
  vi.spyOn(performance, "now").mockReturnValue(0);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.hasAttribute("data-lg-popover") ? 320 : 40;
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.hasAttribute("data-lg-popover-content") ? 200 : 40;
  });
  const popup = (open: boolean, replace: boolean) => (
    <GlassPopover open={open}>
      <GlassPopoverTrigger>Settings</GlassPopoverTrigger>
      <GlassPopoverPopup
        side="bottom"
        align="center"
        replaceTrigger={replace}
        aria-label="Settings"
      >
        <GlassSwitch aria-label="Enable" />
      </GlassPopoverPopup>
    </GlassPopover>
  );
  const c = controls(popup(false, true), true, false);
  const trigger = get("[aria-haspopup=dialog]");
  trigger.getBoundingClientRect = () => new DOMRect(300, 100, 40, 40);
  c.render(popup(true, true));
  const panel = get("[data-lg-popover]");
  const clip = get("[data-lg-popover-clip]");
  const content = get("[data-lg-popover-scroll]");
  const seed = clip.style.clipPath;
  expect(seed).toContain("inset(");
  expect(trigger.hasAttribute("data-lg-hidden")).toBe(true);
  expect(panel.querySelector("[data-lg-menu-face-proxy]")).not.toBeNull();
  expect(animations.some((a) => a.element === panel || a.element === content)).toBe(false);
  expect(c.shapes.get(panel)).toHaveLength(2);
  for (let i = 0; i < 5; i++) c.tick(false);
  c.tick();
  expect(clip.style.clipPath).toBe(seed);
  expect(clip.style.opacity).toBe("0");
  expect(panel.hasAttribute("data-lg-revealing")).toBe(true);
  const growing = c.shapes.get(panel)![0];
  expect(growing.rect.width).toBeGreaterThan(40);
  expect(growing.rect.width).toBeLessThan(320);
  // The clip is painted with the page, so it follows the glass that is on screen.
  c.tick();
  expect(parseFloat(clip.style.clipPath.slice("inset(".length))).toBeCloseTo(growing.rect.y);
  // Its controls fade in once the glass covers most of them.
  expect(Number(clip.style.opacity)).toBe(0);
  for (let i = 0; i < 12; i++) c.tick();
  expect(Number(clip.style.opacity)).toBeGreaterThan(0);
  expect(content.style.transform).toBe("");
  expect(content.style.filter).toBe("");
  expect(panel.style.transform).toBe("");
  const partial = clip.style.clipPath;
  c.render(popup(false, true));
  expect(clip.style.clipPath).toBe(partial);
  c.tick();
  c.render(popup(true, true));
  c.settle();
  expect(c.shapes.get(panel)).toEqual([]);
  expect(clip.style.clipPath).toBe("");
  expect(clip.style.opacity).toBe("");
  expect(panel.hasAttribute("data-lg-revealing")).toBe(false);
  expect(content.style.transform).toBe("");
  c.render(popup(true, false));
  expect(trigger.hasAttribute("data-lg-popover-source")).toBe(false);
  c.render(popup(true, true));
  expect(trigger.hasAttribute("data-lg-hidden")).toBe(true);
  c.render(popup(false, true));
  expect(trigger.hasAttribute("data-lg-hidden")).toBe(true);
  c.settle();
  expect(trigger.hasAttribute("data-lg-hidden")).toBe(false);
  expect(panel.isConnected).toBe(false);
  expect(trigger.hasAttribute("data-lg-popover-source")).toBe(false);
  expect(trigger.style.getPropertyValue("--_lg-source-opacity")).toBe("");
  c.unmount();
});

test("iOS draws the desktop menu droplet and moves its rows with it", () => {
  vi.spyOn(performance, "now").mockReturnValue(0);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(280);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(480);
  const animations = recordPlayback();
  const sample = (ios: boolean) => {
    const c = controls(
      <GlassMenu>
        <GlassMenuTrigger>Options</GlassMenuTrigger>
        <GlassMenuPopup>
          <GlassMenuItem>Share</GlassMenuItem>
        </GlassMenuPopup>
      </GlassMenu>,
      ios,
      false,
    );
    const trigger = get("[aria-haspopup=menu]");
    trigger.getBoundingClientRect = () => new DOMRect(300, 100, 44, 44);
    act(() => trigger.click());
    const panel = get("[data-lg-menu-popup]");
    const content = get("[data-lg-menu-content]");
    const mask = get("[data-lg-menu-clip]");
    const face = get("[data-lg-menu-face-proxy]");
    const samples = [];
    for (let i = 0; i < 36; i++) {
      c.tick();
      samples.push({
        shapes: c.shapes.get(panel),
        clip: mask.style.clipPath,
        labels: content.style.transform,
        opacity: content.style.opacity,
        face: face.style.transform,
      });
    }
    expect(animations.some((a) => a.element === panel)).toBe(false);
    c.unmount();
    return samples;
  };
  const desktop = sample(false);
  const ios = sample(true);
  expect(desktop[3].shapes).toHaveLength(2);
  expect(desktop[3].labels).toContain("scale(");
  expect(desktop[3].face).toContain("translate3d(");
  for (let i = 1; i < ios.length; i++) {
    // The test worker acknowledges each set of shapes on the following tick. The clip waits for
    // that; the compositor plays the face, which `glide` times to match.
    const { shapes, face } = desktop[i];
    expect(ios[i]).toMatchObject({ shapes, clip: desktop[i - 1].clip });
    // Once it is gone, iOS leaves it alone.
    if (!face.endsWith("scale(0.01)")) expect(ios[i].face).toBe(face);
    // The rows ride on the panel, played like the face.
    expect(ios[i].labels).toBe(desktop[i].labels);
  }
  expect(Number(ios.at(-1)!.opacity)).toBeGreaterThan(0.99);
});

describe("a menu on a toolbar", () => {
  const place = (el: Element, x: number, width: number) => {
    el.getBoundingClientRect = () => new DOMRect(x, 20, width, 44);
  };
  const open = (spacer: boolean, side?: "auto") => {
    vi.spyOn(performance, "now").mockReturnValue(0);
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.matches("[data-lg-toolbar]") ? 88 : this.matches("button") ? 44 : 250;
    });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(44);
    recordPlayback();
    const c = controls(
      <GlassToolbar>
        <GlassToolbarButton aria-label="Share">
          <svg id="share" />
        </GlassToolbarButton>
        {spacer && <GlassToolbarSpacer />}
        <GlassMenu>
          <GlassMenuTrigger render={<GlassToolbarButton aria-label="More">…</GlassToolbarButton>} />
          <GlassMenuPopup align="end" side={side}>
            <GlassMenuItem>Go to Artist</GlassMenuItem>
          </GlassMenuPopup>
        </GlassMenu>
      </GlassToolbar>,
      true,
      false,
    );
    const bar = get("[data-lg-toolbar]");
    const share = get("[aria-label=Share]");
    const more = get("[aria-label=More]");
    place(bar, 292, 88);
    place(share, 292, 44);
    place(more, 336, 44);
    act(() => more.click());
    return { c, bar, share, more };
  };

  test("takes the whole pill with it, and gives it back", () => {
    const { c, bar, share, more } = open(false);
    expect(bar.hasAttribute("data-lg-hidden")).toBe(true);
    for (const tool of [share, more]) expect(tool.hasAttribute("data-lg-absorbed")).toBe(true);
    const face = get("[data-lg-menu-face-proxy]");
    // Pictures of both tools, on a box as large as the pill.
    expect(face.style.width).toBe("88px");
    expect([...face.children].map((el) => (el as HTMLElement).style.left)).toEqual(["0px", "44px"]);
    expect(face.querySelector("button,[id],[aria-label]")).toBeNull();
    // Level with the bar, and lined up with its end.
    const panel = get("[data-lg-menu-popup]");
    expect(panel.style.top).toBe("20px");
    expect(parseFloat(panel.style.left) + 250).toBe(380);
    for (let i = 0; i < 60; i++) c.tick();
    act(() => more.click());
    for (let i = 0; i < 90; i++) c.tick();
    expect(document.querySelector("[data-lg-menu-popup]")).toBeNull();
    expect(bar.hasAttribute("data-lg-hidden")).toBe(false);
    expect(document.querySelector("[data-lg-absorbed]")).toBeNull();
    c.unmount();
  });

  test("leaves the other pieces of a split bar alone", () => {
    const { c, bar, share, more } = open(true);
    expect(bar.hasAttribute("data-lg-hidden")).toBe(false);
    expect(share.hasAttribute("data-lg-absorbed")).toBe(false);
    expect(more.hasAttribute("data-lg-absorbed")).toBe(true);
    c.tick();
    expect(c.shapes.get(bar)).toHaveLength(1);
    c.unmount();
    expect(more.hasAttribute("data-lg-absorbed")).toBe(false);
  });
});

test("menu and select triggers opt into moving highlights independently", () => {
  const triggers = (menu?: boolean, select?: boolean) => (
    <>
      <GlassMenu>
        <GlassMenuTrigger specular={menu}>More</GlassMenuTrigger>
      </GlassMenu>
      <GlassSelect>
        <GlassSelectTrigger aria-label="Sort" specular={select} />
      </GlassSelect>
    </>
  );
  const c = controls(triggers());
  const menu = get("[aria-haspopup=menu]");
  const select = get("[role=combobox]");
  const highlights = () => [c.options.get(menu)?.specular, c.options.get(select)?.specular];
  expect(highlights()).toEqual([false, false]);
  c.render(triggers(true, false));
  expect(highlights()).toEqual([true, false]);
  c.render(triggers(false, true));
  expect(highlights()).toEqual([false, true]);
  c.render(triggers());
  expect(highlights()).toEqual([false, false]);
  c.unmount();
});

test("a custom menu trigger keeps its own highlight setting", () => {
  const c = controls(
    <GlassMenu>
      <GlassMenuTrigger specular={false} render={<GlassButton specular>More</GlassButton>} />
    </GlassMenu>,
  );
  expect(c.options.get(get("[aria-haspopup=menu]"))?.specular).toBe(true);
  c.unmount();
});

test("a menu with an automatic side opens towards the roomier half", () => {
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(250);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(44);
  for (const [y, side] of [
    [40, "bottom"],
    [window.innerHeight - 200, "top"],
  ] as const) {
    const c = controls(
      <GlassMenu>
        <GlassMenuTrigger render={<button>More</button>} />
        <GlassMenuPopup side="auto">
          <GlassMenuItem>Share</GlassMenuItem>
        </GlassMenuPopup>
      </GlassMenu>,
    );
    const trigger = get("[aria-haspopup=menu]");
    trigger.getBoundingClientRect = () => new DOMRect(300, y, 40, 44);
    act(() => trigger.click());
    expect(get("[data-lg-menu-popup]").dataset.side).toBe(side);
    c.unmount();
  }
});

test("a nested select morphs from its trigger and hands back the chosen option", () => {
  const animations = recordPlayback();
  const c = controls(
    <GlassPopover defaultOpen>
      <GlassPopoverTrigger>Settings</GlassPopoverTrigger>
      <GlassPopoverPopup aria-label="Settings" autoFocus={false}>
        <GlassSelect defaultValue="regular">
          <GlassSelectTrigger aria-label="Material" />
          <GlassSelectPopup>
            <GlassSelectOption value="regular">Regular</GlassSelectOption>
            <GlassSelectOption value="clear">Clear</GlassSelectOption>
          </GlassSelectPopup>
        </GlassSelect>
      </GlassPopoverPopup>
    </GlassPopover>,
    true,
    false,
  );
  const trigger = get("[role=combobox]");
  act(() => trigger.click());
  const panel = get("[role=listbox]");
  expect(animations.some((a) => a.element === panel)).toBe(false);
  expect(panel.querySelector("[data-lg-menu-face-proxy]")).not.toBeNull();
  expect(c.shapes.get(panel)).toHaveLength(2);
  c.settle();
  act(() => get("[role=option][aria-selected=false]").click());
  c.settle();
  expect(trigger.textContent).toContain("Clear");
  expect(trigger.hasAttribute("data-lg-hidden")).toBe(false);
  expect(panel.isConnected).toBe(false);
  c.unmount();
});

test("a rejected second track cancels the first and resumes the frame loop", () => {
  const animations = recordPlayback(1);
  const c = controls(
    <GlassActionSheet defaultOpen>
      <GlassActionSheetPopup aria-label="Settings">Options</GlassActionSheetPopup>
    </GlassActionSheet>,
    true,
    false,
  );
  const panel = get("[data-lg-dialog-popup]");
  expect(panelBoxes.has(panel)).toBe(false);
  expect(animations[0].cancel).toHaveBeenCalledOnce();
  c.settle();
  expect(panel.style.transform).toBe("");
  c.unmount();
});

test("nested glass in a scaling panel samples its destination", () => {
  const destination = { x: 40, y: 80, width: 300, height: 200 };
  expect(
    panelChildBox(new DOMRect(130, 102, 25, 16), new DOMRect(90, 90, 150, 160), destination),
  ).toEqual({ x: 120, y: 95, width: 50, height: 20 });
  // The same control at any scale of the panel, or the worker would draw it again for nothing.
  const laidOut = { x: 192.046875, y: 301, width: 128.953125, height: 36 };
  const at = (scale: number) =>
    panelChildBox(
      new DOMRect(
        Math.fround(70 + 15.046875 * scale),
        Math.fround(40 + 21 * scale),
        Math.fround(laidOut.width * scale),
        Math.fround(laidOut.height * scale),
      ),
      new DOMRect(70, 40, Math.fround(284 * scale), Math.fround(214 * scale)),
      { x: 177, y: 280, width: 284, height: 214 },
    );
  for (const scale of [0.31, 0.457, 0.8213, 1]) expect(at(scale)).toEqual(laidOut);
});

test("desktop and reduced motion skip iOS panel effects", () => {
  const animations = recordPlayback();
  for (const [ios, reduced] of [
    [false, false],
    [true, true],
  ]) {
    const c = controls(
      <GlassPopover defaultOpen>
        <GlassPopoverTrigger>Settings</GlassPopoverTrigger>
        <GlassPopoverPopup aria-label="Settings">Options</GlassPopoverPopup>
      </GlassPopover>,
      ios,
      reduced,
    );
    for (let i = 0; i < 150; i++) c.tick();
    expect(get("[data-lg-popover]").style.transform).toBe("");
    c.unmount();
  }
  expect(animations.find((a) => a.id === panelAnimationId)).toBeUndefined();
});

test("a sheet's playback reverses both tracks without redrawing", () => {
  const animations = recordPlayback();
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(320);
  const sheet = (open: boolean) => (
    <GlassActionSheet open={open}>
      <GlassActionSheetPopup contained aria-label="Options">
        Action
      </GlassActionSheetPopup>
    </GlassActionSheet>
  );
  const c = controls(sheet(true), true, false);
  const popup = get("[data-lg-dialog-popup]");
  const backdrop = get("[data-lg-dialog-backdrop]");
  const tracks = () => animations.filter((a) => a.id === panelAnimationId);
  const [panel, scrim] = tracks();
  expect(panel.element).toBe(popup);
  expect(scrim.element).toBe(backdrop);
  expect(panelBoxes.has(popup)).toBe(true);
  expect(panel.frames[0].transform).toBe("translate3d(0,360px,0)");
  expect(panel.frames.at(-1)?.transform).toBe("translate3d(0,0px,0)");
  expect(scrim.frames.at(-1)?.opacity).toBe(1);
  expect(panel.frames[4].opacity).not.toEqual(scrim.frames[4].opacity);
  for (let i = 0; i < 8; i++) c.tick();
  expect(c.played.has(popup)).toBe(false);
  expect(c.shapes.has(popup)).toBe(false);
  panel.currentTime = 1000 / 15;
  c.render(sheet(false));
  const [, , exit, dim] = tracks();
  expect(panel.cancel).toHaveBeenCalledOnce();
  expect(scrim.cancel).toHaveBeenCalledOnce();
  expect(exit.frames[0].opacity).toBeCloseTo(Number(panel.frames[4].opacity));
  expect(dim.frames[0].opacity).toBeCloseTo(Number(scrim.frames[4].opacity));
  expect(exit.frames.at(-1)?.opacity).toBe(0);
  act(() => {
    exit.onfinish!();
  });
  expect(panelBoxes.has(popup)).toBe(false);
  expect(popup.isConnected).toBe(false);
  c.unmount();
});

test("an alert settles as live glass around still content, without any playback", () => {
  let clock = () => 0;
  vi.spyOn(performance, "now").mockImplementation(() => clock());
  const animations = recordPlayback();
  const alert = (open: boolean) => (
    <GlassDialog open={open}>
      <GlassDialogPopup contained aria-label="Alert">
        OK
      </GlassDialogPopup>
    </GlassDialog>
  );
  const c = controls(alert(true), true, false);
  clock = c.now;
  const popup = get("[data-lg-dialog-popup]");
  const content = get("[data-lg-dialog-content]");
  for (let i = 0; i < 6; i++) c.tick();
  const [body] = c.shapes.get(popup)!;
  expect(body.rect.width).toBeGreaterThan(237);
  expect(body.rect.width).toBeLessThan(237 * 1.2);
  expect(popup.hasAttribute("data-lg-revealing")).toBe(true);
  expect(Number(content.style.opacity)).toBeCloseTo(body.alpha);
  expect(content.style.transform).toBe("");
  c.settle();
  expect(c.shapes.get(popup)).toEqual([]);
  expect(content.style.opacity).toBe("");
  expect(popup.hasAttribute("data-lg-revealing")).toBe(false);
  c.render(alert(false));
  c.tick();
  expect(c.shapes.get(popup)![0].alpha).toBeLessThan(1);
  c.settle();
  expect(popup.isConnected).toBe(false);
  expect(animations).toHaveLength(0);
  c.unmount();
});

test("standalone selects animate from the selection or beside a visible trigger", () => {
  for (const aligned of [true, false]) {
    const animations = recordPlayback();
    const c = controls(
      <GlassSelect defaultValue="a">
        <GlassSelectTrigger aria-label="Fruit" />
        <GlassSelectPopup alignItemWithTrigger={aligned}>
          <GlassSelectOption value="a">Apple</GlassSelectOption>
        </GlassSelectPopup>
      </GlassSelect>,
      true,
      false,
    );
    const trigger = get("[role=combobox]");
    act(() => trigger.click());
    const panel = get("[role=listbox]");
    expect(animations.some((a) => a.element === panel)).toBe(false);
    expect(c.shapes.get(panel)).toHaveLength(aligned ? 2 : 1);
    expect(panel.style.transform).toBe("");
    expect(trigger.hasAttribute("data-lg-hidden")).toBe(aligned);
    c.settle();
    expect(c.shapes.get(panel)).toEqual([]);
    act(() => get("[role=option]").click());
    c.settle();
    expect(trigger.hasAttribute("data-lg-hidden")).toBe(false);
    expect(panel.isConnected).toBe(false);
    c.unmount();
  }
});

test("folding tabs get one animation per icon and label and release it on reversal", () => {
  const animations = recordPlayback();
  vi.spyOn(performance, "now").mockReturnValue(0);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.hasAttribute("data-lg-tabbar") ? 178 : 80;
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(58);
  const bar = (minimized: boolean) => (
    <GlassTabBar minimized={minimized} value="a">
      <GlassTab value="a" label="Home" icon="H" />
      <GlassTab value="b" label="Search" icon="S" />
    </GlassTabBar>
  );
  const c = controls(bar(false), true, false);
  c.render(bar(true));
  const tracks = animations.filter((a) => a.id === panelAnimationId);
  expect(tracks).toHaveLength(4);
  for (let i = 0; i < 8; i++) c.tick();
  expect(tracks.every((a) => !c.played.has(a.element))).toBe(true);
  expect(tracks[1].frames.at(-1)?.opacity).toBe("0");
  // All on one timeline, as late as the glass that folds around them.
  expect(tracks[0].startTime).toBeTypeOf("number");
  expect(new Set(tracks.map((a) => a.startTime)).size).toBe(1);
  c.render(bar(false));
  expect(tracks.every((a) => a.cancel.mock.calls.length === 1)).toBe(true);
  // The reversal starts from what is on screen, which is behind the newest frame of glass.
  const back = animations.filter((a) => a.id === panelAnimationId).slice(4);
  const fades = back[1].frames.slice(0, 3).map((f) => Number(f.opacity));
  expect(fades[0]).toBeGreaterThan(fades[1]);
  expect(fades[1]).toBeGreaterThan(fades[2]);
  for (let i = 0; i < 140; i++) c.tick();
  expect(animations.filter((a) => a.id === panelAnimationId)).toHaveLength(8);
  expect(
    animations
      .filter((a) => a.id === panelAnimationId)
      .every((a) => a.cancel.mock.calls.length === 1),
  ).toBe(true);
  c.unmount();
});

test("sheets play their entire surface and backdrop and clear the final transform", () => {
  const c = controls(
    <GlassActionSheet defaultOpen>
      <GlassActionSheetPopup contained>
        <GlassActionSheetTitle>Options</GlassActionSheetTitle>
      </GlassActionSheetPopup>
    </GlassActionSheet>,
    true,
    false,
  );
  const sheet = get("[data-lg-action-sheet]");
  expect(c.played.has(sheet)).toBe(true);
  expect(c.played.has(get("[data-lg-dialog-backdrop]"))).toBe(true);
  const initial = sheet.style.transform;
  for (let i = 0; i < 8; i++) c.tick();
  expect(sheet.style.transform).not.toBe(initial);
  for (let i = 0; i < 180; i++) c.tick();
  expect(sheet.style.transform).toBe("");
  c.unmount();
});

test("repositioning a popover moves it with translate at a fixed layout destination", () => {
  const popup = (align: "start" | "end") => (
    <GlassPopover defaultOpen>
      <GlassPopoverTrigger>Settings</GlassPopoverTrigger>
      <GlassPopoverPopup side="top" align={align} aria-label="Settings">
        Options
      </GlassPopoverPopup>
    </GlassPopover>
  );
  const c = controls(popup("start"), true, false);
  const panel = get("[data-lg-popover]");
  get("[aria-haspopup=dialog]").getBoundingClientRect = () => new DOMRect(400, 380, 44, 44);
  Object.defineProperty(panel, "offsetWidth", { value: 300 });
  Object.defineProperty(get("[data-lg-popover-content]"), "offsetHeight", { value: 180 });
  act(() => {
    window.dispatchEvent(new Event("resize"));
  });
  expect(panel.style.left).toBe("400px");
  c.render(popup("end"));
  for (let i = 0; i < 8; i++) c.tick();
  expect(panel.style.left).toBe("144px");
  expect(parseFloat(panel.style.translate)).toBeGreaterThan(0);
  for (let i = 0; i < 180; i++) c.tick();
  expect(panel.style.translate).toBe("");
  c.unmount();
});

test("trackpad GestureEvent alone does not enable iOS pacing, desktop-mode iPad does", () => {
  vi.stubGlobal("GestureEvent", Event);
  vi.stubGlobal("navigator", { userAgent: "Macintosh", platform: "MacIntel", maxTouchPoints: 0 });
  expect(supportsIOSPacing()).toBe(false);
  vi.stubGlobal("navigator", { userAgent: "Macintosh", platform: "MacIntel", maxTouchPoints: 5 });
  expect(supportsIOSPacing()).toBe(true);
  vi.stubGlobal("navigator", { userAgent: "iPhone", platform: "iPhone", maxTouchPoints: 5 });
  expect(supportsIOSPacing()).toBe(true);
});

test("a direct slider draws the lens across a fixed canvas and preserves focus and commit", () => {
  const commit = vi.fn();
  const c = controls(<GlassSlider defaultValue={25} weight={0} onValueCommit={commit} />);
  const slider = get("[data-lg-slider]");
  const rail = get("[data-lg-slider-rail]");
  const stage = get("[data-lg-thumb-stage]");
  const thumb = get("[role=slider]");
  const pad = c.pads.get(slider)!;
  Object.defineProperty(slider, "offsetWidth", { value: 237 });
  slider.getBoundingClientRect = () => new DOMRect(0, 0, 237, 44);
  rail.getBoundingClientRect = () => new DOMRect(18.5, 0, 200, 44);
  expect(thumb.style.transform).toContain("50px");
  act(() => {
    pad.down({ x: 118.5, y: 22 });
    pad.move({ x: 168.5, y: 22 });
  });
  c.tick();
  const lens = c.shapes.get(stage)!.at(0)!.rect;
  expect(lens.x + lens.width / 2).toBeCloseTo(168.5);
  expect(stage.style.transform).toBe("");
  expect(thumb.style.transform).toContain("150px");
  expect(document.activeElement).toBe(thumb);
  expect(thumb.getAttribute("aria-valuenow")).toBe("75");
  act(() => pad.up(true));
  expect(commit).toHaveBeenCalledExactlyOnceWith(75);
  c.unmount();
  expect(c.pads.size).toBe(0);
});

test.each([undefined, 1.5])("touch commits while the glass catches up at weight %s", (weight) => {
  const commit = vi.fn();
  const time = vi.spyOn(performance, "now").mockReturnValue(0);
  const c = controls(<GlassSlider weight={weight} onValueCommit={commit} />, true, false);
  const slider = get("[data-lg-slider]");
  const pad = c.pads.get(slider)!;
  Object.defineProperty(slider, "offsetWidth", { value: 237 });
  slider.getBoundingClientRect = () => new DOMRect(0, 0, 237, 44);
  get("[data-lg-slider-rail]").getBoundingClientRect = () => new DOMRect(18.5, 0, 200, 44);
  act(() => {
    pad.down({ x: 118.5, y: 22 });
    time.mockReturnValue(10);
    pad.move({ x: 177.75, y: 22 });
  });
  for (let i = 0; i < 12; i++) c.tick();
  const lens = c.shapes.get(get("[data-lg-thumb-stage]"))!.at(0)!.rect;
  expect(lens.x + lens.width / 2).toBeLessThan(118.5);
  expect(get("[role=slider]").getAttribute("aria-valuenow")).toBe("75");
  time.mockReturnValue(100); // A stationary release does not project.
  act(() => pad.up(true));
  expect(commit).toHaveBeenCalledExactlyOnceWith(75);
  c.settle();
  c.settle();
  expect(get("[role=slider]").style.transform).toContain("150px");
  c.unmount();
});

test("RTL reverses thumb travel, with a 2% fill ramp at both ends", () => {
  const c = controls(<GlassSlider dir="rtl" defaultValue={75} />);
  expect(get("[role=slider]").style.transform).toContain("-150px");
  expect([0, 0.05, 0.5, 0.95, 1].map((p) => sliderFill(200, 18.5, p))).toEqual([
    0, 28.5, 118.5, 208.5, 237,
  ]);
  c.unmount();
});

test("a switch tolerates touch pad drift and cancellation leaves the next click available", () => {
  const changed = vi.fn();
  const c = controls(<GlassSwitch style={{ width: 63 }} onCheckedChange={changed} />);
  const button = get("[role=switch]");
  get("[data-lg-switch-thumb]").style.width = "37px";
  const pad = c.pads.get(button)!;
  act(() => {
    pad.down({ x: 20, y: 12 });
    pad.move({ x: 20.33, y: 12 });
    pad.up(true);
  });
  act(() => button.click());
  expect(changed.mock.calls).toEqual([[true]]);
  act(() => {
    pad.down({ x: 42, y: 12 });
    pad.up(false);
  });
  act(() => button.click());
  expect(changed.mock.calls).toEqual([[true], [false]]);
  c.unmount();
});

test("switch travel is independent of the fixed surface and desktop keeps its original thumb", () => {
  const c = controls(<GlassSwitch defaultChecked style={{ width: 54 }} />);
  const thumb = get("[data-lg-switch-thumb]");
  thumb.style.width = "32px";
  thumb.style.insetInlineStart = "2px";
  const pad = c.pads.get(get("[role=switch]"))!;
  act(() => {
    pad.down({ x: 40, y: 12 });
  });
  c.tick();
  const lens = c.shapes.get(get("[data-lg-thumb-stage]"))!.at(0)!.rect;
  expect(lens.x + lens.width / 2).toBeCloseTo(34);
  act(() => pad.up(false));
  expect(get("[role=switch]").getAttribute("aria-checked")).toBe("true");
  c.unmount();
  const desktop = controls(
    <>
      <GlassSlider />
      <GlassSwitch />
    </>,
    false,
  );
  expect(get("[data-lg-thumb-stage]")).toBeNull();
  expect(desktop.pads.size).toBe(0);
  desktop.unmount();
});

test("a two-axis wheel drag commits the last color and can be disabled mid-gesture", () => {
  const commit = vi.fn();
  const c = controls(<GlassColorPicker onValueCommit={commit} />);
  const pad = c.pads.get(get("[data-lg-color-wheel]"))!;
  act(() => {
    pad.down({ x: 120, y: 0 });
    pad.move({ x: 240, y: 120 });
  });
  c.tick();
  expect(get("[data-lg-color-point]").style.transform).toMatch(/240px,\s*120px/);
  act(() => pad.up(true));
  expect(commit).toHaveBeenCalledExactlyOnceWith("#ff0000");
  act(() => {
    pad.down({ x: 0, y: 120 });
  });
  c.render(<GlassColorPicker disabled onValueCommit={commit} />);
  expect(c.pads.size).toBe(0);
  expect(commit).toHaveBeenCalledTimes(1);
  c.unmount();
});

test("a native page scrub waits for hold and measures its deadband in local units under zoom", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  try {
    const change = vi.fn();
    const c = controls(
      <GlassPageControl count={10} maxVisible={5} defaultValue={4} onValueChange={change} />,
    );
    const host = get("[data-lg-pages]");
    Object.defineProperty(host, "offsetWidth", { value: 100 });
    host.getBoundingClientRect = () => new DOMRect(50, 0, 200, 80);
    get("[data-lg-dots]").getBoundingClientRect = () => new DOMRect(70, 0, 160, 80);
    const pad = c.pads.get(host)!;
    act(() => {
      pad.down({ x: 66, y: 20 });
    });
    act(() => {
      vi.advanceTimersByTime(150);
      pad.move({ x: 82, y: 20 });
      expect(change).not.toHaveBeenCalled();
      vi.advanceTimersByTime(60);
      pad.move({ x: 84, y: 20 });
      vi.advanceTimersByTime(60);
      pad.move({ x: 98, y: 20 });
      pad.up(true);
    });
    expect(change.mock.calls).toEqual([[5], [6]]);
    c.unmount();
  } finally {
    vi.useRealTimers();
  }
});

test("a morph measures the spring even while the compositor still shows a collapsed piece", () => {
  const host = document.createElement("div");
  const piece = host.appendChild(document.createElement("div"));
  piece.setAttribute("data-lg-piece", "");
  const button = piece.appendChild(document.createElement("button"));
  Object.defineProperties(piece, {
    offsetLeft: { value: 100 },
    offsetWidth: { value: 60 },
    offsetHeight: { value: 40 },
  });
  Object.defineProperties(button, {
    offsetParent: { value: piece },
    offsetWidth: { value: 60 },
    offsetHeight: { value: 40 },
  });
  morphPose.set(piece, { x: -20, y: 2, scale: 0.5 });
  expect(morphRect(button, host)).toEqual({ x: 95, y: 12, width: 30, height: 20 });
});

test("touchend samples a last scroll between ticks, cancellation never commits it", () => {
  const host = document.body.appendChild(document.createElement("div"));
  Object.defineProperties(host, { offsetWidth: { value: 100 }, offsetHeight: { value: 100 } });
  host.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
  const moves: number[] = [];
  const results: boolean[] = [];
  const pad = createDragPad(
    host,
    { down: () => true, move: ({ x }) => moves.push(x), up: (ok) => results.push(ok) },
    { telemetry: createTelemetry({ enabled: false }), addSampler: () => () => {}, wake() {} },
  );
  const scroller = pad.element.firstElementChild!;
  expect(scroller.getAttribute("dir")).toBe("ltr");
  for (const type of ["touchend", "touchcancel"]) {
    const down = new MouseEvent("pointerdown", { clientX: 10 });
    Object.defineProperty(down, "pointerType", { value: "touch" });
    scroller.dispatchEvent(down);
    scroller.scrollLeft -= 20;
    scroller.dispatchEvent(new TouchEvent(type));
  }
  expect(moves).toEqual([30]);
  expect(results).toEqual([true, false]);
  pad.destroy();
});

test("a pull beyond the measured screen restores the full margin through recoil", () => {
  const c = controls(null, true, false);
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(pointer: coarse)" }));
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(260);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(62);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.hasAttribute("data-lg-tabbar")
      ? new DOMRect(0, 0, 260, 62)
      : new DOMRect(4, 4, 80, 54);
  });
  c.render(
    <GlassTabBar value="a">
      <GlassTab value="a" label="Home" icon="H" />
    </GlassTabBar>,
  );
  const bar = get("[data-lg-tabbar]");
  const pad = c.pads.get(bar)!;
  const room = c.options.get(bar)!;
  expect(room.overhangY).toBeLessThan(room.overhang!);
  act(() => {
    pad.down({ x: 40, y: 30 });
    pad.move({ x: 40, y: 500 });
  });
  c.settle();
  expect(c.options.get(bar)?.overhangY).toBe(room.overhangY);
  act(() => pad.move({ x: 40, y: 50000 }));
  c.settle();
  expect(c.options.get(bar)?.overhangY).toBeUndefined();
  act(() => pad.up(false));
  c.settle();
  expect(c.options.get(bar)?.overhangY).toBeUndefined();
  c.unmount();
});
