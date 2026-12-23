import { useInsertionEffect, useMemo, useRef, useState } from "react";
import type { ComponentPropsWithRef } from "react";
import type { TintAmount } from "../core/material";
import type { Appearance, MaterialKind } from "../protocol";
import type { GlassScene as Scene } from "../scene/scene";
import { injectStyles } from "../scene/styles";
import { SceneContext, useIsomorphicLayoutEffect, useMergedRef } from "./hooks";
import type { Engine, SceneContextValue } from "./hooks";

export interface GlassSceneProps extends ComponentPropsWithRef<"div"> {
  /** Capture a wider ancestor for overlays that render in a portal, such as document.body. */
  captureRoot?: HTMLElement;
  /**
   * Capture the scene's closest ancestor matching this selector (its scroller, say), found when
   * the scene mounts: unlike `captureRoot` it needs no render that has already found the element.
   * `captureRoot` wins when both are given.
   */
  captureClosest?: string;
  /** Default material for surfaces. Default: "regular". */
  material?: MaterialKind;
  /** Default: follows `prefers-color-scheme`. */
  appearance?: Appearance | "auto";
  /**
   * How tinted regular glass is: "clear", "tinted",
   * or 0 (clear) to 1 (tinted). Default: "default" (0.5). The clear material doesn't take it.
   */
  tintAmount?: TintAmount;
  /** CSS color drawn where the page is transparent. Default: the first opaque background up the tree. */
  backdrop?: string;
  /** Count frames and timings for `useGlassTelemetry`. Default: false. */
  telemetry?: boolean;
  /**
   * Adapt glass to what is behind it (small regular glass flips light/dark, clear glass dims
   * bright content, labels follow `data-lg-tone`). Default: true.
   */
  adaptive?: boolean;
  /** Highlights that follow the pointer (or device tilt) on every surface. Default: false. */
  specular?: boolean;
}

// One request per page, shared by every scene; a failed load is retried by the next scene.
let engineRequest: Promise<Engine> | null = null;
/** The engine once it has loaded: a scene mounting after that is created in the same commit. */
let loadedEngine: Engine | null = null;
const loadEngine = (): Promise<Engine> =>
  (engineRequest ??= Promise.all([
    import("./engine"),
    // The scene loads the renderer and the capture once it's created. Asking for all three now
    // loads them at once, and the renderer's worker starts on its GL context and shaders as soon
    // as its code is here, before any scene needs it.
    import("../render/client").then((render) => {
      render.warmRenderWorker();
      return render;
    }),
    import("../capture"),
  ]).then(
    ([engine, render, captureModule]) => {
      engine.primeEngineModules(render.createRenderClient, captureModule.createCapture);
      return (loadedEngine = engine);
    },
    (error: unknown) => {
      engineRequest = null;
      throw error;
    },
  ));

/**
 * Starts loading the engine and warming a renderer now, ahead of the next `<GlassScene>`, so
 * glass is drawn sooner after it mounts. Call it as early as the app starts, and again ahead of a
 * scene that mounts later (a popover's, when the pointer reaches its trigger): every scene has a
 * renderer of its own, and the one warmed here is taken by the next scene to mount.
 */
export const preloadGlassEngine = (): void => {
  if (typeof window === "undefined") return;
  // The initial load already warms a worker. A scene can adopt it before this promise
  // resolves, in which case warming twice would compile a second, unused GL context.
  const warm = loadedEngine
    ? import("../render/client").then((render) => render.warmRenderWorker())
    : loadEngine();
  warm.catch(() => {
    // The scene loads it again when it mounts, and reports what fails.
  });
};

type SceneOptions = Parameters<Scene["configure"]>[0];

/** Whether configuring a scene made with `a` to `b` would change nothing. */
export function sameSceneOptions(a: SceneOptions, b: SceneOptions): boolean {
  return (
    Object.is(a.material, b.material) &&
    Object.is(a.appearance, b.appearance) &&
    Object.is(a.tintAmount, b.tintAmount) &&
    Object.is(a.backdrop, b.backdrop) &&
    Object.is(a.telemetry, b.telemetry) &&
    Object.is(a.adaptive, b.adaptive) &&
    Object.is(a.specular, b.specular)
  );
}

/**
 * The root of an app with glass. Its children are the content glass refracts; glass surfaces
 * anywhere inside it are drawn by one renderer. The engine (scene, capture, renderer, motion)
 * loads when the first scene mounts; until then components render as plain DOM and
 * `useGlassScene()` returns null.
 */
export function GlassScene({
  captureRoot,
  captureClosest,
  material = "regular",
  appearance = "auto",
  tintAmount = "default",
  backdrop,
  telemetry = false,
  adaptive = true,
  specular = false,
  children,
  ref,
  ...props
}: GlassSceneProps) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [loaded, setLoaded] = useState<{ scene: Scene; engine: Engine } | null>(null);
  const mergedRef = useMergedRef<HTMLDivElement>(setRoot, ref);
  const options = { material, appearance, tintAmount, backdrop, telemetry, adaptive, specular };
  const latest = useRef(options);
  useIsomorphicLayoutEffect(() => {
    latest.current = options;
  });
  // The scene just made, with the options it was made with: the configure that follows its
  // first render is skipped when nothing changed in between.
  const fresh = useRef<{ scene: Scene; options: typeof options } | null>(null);

  // The components' CSS goes in before anything is laid out, so they have their size and look
  // on the first paint, long before the engine arrives.
  useInsertionEffect(() => injectStyles(), []);

  useIsomorphicLayoutEffect(() => {
    if (!root) return;
    let created: Scene | null = null;
    let live = true;
    // Created with the options of the latest render; later changes go through `configure`.
    const create = (engine: Engine) => {
      const closest = captureClosest ? root.closest<HTMLElement>(captureClosest) : null;
      const currentOptions = latest.current;
      created = engine.createGlassScene({ root: captureRoot ?? closest ?? root, ...currentOptions });
      fresh.current = { scene: created, options: currentOptions };
      setLoaded({ scene: created, engine });
    };
    // Loaded already: the scene and its surfaces come in this commit, before the first paint.
    if (loadedEngine) create(loadedEngine);
    else
      loadEngine().then(
        (engine) => {
          if (live) create(engine);
        },
        (error: unknown) => {
          if (!live) return;
          console.error("liquid-glass: the engine failed to load", error);
        },
      );
    return () => {
      live = false;
      created?.destroy();
      setLoaded(null);
    };
  }, [root, captureRoot, captureClosest]);

  const scene = loaded?.scene ?? null;
  useIsomorphicLayoutEffect(() => {
    if (!scene) return;
    const made = fresh.current;
    fresh.current = null;
    const next = { material, appearance, tintAmount, backdrop, telemetry, adaptive, specular };
    if (made?.scene === scene && sameSceneOptions(made.options, next)) return;
    scene.configure(next);
  }, [scene, material, appearance, tintAmount, backdrop, telemetry, adaptive, specular]);

  const fallbackAppearance: Appearance | null = scene
    ? null
    : appearance === "auto"
      ? typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light"
      : appearance;
  const context = useMemo<SceneContextValue>(
    () => ({ scene, engine: loaded?.engine ?? null, fallback: fallbackAppearance, root }),
    [scene, loaded, fallbackAppearance, root],
  );

  return (
    <div {...props} ref={mergedRef} data-lg-scene="">
      <SceneContext value={context}>{children}</SceneContext>
    </div>
  );
}
