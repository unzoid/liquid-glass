import { afterEach, expect, test } from "vite-plus/test";
import { createCapture, type CaptureHost } from "../src/capture";
import type { DisplayListPatch, Rect } from "../src/protocol";
import { createTelemetry } from "../src/scene/telemetry";

type GlobalKey =
  | "window"
  | "document"
  | "Element"
  | "HTMLElement"
  | "Node"
  | "Text"
  | "ShadowRoot"
  | "SVGElement"
  | "SVGSVGElement"
  | "HTMLSlotElement"
  | "HTMLImageElement"
  | "HTMLVideoElement"
  | "HTMLCanvasElement"
  | "HTMLInputElement"
  | "HTMLTextAreaElement"
  | "HTMLSelectElement"
  | "HTMLLIElement"
  | "HTMLOListElement"
  | "KeyframeEffect"
  | "MutationObserver"
  | "ResizeObserver"
  | "matchMedia"
  | "getComputedStyle"
  | "requestIdleCallback"
  | "cancelIdleCallback"
  | "innerWidth"
  | "innerHeight"
  | "scrollX"
  | "scrollY"
  | "devicePixelRatio";

const GLOBAL_KEYS: readonly GlobalKey[] = [
  "window",
  "document",
  "Element",
  "HTMLElement",
  "Node",
  "Text",
  "ShadowRoot",
  "SVGElement",
  "SVGSVGElement",
  "HTMLSlotElement",
  "HTMLImageElement",
  "HTMLVideoElement",
  "HTMLCanvasElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "HTMLSelectElement",
  "HTMLLIElement",
  "HTMLOListElement",
  "KeyframeEffect",
  "MutationObserver",
  "ResizeObserver",
  "matchMedia",
  "getComputedStyle",
  "requestIdleCallback",
  "cancelIdleCallback",
  "innerWidth",
  "innerHeight",
  "scrollX",
  "scrollY",
  "devicePixelRatio",
];

const savedDescriptors = new Map<GlobalKey, PropertyDescriptor | undefined>();
for (const key of GLOBAL_KEYS) {
  savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
}

afterEach(() => {
  for (const key of GLOBAL_KEYS) {
    const desc = savedDescriptors.get(key);
    if (desc) Object.defineProperty(globalThis, key, desc);
    else Reflect.deleteProperty(globalThis, key);
  }
});

class FakeNode {
  readonly nodeType: number;
  parentElement: FakeElement | null = null;
  parentNode: FakeNode | null = null;
  readonly childNodes: FakeNode[] = [];
  isConnected = true;

  constructor(nodeType: number) {
    this.nodeType = nodeType;
  }
}

class FakeElement extends FakeNode {
  readonly tagName: string;
  readonly listeners = new Map<string, Set<(event: Event) => void>>();
  readonly attributes = new Map<string, string>();
  shadowRoot: null = null;
  assignedSlot: null = null;
  scrollLeft = 0;
  scrollTop = 0;
  rect: Rect;
  backgroundColor: string;
  bcrCalls = 0;

  constructor(tagName: string, rect: Rect, backgroundColor = "rgba(0, 0, 0, 0)") {
    super(1);
    this.tagName = tagName.toUpperCase();
    this.rect = rect;
    this.backgroundColor = backgroundColor;
  }

  append(...children: FakeElement[]): void {
    for (const child of children) {
      child.parentElement = this;
      child.parentNode = this;
      this.childNodes.push(child);
    }
  }

  contains(other: FakeNode | null): boolean {
    for (let at = other; at; at = at.parentNode) if (at === this) return true;
    return false;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  closest(_selector: string): FakeElement | null {
    return null;
  }

  matches(_selector: string): boolean {
    return false;
  }

  getBoundingClientRect(): DOMRect {
    this.bcrCalls += 1;
    const { x, y, width, height } = this.rect;
    return {
      x,
      y,
      left: x,
      top: y,
      right: x + width,
      bottom: y + height,
      width,
      height,
      toJSON: () => ({}),
    };
  }

  addEventListener(
    type: string,
    handler: (event: Event) => void,
    options?: AddEventListenerOptions,
  ): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(handler);
    options?.signal?.addEventListener("abort", () => set?.delete(handler));
  }

  dispatch(type: string, target: FakeElement): void {
    const handlers = this.listeners.get(type);
    if (!handlers) return;
    const event = {
      target,
      composedPath: () => [target],
    } as unknown as Event;
    for (const handler of Array.from(handlers)) handler(event);
  }
}

