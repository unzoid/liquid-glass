/**
 * Wakes the parked frame loop the moment the page scrolls.
 *
 * A parked loop listens to nothing that runs per frame. Scroll events would wake it, but iOS
 * delivers them late during a fling. An IntersectionObserver is told by the compositor instead:
 * when the loop parks, a 1 px wide marker is laid across the top edge of the viewport, half in and
 * half out (4 device pixels each way). Any scroll of a few device pixels pushes it past 5% or 95%
 * visible, and the observer fires.
 */

import { tripwireClass } from "./styles";

const reachDevicePixels = 4;
const thresholds = [0.05, 0.95];

export interface Tripwire {
  /** Lay the marker across the viewport's top edge where the page is now. */
  arm(): void;
  destroy(): void;
}

export function createTripwire(tripped: () => void): Tripwire | null {
  // Only the document scroller moves the viewport's top edge over the page.
  if (
    typeof IntersectionObserver === "undefined" ||
    document.scrollingElement !== document.documentElement
  )
    return null;
  const marker = document.createElement("div");
  marker.className = tripwireClass;
  marker.setAttribute("aria-hidden", "true");
  marker.setAttribute("data-lg-ignore", "");
  document.body.append(marker);
  let armed = false;
  let placedTop = 0;
  let lastHeight = -1;
  const observer = new IntersectionObserver(
    (entries) => {
      if (!armed) return;
      for (let i = 0; i < entries.length; i += 1) {
        const ratio = entries[i]!.intersectionRatio;
        if (ratio <= (thresholds[0] ?? 0) || ratio >= (thresholds[1] ?? 1)) {
          armed = false;
          tripped();
          return;
        }
      }
    },
    { threshold: thresholds },
  );
  observer.observe(marker);
  return {
    arm() {
      const reach = reachDevicePixels / (window.devicePixelRatio || 1);
      // The marker's containing block may be offset (a positioned body with a margin), so it is
      // placed by correcting its measured position rather than trusting scrollY.
      const at = marker.getBoundingClientRect().top;
      const nextTop = placedTop - at - reach;
      const nextHeight = reach * 2;
      if (nextTop !== placedTop) {
        placedTop = nextTop;
        marker.style.top = `${nextTop}px`;
      }
      if (nextHeight !== lastHeight) {
        lastHeight = nextHeight;
        marker.style.height = `${nextHeight}px`;
      }
      armed = true;
    },
    destroy() {
      observer.disconnect();
      marker.remove();
    },
  };
}
