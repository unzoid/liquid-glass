import { ActionButton } from "./button";
import { memo, useRef, useState, type ReactNode, type Ref } from "react";
import {
  useControllable,
  useIsomorphicLayoutEffect,
  useMergedRef,
  useGlassScene,
  useGlassSurfaceContext,
  useSurfaceMotion,
} from "./hooks";
import { createSpring, springSet, springTo, stepSpring } from "../core/spring";
import { GlassSurface, type GlassSurfaceOwnProps } from "./surface";
import { fitSearchRing } from "./search-ring";

interface Common extends Pick<
  GlassSurfaceOwnProps,
  "appearance" | "material" | "specular" | "tint" | "adaptive"
> {
  className?: string;
}

interface FieldProps extends Common {
  label?: string;
  placeholder?: string;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  disabled?: boolean;
  ref?: Ref<HTMLInputElement>;
}

export interface GlassSearchFieldProps extends FieldProps {
  expandable?: boolean;
  /** Show a focus ring with a softer outer edge around the search field. @default true */
  focusRing?: boolean;
}

export interface GlassComposerProps extends FieldProps {
  onSend: (message: string) => void;
  sendLabel?: string;
}

export interface GlassNoticeProps extends Common {
  children: ReactNode;
  action?: { label: string; onClick: () => void };
  onDismiss?: () => void;
}

function SymbolIcon({ path }: { path: string }) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={path} />
    </svg>
  );
}

const cross = "M6 6l12 12M6 18 18 6";
const SEARCH_SPRING = { dampingRatio: 0.82, response: 0.32 } as const;
const SEARCH_ICON = <SymbolIcon path="M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0ZM15 15l6 6" />;
const SEND_ICON = <SymbolIcon path="M12 20V4m-7 7 7-7 7 7" />;
const CROSS_ICON = <SymbolIcon path={cross} />;

// Keep the canvas and text layout fixed. Only the glass body's right end moves.
const SearchBody = memo(function SearchBody({ open, ring }: { open: boolean; ring: boolean }) {
  const scene = useGlassScene();
  const surface = useGlassSurfaceContext();
  const outline = useRef<SVGSVGElement>(null);
  const progress = useRef(createSpring(Number(open)));
  const wake = useSurfaceMotion(
    surface,
    "search",
    (_now, dt, s) => {
      const target = Number(open);
      const spring = progress.current;
      if (scene?.reducedMotion) springSet(spring, target);
      else if (spring.target !== target) springTo(spring, target, SEARCH_SPRING);
      const moving = stepSpring(spring, dt);
      const width = s.size.width || s.element.offsetWidth;
      const height = s.size.height || s.element.offsetHeight;
      if (!height || !width) return { shapes: [], moving: false };
      const r = height / 2;
      const bodyWidth = height + (width - height) * Math.max(0, spring.value);
      if (outline.current) fitSearchRing(outline.current, bodyWidth, height);
      // The surface already supplies the full-width capsule.
      if (open && !moving) return { shapes: [], moving: false };
      return {
        moving,
        shapes: [
          {
            role: "body",
            rect: {
              x: 0,
              y: 0,
              width: bodyWidth,
              height,
            },
            radii: [r, r, r, r],
            lift: 0,
            magnify: 1,
            alpha: 1,
            merge: 0,
            tint: null,
            light: 0,
          },
        ],
      };
    },
    "still",
  );
  useIsomorphicLayoutEffect(() => {
    if (progress.current.target !== Number(open) || (ring && !outline.current?.style.clipPath))
      wake();
  }, [wake, open, ring]);
  return ring ? (
    <svg ref={outline} data-lg-search-ring="" aria-hidden="true" width="0" height="0" fill="none">
      <path strokeWidth="8" opacity=".32" />
      <path strokeWidth="4.4" />
      <path strokeWidth="3" />
    </svg>
  ) : null;
});

function Field({
  label,
  placeholder,
  value,
  defaultValue = "",
  onValueChange,
  disabled,
  ref,
  onSend,
  sendLabel = "Send",
  expandable = false,
  focusRing = true,
  ...glass
}: GlassSearchFieldProps & Partial<Pick<GlassComposerProps, "onSend" | "sendLabel">>) {
  const [text, change] = useControllable(value, defaultValue, onValueChange);
  const input = useRef<HTMLInputElement>(null);
  const merged = useMergedRef(input, ref);
  const toggle = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  const open = !expandable || expanded || !!text;
  const close = () => {
    change("");
    setExpanded(false);
    toggle.current?.focus();
  };
  const reset = () => {
    change("");
    input.current?.focus();
  };
  const send = () => {
    if (!disabled && onSend && text.trim()) {
      onSend(text.trim());
      reset();
    }
  };
  return (
    <GlassSurface
      {...glass}
      radius="capsule"
      data-lg-expand={expandable ? String(open) : undefined}
      data-lg-field={onSend ? "composer" : "search"}
    >
      {!onSend && (expandable || focusRing) && <SearchBody open={open} ring={focusRing} />}
      {expandable ? (
        <ActionButton
          type="button"
          ref={toggle}
          disabled={disabled}
          aria-label={open ? "Close search" : label}
          aria-expanded={open}
          onClick={() => {
            if (open) close();
            else {
              setExpanded(true);
              input.current?.focus();
            }
          }}
        >
          {SEARCH_ICON}
        </ActionButton>
      ) : (
        !onSend && SEARCH_ICON
      )}
      <input
        tabIndex={open ? undefined : -1}
        aria-hidden={!open || undefined}
        ref={merged}
        type={onSend ? "text" : "search"}
        enterKeyHint={onSend ? "send" : "search"}
        aria-label={label}
        placeholder={placeholder ?? label}
        disabled={disabled}
        value={text}
        onChange={(event) => change(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (onSend && event.key === "Enter") {
            event.preventDefault();
            send();
          }
          if (!onSend && (text || expandable) && event.key === "Escape") {
            event.preventDefault();
            if (text) reset();
            else close();
          }
        }}
      />
      {onSend ? (
          <ActionButton
            type="button"
            data-lg-send=""
            aria-label={sendLabel}
            disabled={disabled || !text.trim()}
            onClick={send}
          >
            {SEND_ICON}
          </ActionButton>
      ) : (
        text && (
          <ActionButton type="button" aria-label="Clear search" disabled={disabled} onClick={reset}>
            {CROSS_ICON}
          </ActionButton>
        )
      )}
    </GlassSurface>
  );
}

export function GlassSearchField(props: GlassSearchFieldProps) {
  return <Field label="Search" {...props} />;
}

export function GlassComposer(props: GlassComposerProps) {
  return <Field label="Message" {...props} />;
}

export function GlassNotice({ children, action, onDismiss, ...glass }: GlassNoticeProps) {
  return (
    <GlassSurface {...glass} data-lg-notice="" radius={22}>
      <output>{children}</output>
      {action && (
        <ActionButton type="button" onClick={action.onClick}>
          {action.label}
        </ActionButton>
      )}
      {onDismiss && (
        <ActionButton type="button" aria-label="Dismiss" onClick={onDismiss}>
          {CROSS_ICON}
        </ActionButton>
      )}
    </GlassSurface>
  );
}