class FakeHTMLElement extends FakeElement {}
class FakeText extends FakeNode {
  constructor() {
    super(3);
  }
}
class FakeShadowRoot {}
class FakeSVGElement {}
class FakeSVGSVGElement extends FakeSVGElement {}
class FakeHTMLSlotElement {}
class FakeHTMLImageElement {}
class FakeHTMLVideoElement {}
class FakeHTMLCanvasElement {}
class FakeHTMLInputElement {}
class FakeHTMLTextAreaElement {}
class FakeHTMLSelectElement {}
class FakeHTMLLIElement {}
class FakeHTMLOListElement {}
class FakeKeyframeEffect {}

class FakeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

function fakeStyle(el: FakeElement): CSSStyleDeclaration {
  return {
    display: "block",
    position: "static",
    visibility: "visible",
    contentVisibility: "visible",
    opacity: "1",
    transform: "none",
    scale: "none",
    rotate: "none",
    translate: "none",
    zoom: "1",
    zIndex: "auto",
    filter: "none",
    contain: "none",
    isolation: "auto",
    mixBlendMode: "normal",
    backgroundColor: el.backgroundColor,
    backgroundImage: "none",
    borderTopWidth: "0px",
    borderRightWidth: "0px",
    borderBottomWidth: "0px",
    borderLeftWidth: "0px",
    borderTopLeftRadius: "0px",
    borderTopRightRadius: "0px",
    borderBottomRightRadius: "0px",
    borderBottomLeftRadius: "0px",
    boxShadow: "none",
    overflowX: "visible",
    overflowY: "visible",
    textOverflow: "clip",
    paddingTop: "0px",
    paddingRight: "0px",
    paddingBottom: "0px",
    paddingLeft: "0px",
    textDecorationLine: "none",
    textDecorationColor: "rgba(0, 0, 0, 0)",
    textDecorationThickness: "auto",
    textUnderlineOffset: "auto",
    getPropertyValue: () => "",
  } as unknown as CSSStyleDeclaration;
}

function setupCaptureEnv() {
  const root = new FakeHTMLElement("div", { x: 0, y: 0, width: 1000, height: 800 });
  const docEl = new FakeHTMLElement("html", { x: 0, y: 0, width: 1000, height: 800 });
  docEl.append(root);

  let nextIdleId = 1;
  const idleCallbacks = new Map<number, IdleRequestCallback>();

  Object.assign(globalThis, {
    window: {
      addEventListener() {},
      removeEventListener() {},
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      visualViewport: undefined,
    },
    document: {
      documentElement: docEl,
      body: root,
      fonts: undefined,
      createRange: () => ({ selectNodeContents() {}, getClientRects: () => [] }),
    },
    Node: FakeNode,
    Element: FakeElement,
    HTMLElement: FakeHTMLElement,
    Text: FakeText,
    ShadowRoot: FakeShadowRoot,
    SVGElement: FakeSVGElement,
    SVGSVGElement: FakeSVGSVGElement,
    HTMLSlotElement: FakeHTMLSlotElement,
    HTMLImageElement: FakeHTMLImageElement,
    HTMLVideoElement: FakeHTMLVideoElement,
    HTMLCanvasElement: FakeHTMLCanvasElement,
    HTMLInputElement: FakeHTMLInputElement,
    HTMLTextAreaElement: FakeHTMLTextAreaElement,
    HTMLSelectElement: FakeHTMLSelectElement,
    HTMLLIElement: FakeHTMLLIElement,
    HTMLOListElement: FakeHTMLOListElement,
    KeyframeEffect: FakeKeyframeEffect,
    MutationObserver: FakeObserver,
    ResizeObserver: FakeObserver,
    matchMedia: () => ({ addEventListener() {}, removeEventListener() {} }),
    getComputedStyle: (el: FakeElement) => fakeStyle(el),
    requestIdleCallback: (cb: IdleRequestCallback) => {
      const id = nextIdleId++;
      idleCallbacks.set(id, cb);
      return id;
    },
    cancelIdleCallback: (id: number) => {
      idleCallbacks.delete(id);
    },
    innerWidth: 1000,
    innerHeight: 800,
    scrollX: 0,
    scrollY: 0,
    devicePixelRatio: 1,
  });

  return {
    root,
    runIdle() {
      const pending = [...idleCallbacks.values()];
      idleCallbacks.clear();
      for (const cb of pending) cb({ didTimeout: false, timeRemaining: () => 50 });
    },
  };
}

