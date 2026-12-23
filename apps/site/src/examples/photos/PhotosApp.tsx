import {
  GlassActionSheet,
  GlassActionSheetAction,
  GlassActionSheetPopup,
  GlassActionSheetTitle,
  GlassButton,
  GlassGroup,
  GlassMenu,
  GlassMenuActions,
  GlassMenuHeading,
  GlassMenuItem,
  GlassMenuPopup,
  GlassMenuSeparator,
  GlassMenuSubmenu,
  GlassMenuSubmenuPopup,
  GlassMenuSubmenuTrigger,
  GlassMenuTrigger,
  GlassScene,
  GlassSegmented,
  GlassSegmentedItem,
  GlassSurface,
  GlassTab,
  GlassTabBar,
} from "@moerat/liquid-glass/react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, MouseEvent, PointerEvent } from "react";
import type { ExampleAppProps } from "../registry";
import { usePresence } from "../presence";
import { ProgressiveBlur } from "../ProgressiveBlur";
import { springCss } from "../spring";
import {
  AspectGlyph,
  CameraGlyph,
  CloseGlyph,
  ClockGlyph,
  CollectionsGlyph,
  FilterGlyph,
  GridGlyph,
  HeartGlyph,
  LibraryGlyph,
  MediaGlyph,
  MoreGlyph,
  NoAlbumGlyph,
  PeopleGlyph,
  PersonFrameGlyph,
  PhotoGlyph,
  SearchGlyph,
  ShareGlyph,
  TrashGlyph,
  TuneGlyph,
  VideoGlyph,
  ZoomInGlyph,
  ZoomOutGlyph,
} from "../symbols";
import { AlbumPage, Collections } from "./Collections";
import { Grid } from "./Grid";
import { FIRST_FAVORITES, LIBRARY, matches, periodsOf, rangeOf, thumbOf } from "./library";
import type { Album, FilterId, Item } from "./library";
import { Search } from "./Search";
import { Viewer } from "./Viewer";
import { regrid } from "./regrid";

type Tab = "library" | "collections";
type Scope = "years" | "months" | "all";

const COLUMNS = [3, 5, 9] as const;
/** Scrolled this far from the newest photo, the tab bar folds away. */
const FOLD_AT = 28;
/** How long the search field takes to become the button again. */
const SEARCH_MS = 440;

const MOVE = springCss({ damping: 0.82, response: 0.42 });
const SOFT = springCss({ damping: 0.95, response: 0.38 });
const SPRINGS = {
  "--move": MOVE.easing,
  "--move-t": MOVE.duration,
  "--soft": SOFT.easing,
  "--soft-t": SOFT.duration,
} as CSSProperties;

const FILTERS = [
  { id: "all", label: "All Items", Icon: GridGlyph },
  { id: "favorites", label: "Favorites", Icon: HeartGlyph },
  { id: "edited", label: "Edited", Icon: TuneGlyph },
  { id: "shared", label: "Shared with You", Icon: PeopleGlyph },
  { id: "mine", label: "Captured by Me", Icon: PersonFrameGlyph },
  { id: "no-album", label: "Not in an Album", Icon: NoAlbumGlyph },
] as const;

