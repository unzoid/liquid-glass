import {
  Children,
  useRef,
  isValidElement,
  useEffect,
  useState,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from "react";
import { useControllable, useMergedRef, useIsomorphicLayoutEffect } from "./hooks";
import { GlassSegmented, GlassSegmentedItem } from "./segmented";
import { useTabBarFold } from "./tabbar-fold";
import type { GlassSegmentedItemProps, GlassSegmentedProps } from "./segmented";

export interface GlassTabBarProps extends Omit<GlassSegmentedProps, "kind" | "floating"> {
  /** Show only the selected tab. Activate it to request expansion. */
  minimized?: boolean;
  /** Start in the compact state. Default: false. */
  defaultMinimized?: boolean;
  /** Reports changes requested by scrolling or activating the compact bar. */
  onMinimizedChange?: (minimized: boolean) => void;
  /** Minimize on downward scroll and expand on upward scroll. Default: false. */
  minimizeOnScroll?: boolean;
  /** Element to watch for scrolling. Defaults to the window. */
  scrollTarget?: HTMLElement | null;
}

/** The compact bar is a circle as tall as the bar. */
const COMPACT_WIDTH = "calc(var(--lg-segment-height,54px) + 2 * var(--lg-segmented-padding,4px))";

/**
 * The floating tab bar of iOS 26, sized and moving like it: a 62 px capsule of regular glass,
 * tabs of a 28 px icon over a 10 px label, the selected one on a pill that lifts into a lens under a finger, follows a
 * drag and stretches the bar at its ends.
 *
 * It sizes itself for any number of tabs: each asks for `--lg-tab-width` (86 px) and they all
 * shrink evenly when that is more than the room the bar has, so two tabs make a short bar and
 * five fill a phone's width. Give the bar a `width` to have it fill a space instead.
 */
export function GlassTabBar({
  material = "regular",
  minimized,
  defaultMinimized = false,
  onMinimizedChange,
  minimizeOnScroll = false,
  scrollTarget,
  value,
  defaultValue = null,
  onValueChange,
  children,
  onClick,
  ...props
}: GlassTabBarProps) {
  const host = useRef<HTMLDivElement>(null);
  const merged = useMergedRef(host, props.ref);
  const [selected, select] = useControllable(value, defaultValue, (next) => {
    if (next !== null) onValueChange?.(next);
  });
  const [compact, setCompact] = useControllable(minimized, defaultMinimized, onMinimizedChange);
  useEffect(() => {
    if (!minimizeOnScroll) return;
    const target = scrollTarget ?? window;
    const read = () => Math.max(0, scrollTarget?.scrollTop ?? window.scrollY);
    let last = read();
    const update = () => {
      const y = read();
      if (y > 0 && Math.abs(y - last) < 12) return;
      setCompact(y > last && y > 12);
      last = y;
    };
    target.addEventListener("scroll", update, { passive: true });
    return () => target.removeEventListener("scroll", update);
  }, [minimizeOnScroll, scrollTarget, setCompact]);
  const tabs = Children.toArray(children);
  let matched: ReactElement<GlassTabProps> | undefined;
  let firstEnabled: ReactElement<GlassTabProps> | undefined;
  for (let i = 0; i < tabs.length; i += 1) {
    const item = tabs[i];
    if (!isValidElement<GlassTabProps>(item) || item.props.disabled) continue;
    firstEnabled ??= item;
    if (item.props.value === selected) {
      matched = item;
      break;
    }
  }
  const active = matched ?? firstEnabled;
  const folded = compact && !!active;
  const { folding, fold } = useTabBarFold(host, folded, active?.props.value, COMPACT_WIDTH);
  // While the bar folds it keeps all of its tabs and its full width.
  const compactLayout = folded && !folding;
  // Show native icons and text together while the columns are moving. Only
  // capture them into the glass once the texture can use the final layout.
  const [nativeLabels, setNativeLabels] = useState(folded);
  useIsomorphicLayoutEffect(() => {
    if (folded) {
      setNativeLabels(true);
      return;
    }
    if (!nativeLabels) return;
    const transition = host.current
      ?.getAnimations?.()
      .find((a) => "transitionProperty" in a && a.transitionProperty === "width");
    if (!transition) {
      setNativeLabels(folded);
      return;
    }
    let current = true;
    const finish = () => {
      if (current) setNativeLabels(folded);
    };
    void transition.finished.then(finish, finish);
    return () => {
      current = false;
    };
  }, [folded, nativeLabels]);

  return (
    <GlassSegmented
      {...props}
      ref={merged}
      material={material}
      value={folded ? active.props.value : selected}
      onValueChange={folded ? undefined : select}
      data-minimizable={
        minimizeOnScroll || minimized !== undefined || defaultMinimized || undefined
      }
      data-minimized={compactLayout || undefined}
      data-expanding={(!folded && nativeLabels && !folding) || undefined}
      onClick={(event) => {
        onClick?.(event);
        if (folded && !props.disabled && !event.defaultPrevented) setCompact(false);
      }}
      labelsInGlass={!folded && !folding && !nativeLabels && (props.labelsInGlass ?? true)}
      style={
        {
          "--lg-tab-count": tabs.length,
          ...props.style,
          ...(compactLayout ? { width: COMPACT_WIDTH } : {}),
        } as CSSProperties
      }
      fold={fold}
      kind="tabs"
      floating
      data-lg-tabbar=""
    >
      {compactLayout ? [active] : tabs}
    </GlassSegmented>
  );
}

export interface GlassTabProps extends Omit<GlassSegmentedItemProps, "children"> {
  /** The tab's symbol: an `svg` or `img`, drawn at `--lg-tab-icon-size` (28 px) whatever its own size. */
  icon: ReactNode;
  /** The tab's name, shown under the symbol. */
  label: ReactNode;
}

/** One tab: an icon over its label. */
export function GlassTab({ icon, label, ...props }: GlassTabProps) {
  return (
    <GlassSegmentedItem {...props} data-lg-tab="">
      <span data-lg-tab-icon="" aria-hidden="true">
        {icon}
      </span>
      <span data-lg-tab-label="">{label}</span>
    </GlassSegmentedItem>
  );
}
