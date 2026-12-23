/**
 * What the worker has been told, and what it should be told next. Walks adopt new drafts and
 * retire old ones; a commit diffs them by key against the items already sent, so a recapture that
 * finds nothing changed sends nothing. Bitmap references are counted per draft and released
 * after the commit, so a bitmap moving from an old draft to its replacement is never freed.
 */

import type { Item } from "../protocol";
import type { BitmapStore } from "./bitmaps";
import { assignOrders, paintSequence } from "./order";
import type { Draft, ElementRecord, Resource } from "./types";

export class Ledger {
  /** The current draft for every key. */
  readonly live = new Map<number, Draft>();
  private readonly sent = new Map<number, Item>();
  private touched = new Map<number, Draft>();
  private retired = new Set<number>();
  private released: Resource[] = [];
  private structural = false;
  private upserts = new Map<number, Item>();
  private removes = new Set<number>();

  constructor(private readonly store: BitmapStore) {}

  adopt(draft: Draft): void {
    const previous = this.touched.get(draft.key) ?? this.live.get(draft.key);
    if (previous && !Number.isFinite(draft.order)) draft.order = previous.order;
    this.touched.set(draft.key, draft);
    if (draft.kind === "bitmap") this.store.acquire(draft.res);
    if (!previous || !Number.isFinite(draft.order)) this.structural = true;
  }

  retire(draft: Draft): void {
    if (this.touched.get(draft.key) === draft) this.touched.delete(draft.key);
    this.retired.add(draft.key);
    if (draft.kind === "bitmap") this.released.push(draft.res);
  }

  /** Paint order may have changed (children, keys, or stacking attributes changed). */
  markStructural(): void {
    this.structural = true;
  }

  /** A draft changed in place (moved with its element). */
  touch(draft: Draft): void {
    this.touched.set(draft.key, draft);
  }

  get pending(): boolean {
    return (
      this.touched.size > 0 ||
      this.retired.size > 0 ||
      this.upserts.size > 0 ||
      this.removes.size > 0
    );
  }

  /** Apply everything adopted, retired and touched since the last commit. */
  commit(root: ElementRecord | null): void {
    if (this.structural && root) {
      assignOrders(paintSequence(root), (draft) => this.touched.set(draft.key, draft));
    }
    for (const key of this.retired) {
      if (this.touched.has(key) || !this.live.has(key)) continue;
      this.live.delete(key);
      this.upserts.delete(key);
      if (this.sent.delete(key)) this.removes.add(key);
    }
    for (const draft of this.touched.values()) {
      this.live.set(draft.key, draft);
      this.emit(draft);
    }
    for (const resource of this.released) this.store.release(resource);
    this.touched.clear();
    this.retired.clear();
    this.released.length = 0;
    this.structural = false;
  }

  /** A bitmap became ready (or changed size): send the drafts that were waiting for it. */
  ready(resource: Resource): void {
    if (resource.waiting.size === 0) return;
    const keys = [...resource.waiting];
    resource.waiting.clear();
    for (const key of keys) {
      const draft = this.live.get(key);
      if (draft && draft.kind === "bitmap" && draft.res === resource) this.emit(draft);
    }
  }

  private emit(draft: Draft): void {
    if (!Number.isFinite(draft.order)) return;
    if (draft.kind === "bitmap" && draft.res.state !== "ready") {
      if (draft.res.state === "pending") draft.res.waiting.add(draft.key);
      return;
    }
    const previous = this.sent.get(draft.key);
    if (previous && draftMatchesItem(previous, draft)) return;
    const item = toItem(draft);
    this.sent.set(draft.key, item);
    this.upserts.set(draft.key, item);
    this.removes.delete(draft.key);
  }

  take(): { upsert: Item[]; remove: number[] } {
    const upsert = this.upserts.size ? [...this.upserts.values()] : [];
    const remove = this.removes.size ? [...this.removes] : [];
    this.upserts.clear();
    this.removes.clear();
    return { upsert, remove };
  }

  /** Forget everything sent (the next patch is a reset). */
  clearSent(): void {
    this.sent.clear();
    this.upserts.clear();
    this.removes.clear();
  }
}

function toItem(draft: Draft): Item {
  if (draft.kind === "box") {
    return {
      kind: "box",
      key: draft.key,
      owner: draft.owner,
      order: draft.order,
      scroller: draft.scroller,
      clip: draft.clip,
      opacity: draft.opacity,
      rect: draft.rect,
      radii: draft.radii,
      fill: draft.fill,
      border: draft.border,
      borderColor: draft.borderColor,
      shadows: draft.shadows,
    };
  }
  return {
    kind: "bitmap",
    key: draft.key,
    owner: draft.owner,
    order: draft.order,
    scroller: draft.scroller,
    clip: draft.clip,
    opacity: draft.opacity,
    rect: draft.rect,
    radii: draft.radii,
    bitmap: draft.res.bitmap,
    source: draft.source,
  };
}

const near = (a: number, b: number) => Math.abs(a - b) < 1e-3;

function draftMatchesItem(a: Item, b: Draft): boolean {
  if (
    a.kind !== b.kind ||
    a.owner !== b.owner ||
    a.order !== b.order ||
    a.scroller !== b.scroller ||
    a.clip !== b.clip ||
    !near(a.opacity, b.opacity) ||
    !near(a.rect.x, b.rect.x) ||
    !near(a.rect.y, b.rect.y) ||
    !near(a.rect.width, b.rect.width) ||
    !near(a.rect.height, b.rect.height)
  ) {
    return false;
  }
  const ar = a.radii;
  const br = b.radii;
  if (
    ar !== br &&
    (!near(ar[0], br[0]) || !near(ar[1], br[1]) || !near(ar[2], br[2]) || !near(ar[3], br[3]))
  ) {
    return false;
  }
  if (a.kind === "bitmap" && b.kind === "bitmap") {
    return (
      a.bitmap === b.res.bitmap &&
      near(a.source.x, b.source.x) &&
      near(a.source.y, b.source.y) &&
      near(a.source.width, b.source.width) &&
      near(a.source.height, b.source.height)
    );
  }
  if (a.kind === "box" && b.kind === "box") {
    const af = a.fill;
    const bf = b.fill;
    if (af !== bf && (af[0] !== bf[0] || af[1] !== bf[1] || af[2] !== bf[2] || af[3] !== bf[3]))
      return false;
    const ac = a.borderColor;
    const bc = b.borderColor;
    if (ac !== bc && (ac[0] !== bc[0] || ac[1] !== bc[1] || ac[2] !== bc[2] || ac[3] !== bc[3]))
      return false;
    const ab = a.border;
    const bb = b.border;
    if (
      ab !== bb &&
      (!near(ab[0], bb[0]) || !near(ab[1], bb[1]) || !near(ab[2], bb[2]) || !near(ab[3], bb[3]))
    )
      return false;
    const as = a.shadows;
    const bs = b.shadows;
    if (as === bs) return true;
    if (as.length !== bs.length) return false;
    for (let i = 0; i < as.length; i += 1) {
      const s = as[i]!;
      const t = bs[i]!;
      if (
        s.x !== t.x ||
        s.y !== t.y ||
        s.blur !== t.blur ||
        s.spread !== t.spread ||
        s.color[0] !== t.color[0] ||
        s.color[1] !== t.color[1] ||
        s.color[2] !== t.color[2] ||
        s.color[3] !== t.color[3]
      ) {
        return false;
      }
    }
    return true;
  }
  return false;
}