test("transitionend and animationend avoid sync getBoundingClientRect, unsettle until flush, and capture under-glass elements on flush", () => {
  const env = setupCaptureEnv();
  const underBox = new FakeHTMLElement(
    "div",
    { x: 20, y: 20, width: 80, height: 40 },
    "rgb(10, 20, 30)",
  );
  const offBox = new FakeHTMLElement(
    "div",
    { x: 600, y: 600, width: 80, height: 40 },
    "rgb(40, 50, 60)",
  );
  const surface = new FakeHTMLElement("div", { x: 0, y: 0, width: 140, height: 100 });
  env.root.append(underBox, offBox, surface);

  let rectsLive = false;
  let surfaceRectCalls = 0;
  let frameRequests = 0;
  const patches: DisplayListPatch[] = [];

  const host: CaptureHost = {
    surfaceOf(element) {
      return element === (surface as unknown as Element)
        ? { id: 1, labelsInGlass: false, body: true }
        : null;
    },
    surfaces: () => [surface as unknown as Element],
    surfaceRect(element) {
      surfaceRectCalls += 1;
      if (!rectsLive) return null;
      return element === (surface as unknown as Element) ? surface.rect : null;
    },
    scriptedAnimations: () => [],
    send(patch) {
      patches.push(patch);
    },
    requestFrame() {
      frameRequests += 1;
    },
    telemetry: createTelemetry({ enabled: false }),
  };

  const capture = createCapture(env.root as unknown as HTMLElement, host, {
    backdrop: [0, 0, 0, 1],
  });

  // Initial capture walk.
  rectsLive = true;
  capture.flush();
  rectsLive = false;
  expect(capture.settled()).toBe(true);
  expect(patches.length).toBe(1);

  // Reset counters after initial walk.
  surface.bcrCalls = 0;
  surfaceRectCalls = 0;
  frameRequests = 0;
  patches.length = 0;

  // 1) transitionend on an element under glass while rectsLive === false.
  env.root.dispatch("transitionrun", underBox);
  underBox.backgroundColor = "rgb(200, 10, 10)";
  env.root.dispatch("transitionend", underBox);

  // Zero synchronous surface rect reads or getBoundingClientRect() calls in transitionend.
  expect(surface.bcrCalls).toBe(0);
  expect(surfaceRectCalls).toBe(0);
  expect(frameRequests).toBeGreaterThan(0);
  expect(capture.settled()).toBe(false);

  // Flushing with rectsLive === true uses host.surfaceRect(), captures underBox, and settles.
  rectsLive = true;
  capture.flush();
  rectsLive = false;

  expect(surface.bcrCalls).toBe(0);
  expect(surfaceRectCalls).toBe(1);
  expect(capture.settled()).toBe(true);
  expect(patches.length).toBe(1);
  expect(patches[0].upsert.length).toBe(1);

  // 2) animationend on an off-glass element: zero sync BCR, unsettled until flush, skipped on flush.
  surface.bcrCalls = 0;
  surfaceRectCalls = 0;
  patches.length = 0;

  env.root.dispatch("animationstart", offBox);
  offBox.backgroundColor = "rgb(90, 90, 90)";
  env.root.dispatch("animationend", offBox);

  expect(surface.bcrCalls).toBe(0);
  expect(surfaceRectCalls).toBe(0);
  expect(capture.settled()).toBe(false);

  rectsLive = true;
  capture.flush();
  rectsLive = false;

  expect(surface.bcrCalls).toBe(0);
  expect(surfaceRectCalls).toBe(1);
  expect(capture.settled()).toBe(true);
  expect(patches.length).toBe(0);

  // 3) animationend on an element under glass is also captured on flush without BCR on the surface.
  surface.bcrCalls = 0;
  surfaceRectCalls = 0;
  patches.length = 0;

  env.root.dispatch("animationstart", underBox);
  underBox.backgroundColor = "rgb(10, 200, 10)";
  env.root.dispatch("animationend", underBox);

  expect(surface.bcrCalls).toBe(0);
  expect(surfaceRectCalls).toBe(0);
  expect(capture.settled()).toBe(false);

  rectsLive = true;
  capture.flush();
  rectsLive = false;

  expect(surface.bcrCalls).toBe(0);
  expect(surfaceRectCalls).toBe(1);
  expect(capture.settled()).toBe(true);
  expect(patches.length).toBe(1);
  expect(patches[0].upsert.length).toBe(1);

  // 4) idle() running before flush() also clears endedPending so settled() becomes true.
  env.root.dispatch("transitionrun", offBox);
  offBox.backgroundColor = "rgb(120, 120, 120)";
  env.root.dispatch("transitionend", offBox);
  expect(capture.settled()).toBe(false);
  env.runIdle();
  expect(capture.settled()).toBe(true);

  capture.destroy();
});