export default function PhotosApp({ appearance }: ExampleAppProps) {
  const [tab, setTab] = useState<Tab>("library");
  const [scope, setScope] = useState<Scope>("all");
  const [columns, setColumns] = useState<number>(5);
  const [whole, setWhole] = useState(false);
  const [filter, setFilter] = useState<FilterId>("all");
  const [sort, setSort] = useState<"added" | "captured">("added");
  const [deleted, setDeleted] = useState<ReadonlySet<number>>(new Set());
  const [favorites, setFavorites] = useState(FIRST_FAVORITES);
  const [selected, setSelected] = useState<ReadonlySet<number> | null>(null);
  /** The photos about to be deleted, while the sheet asks. */
  const [doomed, setDoomed] = useState<ReadonlySet<number> | null>(null);
  const [folded, setFolded] = useState(false);
  const [searching, setSearching] = useState(false);
  const [album, setAlbum] = useState<Album | null>(null);
  const [viewing, setViewing] = useState<{ items: readonly Item[]; key: number } | null>(null);
  const [openKey, setOpenKey] = useState<number | null>(null);
  const [notice, setNotice] = useState(false);
  const [visitedCollections, setVisitedCollections] = useState(false);
  const [collectionsShown, setCollectionsShown] = useState(false);
  useEffect(() => {
    if (!notice) return;
    const id = window.setTimeout(() => setNotice(false), 2600);
    return () => window.clearTimeout(id);
  }, [notice]);

  const scroller = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const subtitleEl = useRef<HTMLParagraphElement>(null);
  const lastSubtitle = useRef("");
  const lastIndices = useRef<{ first: number; last: number; folded: boolean | null }>({
    first: -1,
    last: -1,
    folded: null,
  });
  const metrics = useRef({
    scrollHeight: 0,
    clientHeight: 0,
    gridTop: 0,
    rowHeight: 0,
    hasGrid: false,
  });
  const scrollRaf = useRef(0);
  const selecting = selected !== null;

  const items = useMemo(() => {
    const list = LIBRARY.filter(
      (item) => !deleted.has(item.key) && matches(item, filter, favorites),
    );
    return sort === "added"
      ? list
      : list.toSorted((a, b) => a.captured.getTime() - b.captured.getTime());
  }, [deleted, filter, favorites, sort]);
  const periods = useMemo(() => (scope === "all" ? [] : periodsOf(items, scope)), [items, scope]);

  const setSubtitleText = useCallback((text: string) => {
    if (lastSubtitle.current === text) return;
    lastSubtitle.current = text;
    if (subtitleEl.current) subtitleEl.current.textContent = text;
  }, []);

  const measureGrid = useCallback(() => {
    const page = scroller.current;
    if (!page) return;
    const grid = page.querySelector<HTMLElement>(".ph-grid");
    const rows = items.length ? Math.ceil(items.length / columns) : 1;
    metrics.current = {
      scrollHeight: page.scrollHeight,
      clientHeight: page.clientHeight,
      gridTop: grid ? grid.offsetTop : 0,
      rowHeight: grid && rows ? grid.offsetHeight / rows : 0,
      hasGrid: grid !== null,
    };
    lastIndices.current = { first: -1, last: -1, folded: null };
  }, [columns, items.length]);

  /** What the scroll position means: is the bar folded, and which days are on screen. */
  const read = useCallback(
    (measure = false) => {
      const page = scroller.current;
      if (!page) return;
      if (measure || !metrics.current.clientHeight) measureGrid();
      const { scrollHeight, clientHeight, gridTop, rowHeight, hasGrid } = metrics.current;
      const top = page.scrollTop;
      const rest = scrollHeight - clientHeight - top;
      const scrolls = scrollHeight - clientHeight > FOLD_AT;
      const next = scope !== "all" || (scrolls && rest > FOLD_AT);
      if (lastIndices.current.folded !== next) {
        lastIndices.current.folded = next;
        setFolded(next);
      }
      if (!next || !hasGrid || !items.length || !rowHeight) {
        lastIndices.current.first = -1;
        lastIndices.current.last = -1;
        setSubtitleText(
          `${items.length.toLocaleString("en-US")} ${items.length === 1 ? "Item" : "Items"}`,
        );
        return;
      }
      const lead = (columns - (items.length % columns)) % columns;
      const maxIndex = items.length - 1;
      const firstIndex = Math.max(
        0,
        Math.min(maxIndex, Math.floor((top + 128 - gridTop) / rowHeight) * columns - lead),
      );
      const lastIndex = Math.max(
        0,
        Math.min(
          maxIndex,
          Math.floor((top + clientHeight - 60 - gridTop) / rowHeight) * columns - lead,
        ),
      );
      if (
        lastIndices.current.first === firstIndex &&
        lastIndices.current.last === lastIndex
      )
        return;
      lastIndices.current.first = firstIndex;
      lastIndices.current.last = lastIndex;
      setSubtitleText(rangeOf(items[firstIndex]!.date, items[lastIndex]!.date));
    },
    [columns, items, measureGrid, scope, setSubtitleText],
  );

  const onPageScroll = useCallback(() => {
    if (scrollRaf.current) return;
    scrollRaf.current = requestAnimationFrame(() => {
      scrollRaf.current = 0;
      read(false);
    });
  }, [read]);

  useEffect(
    () => () => {
      if (scrollRaf.current) cancelAnimationFrame(scrollRaf.current);
    },
    [],
  );

  // Fade Collections in smoothly on its first visit, then keep it mounted to preserve scroll.
  useEffect(() => {
    if (tab !== "collections") {
      setCollectionsShown(false);
      return;
    }
    if (!visitedCollections) {
      setVisitedCollections(true);
      let second = 0;
      const first = requestAnimationFrame(() => {
        second = requestAnimationFrame(() => setCollectionsShown(true));
      });
      return () => {
        cancelAnimationFrame(first);
        cancelAnimationFrame(second);
      };
    }
    setCollectionsShown(true);
  }, [tab, visitedCollections]);

  /** The photo the next view opens on, and whether it belongs at the bottom or in the middle. */
  const target = useRef<{ key: number; end: boolean } | null>(null);
  /** Where All was left, and where the periods were put: untouched, All opens as it was. */
  const kept = useRef<{ key: number; all: number; periods: number } | null>(null);

  // The Library opens on the newest photos, at its end. Between years, months and all, it stays
  // with the photos that were on screen.
  useLayoutEffect(() => {
    const page = scroller.current;
    const to = target.current;
    target.current = null;
    if (!page) return;
    if (!to) {
      kept.current = null;
      page.scrollTop = page.scrollHeight;
      read(true);
      return;
    }
    const at = items.findIndex((item) => item.key === to.key);
    const key =
      scope === "all"
        ? to.key
        : periods.find((period) => items.indexOf(period.last) >= at)?.last.key;
    const el = page.querySelector<HTMLElement>(
      scope === "all" ? `[data-key="${key}"]` : `[data-last="${key}"]`,
    );
    const saved = kept.current;
    if (scope === "all" && saved && !to.end) page.scrollTop = saved.all;
    else if (el)
      page.scrollTop = to.end
        ? el.offsetTop + el.offsetHeight - page.clientHeight + 180
        : el.offsetTop + (el.offsetHeight - page.clientHeight) / 2;
    // At the very end the tab bar would unfold over the control that was just used.
    const last = page.scrollHeight - page.clientHeight - FOLD_AT - 12;
    if (scope === "all") page.scrollTop = Math.min(page.scrollTop, Math.max(0, last));
    else if (saved) saved.periods = page.scrollTop;
    read(true);
    // Only a new set of photos starts at the end again; `read` changes with the columns too.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, scope, sort]);

  // Going full screen changes the screen's height: keep metrics fresh and pin newest photos at end.
  const atEndRef = useRef(!folded);
  atEndRef.current = !folded;
  useLayoutEffect(() => {
    const page = scroller.current;
    if (!page) return;
    let height = page.clientHeight;
    let width = page.clientWidth;
    const observer = new ResizeObserver(() => {
      if (page.clientHeight === height && page.clientWidth === width) return;
      const heightChanged = page.clientHeight !== height;
      height = page.clientHeight;
      width = page.clientWidth;
      if (heightChanged && atEndRef.current) page.scrollTop = page.scrollHeight;
      read(true);
    });
    observer.observe(page);
    return () => observer.disconnect();
  }, [read]);

  const showBy = (next: Scope) => {
    const page = scroller.current;
    if (!page || next === scope) return;
    const saved = kept.current;
    if (scope !== "all" && saved && Math.abs(page.scrollTop - saved.periods) < 2)
      target.current = { key: saved.key, end: false };
    else {
      // The photo or period in the middle of the screen.
      const middle = page.scrollTop + page.clientHeight / 2;
      let key: number | undefined;
      for (const el of page.querySelectorAll<HTMLElement>(".ph-cell, .ph-period")) {
        if (key !== undefined && el.offsetTop > middle) break;
        key = Number(el.dataset.key ?? el.dataset.last);
      }
      kept.current =
        scope === "all" && key !== undefined
          ? { key, all: page.scrollTop, periods: page.scrollTop }
          : null;
      target.current = key === undefined ? null : { key, end: scope !== "all" };
    }
    setScope(next);
  };
  useLayoutEffect(() => read(true), [read]);

  const zoom = useCallback(
    (step: 1 | -1) => {
      const next = COLUMNS[COLUMNS.indexOf(columns as (typeof COLUMNS)[number]) + step];
      const page = scroller.current;
      if (!next || !page || scope !== "all") return;
      regrid(page, () => setColumns(next));
    },
    [columns, scope],
  );

  // Pinch the grid (two fingers, or a trackpad pinch) to change how many photos a row holds.
  useEffect(() => {
    const page = scroller.current;
    if (!page) return;
    let turn = 0;
    let quiet = 0;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      if (event.timeStamp - quiet < 420) return;
      turn += event.deltaY;
      if (Math.abs(turn) < 18) return;
      quiet = event.timeStamp;
      zoom(turn > 0 ? 1 : -1);
      turn = 0;
    };
    let start = 0;
    const spread = (event: TouchEvent) =>
      Math.hypot(
        event.touches[0]!.clientX - event.touches[1]!.clientX,
        event.touches[0]!.clientY - event.touches[1]!.clientY,
      );
    const onStart = (event: TouchEvent) => {
      if (event.touches.length === 2) start = spread(event);
    };
    const onMove = (event: TouchEvent) => {
      if (event.touches.length !== 2 || !start) return;
      event.preventDefault();
      const ratio = spread(event) / start;
      if (ratio > 1.3 || ratio < 0.77) {
        start = 0;
        zoom(ratio > 1 ? -1 : 1);
      }
    };
    page.addEventListener("wheel", onWheel, { passive: false });
    page.addEventListener("touchstart", onStart, { passive: true });
    page.addEventListener("touchmove", onMove, { passive: false });
    return () => {
      page.removeEventListener("wheel", onWheel);
      page.removeEventListener("touchstart", onStart);
      page.removeEventListener("touchmove", onMove);
    };
  }, [zoom]);

  // Selecting: a tap toggles one photo, a sideways drag sweeps over many.
  const sweep = useRef<{
    id: number;
    from: number;
    on: boolean;
    base: ReadonlySet<number>;
    x: number;
    y: number;
    moved: boolean;
  } | null>(null);
  const swept = useRef(false);
  const keyAt = (target: Element | null) => {
    const cell = target?.closest<HTMLElement>("[data-key]");
    return cell ? Number(cell.dataset.key) : null;
  };
  const onGridDown = (event: PointerEvent<HTMLDivElement>) => {
    swept.current = false;
    const key = keyAt(event.target as Element);
    if (!selected || key === null || event.button !== 0) return;
    sweep.current = {
      id: event.pointerId,
      from: items.findIndex((item) => item.key === key),
      on: !selected.has(key),
      base: selected,
      x: event.clientX,
      y: event.clientY,
      moved: false,
    };
  };
  const onGridMove = (event: PointerEvent<HTMLDivElement>) => {
    const state = sweep.current;
    if (!state || event.pointerId !== state.id) return;
    if (!state.moved && Math.abs(event.clientX - state.x) < 8) return;
    state.moved = swept.current = true;
    const key = keyAt(document.elementFromPoint(event.clientX, event.clientY));
    const to = items.findIndex((item) => item.key === key);
    if (to < 0) return;
    const next = new Set(state.base);
    for (let i = Math.min(state.from, to); i <= Math.max(state.from, to); i++)
      if (state.on) next.add(items[i]!.key);
      else next.delete(items[i]!.key);
    setSelected(next);
  };
  const onGridUp = () => {
    sweep.current = null;
  };

  const onGridClick = (event: MouseEvent<HTMLDivElement>) => {
    const key = keyAt(event.target as Element);
    if (key === null || swept.current) return;
    if (selected) {
      const next = new Set(selected);
      if (!next.delete(key)) next.add(key);
      setSelected(next);
      return;
    }
    setViewing({ items, key });
  };

  const openPeriod = (last: Item) => {
    kept.current = null;
    target.current = { key: last.key, end: true };
    setScope(scope === "years" ? "months" : "all");
  };

  const remove = () => {
    if (!doomed) return;
    setDeleted(new Set([...deleted, ...doomed]));
    setSelected(null);
    if (viewing) {
      const left = viewing.items.filter((item) => !doomed.has(item.key));
      setViewing(left.length ? { items: left, key: viewing.key } : null);
    }
  };
  // The sheet keeps its words while it slides away.
  const asked = useRef(0);
  if (doomed) asked.current = doomed.size;

  const favorite = useCallback((key: number) => {
    setFavorites((before) => {
      const next = new Set(before);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }, []);

  const closeViewer = useCallback(() => setViewing(null), []);
  const closeSearch = useCallback(() => setSearching(false), []);
  const share = useCallback(() => setNotice(true), []);
  const askDelete = useCallback((key: number) => setDoomed(new Set([key])), []);
  const closeAlbum = useCallback(() => setAlbum(null), []);

  const albumLayer = usePresence(album !== null, 420);
  // The search button is the field, grown: it comes back once the field has shrunk into it.
  const searchLayer = usePresence(searching, SEARCH_MS);
  const selectionLayer = usePresence(selecting, 240);
  const lastAlbum = useRef(album);
  if (album) lastAlbum.current = album;

  const library = tab === "library";
  const compact = library && folded && !selecting;
  const covered = searching || albumLayer.shown || openKey !== null;
  const count = selected?.size ?? 0;

  return (
    <GlassScene
      ref={root}
      className="ph"
      appearance={appearance}
      data-look={appearance}
      style={SPRINGS}
    >
      <div className="ph-stack" data-pushed={albumLayer.shown ? "" : undefined}>
        <div
          ref={scroller}
          className="ph-page"
          data-shown={library ? "" : undefined}
          inert={!library || covered}
          onScroll={onPageScroll}
        >
          {scope === "all" ? (
            <div
              className="ph-library"
              data-selecting={selecting ? "" : undefined}
              onClick={onGridClick}
              onPointerDown={onGridDown}
              onPointerMove={onGridMove}
              onPointerUp={onGridUp}
              onPointerCancel={onGridUp}
            >
              <Grid
                items={items}
                columns={columns}
                whole={whole}
                favorites={favorites}
                selected={selected}
                open={viewing && viewing.items === items ? openKey : null}
                endAligned
              />
              {!items.length && <p className="ph-empty">No photos match this filter.</p>}
            </div>
          ) : (
            <div className="ph-periods" data-by={scope} key={scope}>
              {periods.map((period) => (
                <button
                  key={period.id}
                  type="button"
                  className="ph-period"
                  data-last={period.last.key}
                  onClick={() => openPeriod(period.last)}
                >
                  <img
                    src={`/examples/full/${period.cover.picture}.webp`}
                    alt=""
                    draggable={false}
                  />
                  <span>{period.title}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {(visitedCollections || !library) && (
          <Collections
            shown={!library && collectionsShown}
            inert={library || covered}
            onOpen={setAlbum}
            avatar={thumbOf(40)}
          />
        )}

        <ProgressiveBlur
          className={library ? "ph-edge" : "ph-edge ph-edge-short"}
          blur={14}
          hold={45}
          tint="rgb(var(--shade) / 0.7)"
        />

        <header
          className="ph-head"
          data-hidden={covered || !library ? "" : undefined}
          inert={covered || !library}
        >
          <div className="ph-title">
            <h2>Library</h2>
            <p ref={subtitleEl}>{lastSubtitle.current}</p>
          </div>
          <GlassGroup
            className="ph-actions"
            spacing={10}
            key={appearance}
            data-selecting={selecting ? "" : undefined}
          >
            <GlassMenu>
              <GlassMenuTrigger
                className="ph-filter"
                aria-label="Filter and view options"
                radius="capsule"
              >
                <FilterGlyph size={24} />
                <span className="ph-filter-more" aria-hidden="true">
                  <MoreGlyph size={22} />
                </span>
              </GlassMenuTrigger>
              <GlassMenuPopup
                aria-label="Filter and view options"
                align="end"
                width={250}
                maxHeight={600}
              >
                <GlassMenuActions aria-label="Sort by">
                  <GlassMenuItem
                    icon={<ClockGlyph />}
                    checked={sort === "added"}
                    role="menuitemradio"
                    onSelect={() => setSort("added")}
                  >
                    Added
                  </GlassMenuItem>
                  <GlassMenuItem
                    icon={<CameraGlyph />}
                    checked={sort === "captured"}
                    role="menuitemradio"
                    onSelect={() => setSort("captured")}
                  >
                    Captured
                  </GlassMenuItem>
                </GlassMenuActions>
                <GlassMenuSeparator />
                <GlassMenuHeading>Filter:</GlassMenuHeading>
                {FILTERS.map(({ id, label, Icon }) => (
                  <GlassMenuItem
                    key={id}
                    icon={<Icon />}
                    role="menuitemradio"
                    checked={filter === id}
                    onSelect={() => setFilter(id)}
                  >
                    {label}
                  </GlassMenuItem>
                ))}
                <GlassMenuSubmenu>
                  <GlassMenuSubmenuTrigger icon={<MediaGlyph />}>
                    Media Types
                  </GlassMenuSubmenuTrigger>
                  <GlassMenuSubmenuPopup>
                    <GlassMenuItem
                      icon={<PhotoGlyph />}
                      role="menuitemradio"
                      checked={filter === "photos"}
                      onSelect={() => setFilter("photos")}
                    >
                      Photos
                    </GlassMenuItem>
                    <GlassMenuItem
                      icon={<VideoGlyph />}
                      role="menuitemradio"
                      checked={filter === "videos"}
                      onSelect={() => setFilter("videos")}
                    >
                      Videos
                    </GlassMenuItem>
                  </GlassMenuSubmenuPopup>
                </GlassMenuSubmenu>
                <GlassMenuSeparator />
                <GlassMenuSubmenu>
                  <GlassMenuSubmenuTrigger>View Options</GlassMenuSubmenuTrigger>
                  <GlassMenuSubmenuPopup>
                    <GlassMenuItem
                      icon={<ZoomInGlyph />}
                      disabled={columns === COLUMNS[0]}
                      onSelect={() => zoom(-1)}
                    >
                      Zoom In
                    </GlassMenuItem>
                    <GlassMenuItem
                      icon={<ZoomOutGlyph />}
                      disabled={columns === COLUMNS.at(-1)}
                      onSelect={() => zoom(1)}
                    >
                      Zoom Out
                    </GlassMenuItem>
                    <GlassMenuItem
                      icon={<AspectGlyph />}
                      role="menuitemcheckbox"
                      checked={whole}
                      onSelect={() => setWhole(!whole)}
                    >
                      Aspect Ratio Grid
                    </GlassMenuItem>
                  </GlassMenuSubmenuPopup>
                </GlassMenuSubmenu>
              </GlassMenuPopup>
            </GlassMenu>
            <GlassButton
              className="ph-select"
              radius="capsule"
              aria-label={selecting ? "Stop selecting" : "Select"}
              onClick={() => setSelected(selecting ? null : new Set())}
            >
              <span className="ph-swaps">
                <span className="ph-swap" data-shown={selecting ? undefined : ""}>
                  Select
                </span>
                <span className="ph-swap" data-shown={selecting ? "" : undefined}>
                  <CloseGlyph size={22} />
                </span>
              </span>
            </GlassButton>
          </GlassGroup>
        </header>

        <div
          className="ph-dock"
          data-hidden={covered ? "" : undefined}
          data-searching={searchLayer.mounted ? "" : undefined}
          inert={covered}
        >
          <div
            className="ph-tabs"
            data-compact={compact ? "" : undefined}
            data-hidden={selecting ? "" : undefined}
            inert={selecting}
          >
            <GlassTabBar
              aria-label="Photos"
              minimized={compact}
              onMinimizedChange={(next) => {
                if (next) return;
                setScope("all");
                requestAnimationFrame(() => {
                  const page = scroller.current;
                  page?.scrollTo({ top: page.scrollHeight, behavior: "smooth" });
                });
              }}
              value={tab}
              onValueChange={(next) => setTab(next as Tab)}
            >
              <GlassTab value="library" icon={<LibraryGlyph size={28} />} label="Library" />
              <GlassTab
                value="collections"
                icon={<CollectionsGlyph size={28} />}
                label="Collections"
              />
            </GlassTabBar>
          </div>
          <div className="ph-scopes" data-shown={compact ? "" : undefined} inert={!compact}>
            <GlassSegmented
              kind="radio"
              aria-label="Show by"
              value={scope}
              onValueChange={(next) => showBy(next as Scope)}
              floating
            >
              <GlassSegmentedItem value="years">Years</GlassSegmentedItem>
              <GlassSegmentedItem value="months">Months</GlassSegmentedItem>
              <GlassSegmentedItem value="all">All</GlassSegmentedItem>
            </GlassSegmented>
          </div>
          <div
            className="ph-find"
            data-compact={compact ? "" : undefined}
            data-grown={searchLayer.mounted ? "" : undefined}
            data-hidden={selecting ? "" : undefined}
            inert={selecting}
          >
            <GlassButton radius="capsule" aria-label="Search" onClick={() => setSearching(true)}>
              <SearchGlyph size={28} />
            </GlassButton>
          </div>

          {selectionLayer.mounted && (
            <div
              className="ph-selection"
              data-shown={selectionLayer.shown ? "" : undefined}
              inert={!selecting}
            >
              <GlassButton
                className="ph-round"
                radius="capsule"
                aria-label="Share"
                disabled={!count}
                onClick={share}
              >
                <ShareGlyph size={25} />
              </GlassButton>
              <GlassSurface className="ph-count" radius="capsule" aria-live="polite">
                {count ? `${count} ${count === 1 ? "Item" : "Items"} Selected` : "Select Items"}
              </GlassSurface>
              <GlassButton
                className="ph-round"
                radius="capsule"
                aria-label="Delete"
                disabled={!count}
                onClick={() => setDoomed(selected)}
              >
                <TrashGlyph size={25} />
              </GlassButton>
            </div>
          )}
        </div>
      </div>

      {albumLayer.mounted && lastAlbum.current && (
        <AlbumPage
          album={lastAlbum.current}
          deleted={deleted}
          shown={albumLayer.shown}
          favorites={favorites}
          open={openKey}
          onBack={closeAlbum}
          onOpen={(list, key) => setViewing({ items: list, key })}
        />
      )}

      <Search
        open={searching}
        compact={compact}
        leaves={SEARCH_MS + 60}
        deleted={deleted}
        favorites={favorites}
        onClose={closeSearch}
        onOpen={(list, key) => setViewing({ items: list, key })}
      />

      {viewing && (
        <Viewer
          items={viewing.items}
          start={viewing.key}
          stage={root}
          favorites={favorites}
          onFavorite={favorite}
          onShare={share}
          onDelete={askDelete}
          covered={doomed !== null}
          onShow={setOpenKey}
          onClose={closeViewer}
        />
      )}

      <GlassActionSheet open={doomed !== null} onOpenChange={(open) => !open && setDoomed(null)}>
        <GlassActionSheetPopup contained>
          <GlassActionSheetTitle>
            {asked.current === 1 ? "This photo" : `These ${asked.current} photos`} will be deleted.
            Reloading the page brings {asked.current === 1 ? "it" : "them"} back.
          </GlassActionSheetTitle>
          <GlassActionSheetAction variant="destructive" onClick={remove}>
            Delete {asked.current === 1 ? "Photo" : `${asked.current} Photos`}
          </GlassActionSheetAction>
          <GlassActionSheetAction variant="cancel">Cancel</GlassActionSheetAction>
        </GlassActionSheetPopup>
      </GlassActionSheet>

      {notice && (
        <GlassSurface enter className="ph-notice" radius="capsule" floating role="status">
          Nothing leaves this demo
        </GlassSurface>
      )}
    </GlassScene>
  );
}
