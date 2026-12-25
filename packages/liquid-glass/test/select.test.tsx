// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, expect, test } from "vite-plus/test";
import { SceneContext, type SceneContextValue } from "../src/react/hooks";
import type { GlassScene, GlassSurfaceHandle } from "../src/scene/scene";
import { injectStyles } from "../src/scene/styles";
import { createTelemetry } from "../src/scene/telemetry";
import {
  GlassSelect,
  GlassSelectGroup,
  GlassSelectLabel,
  GlassSelectOption,
  GlassSelectPopup,
  GlassSelectSeparator,
  GlassSelectTrigger,
  type GlassSelectProps,
} from "../src/react/select";

beforeAll(() => {
  Object.assign(globalThis, {
    IS_REACT_ACT_ENVIRONMENT: true,
    // Reduced motion: the panel opens and closes at once.
    matchMedia: () => ({ matches: true }),
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  });
  Object.assign(Element.prototype, { getAnimations: () => [] });
});

let root: ReturnType<typeof createRoot> | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.replaceChildren();
});

function Fruits(props: GlassSelectProps) {
  return (
    <GlassSelect placeholder="Select a fruit" {...props}>
      <GlassSelectTrigger aria-label="Fruit" />
      <GlassSelectPopup>
        <GlassSelectGroup>
          <GlassSelectLabel>Fruits</GlassSelectLabel>
          <GlassSelectOption value="apple">Apple</GlassSelectOption>
          <GlassSelectOption value="banana">Banana</GlassSelectOption>
          <GlassSelectOption value="blueberry" disabled>
            Blueberry
          </GlassSelectOption>
          <GlassSelectOption value="grapes">Grapes</GlassSelectOption>
        </GlassSelectGroup>
        <GlassSelectSeparator />
        <GlassSelectOption value="pineapple">Pineapple</GlassSelectOption>
      </GlassSelectPopup>
    </GlassSelect>
  );
}

function mount(element: React.ReactNode) {
  const host = document.body.appendChild(document.createElement("form"));
  root = createRoot(host);
  act(() => root!.render(element));
  return host;
}

const trigger = () => document.querySelector<HTMLButtonElement>("[data-lg-select-trigger]")!;
const shown = () => trigger().querySelector("[data-lg-select-value]")!.textContent;
const listbox = () => document.querySelector<HTMLElement>('[role="listbox"]');
const option = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (row) => row.textContent === name,
  )!;
const focused = () => document.activeElement?.textContent;
const key = (name: string) =>
  act(() => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }),
    );
  });
const click = (element: HTMLElement) => act(() => element.click());

test("the trigger shows the placeholder, or the chosen option's label before the options ever open", () => {
  mount(<Fruits />);
  expect(shown()).toBe("Select a fruit");
  expect(trigger().hasAttribute("data-placeholder")).toBe(true);
  expect(listbox()).toBeNull();
  act(() => root!.unmount());
  mount(<Fruits defaultValue="grapes" />);
  expect(listbox()).toBeNull();
  expect(shown()).toBe("Grapes");
  expect(trigger().hasAttribute("data-placeholder")).toBe(false);
  expect(trigger().getAttribute("role")).toBe("combobox");
  expect(trigger().getAttribute("aria-haspopup")).toBe("listbox");
  expect(trigger().getAttribute("aria-expanded")).toBe("false");
});