test("glassRects skips surfaces whose host.surfaceRect returns a zero-size rect without calling getBoundingClientRect", () => {
  const env = setupCaptureEnv();
  const visibleSurface = new FakeHTMLElement("div", { x: 0, y: 0, width: 120, height: 80 });
  // Simulate a hidden surface (e.g. visibility: hidden on an inactive tab) whose DOM rect is non-zero.
  const hiddenSurface = new FakeHTMLElement("div", { x: 300, y: 300, width: 120, height: 80 });
  const boxUnderHidden = new FakeHTMLElement(
    "div",
    { x: 310, y: 310, width: 60, height: 40 },
    "rgb(20, 30, 40)",
  );
  const boxUnderVisible = new FakeHTMLElement(
    "div",
    { x: 10, y: 10, width: 60, height: 40 },
    "rgb(50, 60, 70)",
  );
  env.root.append(visibleSurface, hiddenSurface, boxUnderHidden, boxUnderVisible);

  const HIDDEN_RECT: Rect = { x: 0, y: 0, width: 0, height: 0 };
  const patches: DisplayListPatch[] = [];

  const host: CaptureHost = {
    surfaceOf(element) {
      if (element === (visibleSurface as unknown as Element))
        return { id: 1, labelsInGlass: false, body: true };
      if (element === (hiddenSurface as unknown as Element))
        return { id: 2, labelsInGlass: false, body: true };
      return null;
    },
    surfaces: () => [visibleSurface as unknown as Element, hiddenSurface as unknown as Element],
    surfaceRect(element) {
      if (element === (visibleSurface as unknown as Element)) return visibleSurface.rect;
      if (element === (hiddenSurface as unknown as Element)) return HIDDEN_RECT;
      return null;
    },
    scriptedAnimations: () => [],
    send(patch) {
      patches.push(patch);
    },
    requestFrame() {},
    telemetry: createTelemetry({ enabled: false }),
  };

  const capture = createCapture(env.root as unknown as HTMLElement, host, {
    backdrop: [0, 0, 0, 1],
  });

  // Initial walk.
  capture.flush();
  expect(capture.settled()).toBe(true);
  visibleSurface.bcrCalls = 0;
  hiddenSurface.bcrCalls = 0;
  patches.length = 0;

  // Element behind the hidden surface is not captured on flush and triggers zero BCR calls.
  env.root.dispatch("transitionrun", boxUnderHidden);
  boxUnderHidden.backgroundColor = "rgb(200, 200, 0)";
  env.root.dispatch("transitionend", boxUnderHidden);
  capture.flush();

  expect(hiddenSurface.bcrCalls).toBe(0);
  expect(visibleSurface.bcrCalls).toBe(0);
  expect(patches.length).toBe(0);
  expect(capture.settled()).toBe(true);

  // Element behind the visible surface is captured on flush, still with zero BCR calls on surfaces.
  env.root.dispatch("transitionrun", boxUnderVisible);
  boxUnderVisible.backgroundColor = "rgb(0, 200, 200)";
  env.root.dispatch("transitionend", boxUnderVisible);
  capture.flush();

  expect(hiddenSurface.bcrCalls).toBe(0);
  expect(visibleSurface.bcrCalls).toBe(0);
  expect(patches.length).toBe(1);
  expect(patches[0].upsert.length).toBe(1);

  capture.destroy();
});

