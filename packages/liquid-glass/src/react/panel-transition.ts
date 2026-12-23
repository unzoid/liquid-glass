import { useRef, type RefObject } from "react";
import { glideStyle, useGlassScene, useIsomorphicLayoutEffect } from "./hooks";
import type { PanelGeometry } from "./panel-morph";
import { useGlassTransition } from "./transition";

type ElementRef = RefObject<HTMLElement | null>;

const contentFrame = (v: number) => ({ opacity: Math.max(0, Math.min(1, (v - 0.3) * 2)) });

/** Standard popovers scale as a unit. Only the CSS fallback scales a replacement. */
export function usePanelTransition({
  enabled,
  open,
  panel,
  inner,
  trigger,
  geometry,
  replace,
  onClosed,
}: {
  enabled: boolean;
  open: boolean;
  panel: ElementRef;
  inner: ElementRef;
  trigger: ElementRef;
  geometry: RefObject<PanelGeometry | null>;
  replace: boolean;
  onClosed: () => void;
}) {
  const scene = useGlassScene();
  const applied = useRef<{
    innerOpacity: string | null;
    nodeTransform: string | null;
    nodeOpacity: string | null;
    sourceHidden: boolean | null;
    sourceOpacity: string | null;
  }>({
    innerOpacity: null,
    nodeTransform: null,
    nodeOpacity: null,
    sourceHidden: null,
    sourceOpacity: null,
  });
  useIsomorphicLayoutEffect(() => {
    applied.current.innerOpacity = null;
    applied.current.nodeTransform = null;
    applied.current.nodeOpacity = null;
    applied.current.sourceHidden = null;
    applied.current.sourceOpacity = null;
  }, [enabled, open, replace]);
  useIsomorphicLayoutEffect(() => {
    const source = trigger.current;
    if (!source || !enabled || !replace) return;
    source.setAttribute("data-lg-popover-source", "");
    return () => {
      source.removeAttribute("data-lg-hidden");
      source.removeAttribute("data-lg-popover-source");
      source.style.removeProperty("--_lg-source-opacity");
      scene?.requestFrame();
    };
  }, [enabled, replace, trigger, scene]);

  const alpha = (v: number) => Math.min(1, Math.max(0, v * (replace ? 5 : 2)));
  const panelFrame = (v: number) => {
    const at = geometry.current;
    const scale = (from: number) => Math.max(0.01, from + (1 - from) * v);
    if (!replace || !at) return { transform: `scale(${scale(0.16)})`, opacity: alpha(v) };
    const { button, panel: box } = at;
    const sx = scale(button.width / (box.width || 1));
    const sy = scale(button.height / (box.height || 1));
    return {
      transform: `translate(${button.x * (1 - v)}px,${button.y * (1 - v)}px) scale(${sx},${sy})`,
      opacity: alpha(v),
    };
  };

  useGlassTransition(
    open,
    false,
    (v) => {
      const node = panel.current;
      if (!node) return;
      const last = applied.current;
      const { transform, opacity } = panelFrame(v);
      if (inner.current) {
        const nextInnerOpacity = String(contentFrame(v).opacity);
        if (nextInnerOpacity !== last.innerOpacity) {
          last.innerOpacity = nextInnerOpacity;
          glideStyle(scene, inner.current, { opacity: nextInnerOpacity });
        }
      }
      const nextNodeTransform = v === 1 ? "" : transform;
      const nextNodeOpacity = String(opacity);
      if (nextNodeTransform !== last.nodeTransform || nextNodeOpacity !== last.nodeOpacity) {
        last.nodeTransform = nextNodeTransform;
        last.nodeOpacity = nextNodeOpacity;
        glideStyle(scene, node, { transform: nextNodeTransform, opacity: nextNodeOpacity });
      }
      const source = trigger.current;
      if (replace && source) {
        const hidden = opacity === 1;
        if (hidden !== last.sourceHidden) {
          last.sourceHidden = hidden;
          source.toggleAttribute("data-lg-hidden", hidden);
        }
        const nextSourceOpacity = String(1 - opacity);
        if (nextSourceOpacity !== last.sourceOpacity) {
          last.sourceOpacity = nextSourceOpacity;
          source.style.setProperty("--_lg-source-opacity", nextSourceOpacity);
        }
      }
    },
    {
      enabled,
      openResponse: replace ? 0.36 : 0.38,
      openDamping: replace ? 0.74 : 0.82,
      panelTracks: () => {
        if (!panel.current || !inner.current) return [];
        return [
          { element: panel.current, frame: panelFrame },
          { element: inner.current, frame: contentFrame },
        ];
      },
      onRest: () => {
        if (!open) onClosed();
      },
    },
  );
}