test("choosing an option sets the value, marks it, closes and returns focus to the trigger", () => {
  const chosen: string[] = [];
  const form = mount(<Fruits name="fruit" onValueChange={(value) => chosen.push(value)} />);
  const input = () => form.querySelector<HTMLInputElement>('input[type="hidden"]')!;
  expect(input().name).toBe("fruit");
  expect(input().value).toBe("");
  click(trigger());
  expect(trigger().getAttribute("aria-expanded")).toBe("true");
  expect(trigger().getAttribute("aria-controls")).toBe(listbox()!.id);
  expect(listbox()!.getAttribute("aria-labelledby")).toBe(trigger().id);
  // Nothing chosen yet: it opens on the first option.
  expect(focused()).toBe("Apple");
  const group = document.querySelector('[role="group"]')!;
  expect(document.getElementById(group.getAttribute("aria-labelledby")!)?.textContent).toBe(
    "Fruits",
  );
  click(option("Banana"));
  expect(chosen).toEqual(["banana"]);
  expect(shown()).toBe("Banana");
  expect(input().value).toBe("banana");
  expect(trigger().getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(trigger());
  // Open again: on the chosen option, the only one marked and checked.
  click(trigger());
  expect(focused()).toBe("Banana");
  expect(option("Banana").getAttribute("aria-selected")).toBe("true");
  expect(option("Apple").getAttribute("aria-selected")).toBe("false");
  expect(option("Banana").querySelector("[data-lg-select-check] path")).not.toBeNull();
  expect(option("Apple").querySelector("[data-lg-select-check] path")).toBeNull();
});

test("a disabled option can't be chosen or reached by the keyboard", () => {
  const chosen: string[] = [];
  mount(<Fruits defaultValue="banana" onValueChange={(value) => chosen.push(value)} />);
  trigger().focus();
  key("ArrowDown");
  expect(focused()).toBe("Banana");
  expect(option("Blueberry").getAttribute("aria-disabled")).toBe("true");
  click(option("Blueberry"));
  expect(chosen).toEqual([]);
  expect(listbox()).not.toBeNull();
  key("ArrowDown");
  expect(focused()).toBe("Grapes");
  key("ArrowUp");
  expect(focused()).toBe("Banana");
});

test("the keyboard moves through the options, finds them by typing, and chooses with Enter or Space", () => {
  const chosen: string[] = [];
  mount(<Fruits onValueChange={(value) => chosen.push(value)} />);
  trigger().focus();
  key("ArrowUp");
  expect(focused()).toBe("Apple");
  key("End");
  expect(focused()).toBe("Pineapple");
  key("Home");
  expect(focused()).toBe("Apple");
  key("g");
  expect(focused()).toBe("Grapes");
  // Letters typed in quick succession add up to one search.
  key("r");
  expect(focused()).toBe("Grapes");
  key("End");
  expect(focused()).toBe("Pineapple");
  key("Enter");
  expect(chosen).toEqual(["pineapple"]);
  expect(listbox()?.getAttribute("inert")).not.toBe(null);
  expect(document.activeElement).toBe(trigger());
  key("ArrowDown");
  expect(focused()).toBe("Pineapple");
  key("ArrowUp");
  key(" ");
  expect(chosen).toEqual(["pineapple", "grapes"]);
  expect(shown()).toBe("Grapes");
});

test("Escape and a press outside close it without choosing", () => {
  const chosen: string[] = [];
  mount(<Fruits defaultValue="apple" onValueChange={(value) => chosen.push(value)} />);
  click(trigger());
  key("ArrowDown");
  key("Escape");
  expect(trigger().getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(trigger());
  click(trigger());
  expect(trigger().getAttribute("aria-expanded")).toBe("true");
  act(() => {
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  });
  expect(trigger().getAttribute("aria-expanded")).toBe("false");
  expect(chosen).toEqual([]);
  expect(shown()).toBe("Apple");
});

test("a touch outside closes it and does nothing else, a mouse click still lands", () => {
  let clicks = 0;
  mount(
    <>
      <button type="button" id="behind" onClick={() => clicks++} />
      <Fruits defaultValue="apple" onValueChange={() => {}} />
    </>,
  );
  const behind = document.querySelector<HTMLElement>("#behind")!;
  const tap = (pointerType: string) =>
    act(() => {
      for (const type of ["pointerdown", "pointerup"])
        behind.dispatchEvent(
          Object.assign(new Event(type, { bubbles: true, cancelable: true }), { pointerType }),
        );
      behind.click();
    });
  click(trigger());
  tap("touch");
  expect(trigger().getAttribute("aria-expanded")).toBe("false");
  expect(clicks).toBe(0);
  tap("touch");
  expect(clicks).toBe(1);
  click(trigger());
  tap("mouse");
  expect(trigger().getAttribute("aria-expanded")).toBe("false");
  expect(clicks).toBe(2);
});

test("a controlled select shows what its owner chose", () => {
  function Owner() {
    const [value, setValue] = useState<string | null>("apple");
    const [log, setLog] = useState<string[]>([]);
    return (
      <>
        <Fruits
          value={value}
          onValueChange={(next) => {
            setLog((all) => [...all, next]);
            if (next !== "grapes") setValue(next);
          }}
        />
        <output>{log.join(",")}</output>
        <button type="button" data-clear="" onClick={() => setValue(null)}>
          Clear
        </button>
      </>
    );
  }
  mount(<Owner />);
  expect(shown()).toBe("Apple");
  click(trigger());
  click(option("Banana"));
  expect(shown()).toBe("Banana");
  // The owner refuses grapes: the trigger keeps showing its value.
  click(trigger());
  click(option("Grapes"));
  expect(shown()).toBe("Banana");
  expect(document.querySelector("output")!.textContent).toBe("banana,grapes");
  click(document.querySelector<HTMLElement>("[data-clear]")!);
  expect(shown()).toBe("Select a fruit");
});

test("open can be controlled", () => {
  const changes: boolean[] = [];
  mount(<Fruits open onOpenChange={(open) => changes.push(open)} />);
  expect(listbox()).not.toBeNull();
  act(() => {
    option("Apple").focus();
  });
  key("Escape");
  expect(changes).toEqual([false]);
  expect(listbox()).not.toBeNull();
});

test("icons appear in both options and the trigger, and descriptions stay in the list", () => {
  mount(
    <GlassSelect defaultValue="bar" placeholder="Chart type">
      <GlassSelectTrigger aria-label="Chart" icon={<svg data-placeholder-icon="" />} />
      <GlassSelectPopup>
        <GlassSelectOption
          value="line"
          icon={<svg data-icon="line" />}
          description="Trends over time"
        >
          Line
        </GlassSelectOption>
        <GlassSelectOption
          value="bar"
          icon={<svg data-icon="bar" />}
          description="Compare categories"
        >
          Bar
        </GlassSelectOption>
      </GlassSelectPopup>
    </GlassSelect>,
  );
  // Before opening, trigger shows the chosen option's label and icon, without its description.
  expect(shown()).toBe("Bar");
  expect(trigger().querySelector('[data-icon="bar"]')).not.toBeNull();
  click(trigger());
  const lineOpt = [...document.querySelectorAll<HTMLElement>('[role="option"]')][0];
  expect(lineOpt?.querySelector('[data-icon="line"]')).not.toBeNull();
  expect(lineOpt?.querySelector("[data-lg-menu-subtitle]")?.textContent).toBe("Trends over time");
  click(lineOpt);
  expect(shown()).toBe("Line");
  expect(trigger().querySelector('[data-icon="line"]')).not.toBeNull();
});

test("invalid, disabled, size, required, and alignItemWithTrigger attributes wire correctly", () => {
  const form = mount(
    <GlassSelect
      placeholder="Select a fruit"
      invalid
      required
      disabled
      name="fruit"
      autoComplete="off"
    >
      <GlassSelectTrigger aria-label="Fruit" size="sm" />
      <GlassSelectPopup alignItemWithTrigger={false}>
        <GlassSelectOption value="apple">Apple</GlassSelectOption>
      </GlassSelectPopup>
    </GlassSelect>,
  );
  const input = form.querySelector<HTMLInputElement>('input[type="hidden"]')!;
  expect(trigger().disabled).toBe(true);
  expect(trigger().getAttribute("aria-invalid")).toBe("true");
  expect(trigger().hasAttribute("data-invalid")).toBe(true);
  expect(trigger().getAttribute("aria-required")).toBe("true");
  expect(trigger().getAttribute("data-size")).toBe("sm");
  expect(input.disabled).toBe(true);
  expect(input.required).toBe(true);
  expect(input.autocomplete).toBe("off");
  click(trigger());
  expect(listbox()).toBeNull();

  // Trigger-level aria-invalid and alignItemWithTrigger=false on an enabled select.
  act(() => root!.unmount());
  mount(
    <GlassSelect placeholder="Select a fruit">
      <GlassSelectTrigger aria-label="Fruit" aria-invalid="true" />
      <GlassSelectPopup alignItemWithTrigger={false}>
        <GlassSelectOption value="apple">Apple</GlassSelectOption>
      </GlassSelectPopup>
    </GlassSelect>,
  );
  expect(trigger().hasAttribute("data-invalid")).toBe(true);
  click(trigger());
  expect(listbox()?.getAttribute("data-align-trigger")).toBe("false");
  expect(trigger().hasAttribute("data-lg-hidden")).toBe(false);
});

test("invalid select hides the trigger ring while morphed and matches proxy radius", () => {
  injectStyles(document);
  const styleText = document.querySelector("[data-lg-styles]")?.textContent ?? "";
  expect(styleText).toContain(
    "[data-lg-button]:where([data-lg-hidden][data-lg-face-proxied]){opacity:0}",
  );
  expect(styleText).toContain("[data-lg-select-trigger]:where(:not([data-lg-menu-face-proxy]))");

  const fakeSurface = (element: HTMLElement): GlassSurfaceHandle => ({
    id: 1,
    element,
    size: { width: 180, height: 36 },
    radii: [18, 18, 18, 18],
    smoothing: 1,
    tone: "light",
    onTone: () => () => {},
    setShapes() {},
    update() {},
    remove() {},
  });
  const fakeScene: GlassScene = {
    root: document.body,
    telemetry: createTelemetry({ enabled: false }),
    material: "regular",
    appearance: "light",
    reducedMotion: true,
    controllers: false,
    error: null,
    layoutChanged: false,
    addSurface: (el) => fakeSurface(el),
    surfaceOf: () => null,
    frameOf: () => ({ next: 0, shown: 0 }),
    glide() {},
    animate: () => () => {},
    addSource: () => () => {},
    requestFrame() {},
    invalidate() {},
    drawn: () => Promise.resolve(),
    configure() {},
    createDragPad: () => null,
    destroy() {},
  };
  const sceneCtx: SceneContextValue = {
    scene: fakeScene,
    engine: null,
    fallback: null,
    root: document.body,
  };

  mount(
    <SceneContext value={sceneCtx}>
      <GlassSelect invalid defaultValue="apple">
        <GlassSelectTrigger aria-label="Fruit" style={{ borderRadius: "999px" }} />
        <GlassSelectPopup>
          <GlassSelectOption value="apple">Apple</GlassSelectOption>
          <GlassSelectOption value="banana">Banana</GlassSelectOption>
        </GlassSelectPopup>
      </GlassSelect>
    </SceneContext>,
  );

  click(trigger());
  const proxy = document.querySelector<HTMLElement>("[data-lg-menu-face-proxy]");
  expect(proxy).not.toBeNull();
  expect(proxy!.style.borderRadius).toBe("999px");
  expect(proxy!.hasAttribute("data-invalid")).toBe(true);
  expect(proxy!.style.getPropertyValue("--_lg-ring")).toBe("0");
  expect(trigger().hasAttribute("data-lg-hidden")).toBe(true);
  expect(trigger().hasAttribute("data-lg-face-proxied")).toBe(true);

  click(option("Banana"));
  expect(trigger().hasAttribute("data-lg-hidden")).toBe(false);
  expect(trigger().hasAttribute("data-lg-face-proxied")).toBe(false);
  expect(document.querySelector("[data-lg-menu-face-proxy]")).toBeNull();
});