test("a surface's own content is recaptured on flush only for glass painted after that surface", () => {
  const env = setupCaptureEnv();
  // A menu's trigger, and the popup that opened from it over the trigger's corner.
  const trigger = new FakeHTMLElement("div", { x: 0, y: 0, width: 120, height: 40 });
  const popup = new FakeHTMLElement("div", { x: 0, y: 48, width: 200, height: 160 });
  const item = new FakeHTMLElement(
    "div",
    { x: 10, y: 56, width: 180, height: 32 },
    "rgb(20, 30, 40)",
  );
  popup.append(item);
  // Glass that may come to paint over the popup.
  const above = new FakeHTMLElement("div", { x: 600, y: 600, width: 100, height: 40 });
  env.root.append(trigger, popup, above);

  const ranks = new Map<FakeElement, number | undefined>([
    [trigger, 1],
    [popup, 2],
    [above, 3],
  ]);
  const ids = new Map<FakeElement, number>([
    [trigger, 1],
    [popup, 2],
    [above, 3],
  ]);
  const patches: DisplayListPatch[] = [];
  const host: CaptureHost = {
    surfaceOf(element) {
      const fake = element as unknown as FakeElement;
      const id = ids.get(fake);
      return id ? { id, labelsInGlass: false, body: true, rank: ranks.get(fake) } : null;
    },
    surfaces: () => [...ids.keys()] as unknown as Element[],
    surfaceRect: (element) => (element as unknown as FakeElement).rect,
    scriptedAnimations: () => [],
    send(patch) {
      patches.push(patch);
    },
    requestFrame() {},
    telemetry: createTelemetry({ enabled: false }),
  };
  const capture = createCapture(env.root as unknown as HTMLElement, host, {
    backdrop: [0, 0, 0, 1],
  });
  capture.flush();
  patches.length = 0;
  const restyle = (color: string) => {
    env.root.dispatch("transitionrun", item);
    item.backgroundColor = color;
    env.root.dispatch("transitionend", item);
    capture.flush();
  };

  // The trigger is under the popup in paint order: the popup's items are no backdrop of it.
  restyle("rgb(200, 0, 0)");
  expect(patches).toHaveLength(0);

  // A higher surface can reflect the item across a 48 px gap during motion.
  above.rect = { x: 0, y: 136, width: 100, height: 40 };
  restyle("rgb(150, 0, 100)");
  expect(patches).toHaveLength(1);
  patches.length = 0;

  // Glass painted after the popup, over its items, sees them: captured at once.
  above.rect = { x: 0, y: 60, width: 100, height: 40 };
  restyle("rgb(0, 200, 0)");
  expect(patches).toHaveLength(1);
  above.rect = { x: 600, y: 600, width: 100, height: 40 };
  patches.length = 0;

  // Where paint order isn't known, any glass over them still counts.
  ranks.set(popup, undefined);
  restyle("rgb(0, 0, 200)");
  expect(patches).toHaveLength(1);
  capture.destroy();
});

test("idle-time capture of content no glass shows waits while the scene animates, up to a second", () => {
  const env = setupCaptureEnv();
  const surface = new FakeHTMLElement("div", { x: 0, y: 0, width: 100, height: 40 });
  const offBox = new FakeHTMLElement(
    "div",
    {
      x: 600,
      y: 600,
      width: 80,
      height: 40,
    },
    "rgb(255, 0, 0)",
  );
  env.root.append(surface, offBox);
  let busy = true;
  let clock = 1000;
  const realNow = Object.getOwnPropertyDescriptor(performance, "now");
  Object.defineProperty(performance, "now", { value: () => clock, configurable: true });
  const patches: DisplayListPatch[] = [];
  const host: CaptureHost = {
    surfaceOf: (element) =>
      element === (surface as unknown as Element)
        ? { id: 1, labelsInGlass: false, body: true }
        : null,
    surfaces: () => [surface as unknown as Element],
    surfaceRect: () => surface.rect,
    scriptedAnimations: () => [],
    send(patch) {
      patches.push(patch);
    },
    requestFrame() {},
    busy: () => busy,
    telemetry: createTelemetry({ enabled: false }),
  };
  try {
    const capture = createCapture(env.root as unknown as HTMLElement, host, {
      backdrop: [0, 0, 0, 1],
    });
    // The first capture runs in idle time even while the scene animates.
    env.runIdle();
    expect(patches).toHaveLength(1);
    patches.length = 0;

    const restyle = (color: string) => {
      env.root.dispatch("transitionrun", offBox);
      offBox.backgroundColor = color;
      env.root.dispatch("transitionend", offBox);
    };
    restyle("rgb(0, 0, 255)");
    capture.flush();
    // Not under glass: left for idle time, which waits for the motion.
    expect(patches).toHaveLength(0);
    clock += 100;
    env.runIdle();
    expect(patches).toHaveLength(0);
    busy = false;
    clock += 16;
    env.runIdle();
    expect(patches).toHaveLength(1);
    patches.length = 0;

    // Motion that doesn't end holds it back for a second at most.
    busy = true;
    restyle("rgb(0, 128, 0)");
    env.runIdle();
    clock += 900;
    env.runIdle();
    expect(patches).toHaveLength(0);
    clock += 200;
    env.runIdle();
    expect(patches).toHaveLength(1);
    capture.destroy();
  } finally {
    if (realNow) Object.defineProperty(performance, "now", realNow);
    else Reflect.deleteProperty(performance, "now");
  }
});
