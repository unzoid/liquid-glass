import {
  GlassButton,
  GlassMenuItem,
  GlassMenu,
  GlassMenuPopup,
  GlassMenuSeparator,
  GlassMenuTrigger,
  GlassScene,
  GlassSurface,
  GlassTab,
  GlassTabBar,
  GlassToolbar,
  GlassToolbarButton,
} from "@moerat/liquid-glass/react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, UIEvent } from "react";
import type { ExampleAppProps } from "../registry";
import { PhoneSearch } from "../PhoneSearch";
import { usePresence } from "../presence";
import { ProgressiveBlur } from "../ProgressiveBlur";
import { springCss } from "../spring";
import {
  AlbumGlyph,
  BackGlyph,
  CheckGlyph,
  HouseGlyph,
  MoreGlyph,
  NextGlyph,
  NoteGlyph,
  OutGlyph,
  PauseGlyph,
  PlayGlyph,
  PlusGlyph,
  SearchGlyph,
  ShareGlyph,
  ShelfGlyph,
  ChevronGlyph,
  SquaresGlyph,
  StandGlyph,
  StarGlyph,
  SungGlyph,
} from "../symbols";
import {
  ARTISTS,
  artistOf,
  artUrl,
  isDark,
  lookUp,
  releaseOf,
  RELEASES,
  topSongsOf,
  tunesOf,
} from "./charts";
import type { Artist, Release, Tune } from "./charts";
import {
  ArtistPage,
  ArtistTile,
  Cover,
  groundOf,
  MusicActionsContext,
  MusicStateContext,
  ReleasePage,
  ReleaseTile,
  Shelf,
  TuneList,
  useMusicActions,
  useMusicState,
  warm,
} from "./pages";
import type { MusicActions, MusicState } from "./pages";
import { Sheet } from "./Sheet";
import type { Origin } from "./Sheet";
import "./music.css";
import "./phone.css";

type Tab = "home" | "new" | "library";
type ListId = "artists" | "albums" | "songs";
type Page =
  | { readonly kind: "release"; readonly release: Release }
  | { readonly kind: "artist"; readonly artist: Artist }
  | { readonly kind: "list"; readonly list: ListId };
type Opened = Page & {
  readonly key: number;
  readonly origin: Origin | null;
  /** The picture it grows out of, there from the first frame on. */
  readonly still: string | undefined;
  readonly from: Element | null;
  readonly closing: boolean;
};

const SEARCH_MS = 440;
const MOVE = springCss({ damping: 0.82, response: 0.42 });
const SOFT = springCss({ damping: 0.95, response: 0.38 });
const SPRINGS = {
  "--move": MOVE.easing,
  "--move-t": MOVE.duration,
  "--soft": SOFT.easing,
  "--soft-t": SOFT.duration,
} as CSSProperties;

const pick = (...ids: string[]) => ids.map(releaseOf);
const PICKS = [
  ["Listen Again", releaseOf("1842897453")],
  ["Popular in K-Pop", releaseOf("1820264137")],
  ["New in Pop", releaseOf("1895420989")],
  ["Because You Like Rosalía", releaseOf("1848167516")],
  ["Hip-Hop/Rap", releaseOf("1871258329")],
  ["New in Alternative", releaseOf("1894997820")],
  ["R&B/Soul", releaseOf("1793702595")],
] as const;
const PLAYED = pick("1787022393", "1836002188", "1792666546", "1817609404", "1825998885");
const FOLLOWED = ARTISTS.filter((_, i) => i % 2 === 0);
const FEATURED = pick("1889992111", "6769568449", "6773775032", "1895159736", "6796864741");
const NEWEST = RELEASES.filter((release) => release.year === 2026);
const BEST: readonly Tune[] = ARTISTS.flatMap((artist) =>
  topSongsOf(artist)
    .filter((tune) => /20(25|26)$/.test(tune.note ?? ""))
    .slice(0, 1),
);
const NEWS_COLUMNS: readonly (readonly Tune[])[] = [0, 1, 2, 3]
  .map((i) => BEST.slice(i * 4, i * 4 + 4))
  .filter((c) => c.length);
const SAVED = [
  "1842897453",
  "1787022393",
  "1848167516",
  "1820264137",
  "1836002188",
  "1802103958",
  "1792666546",
  "1889992111",
];
const FIRST = tunesOf(releaseOf("1787022393"));
const LISTS = [
  { id: "artists", label: "Artists", Icon: SungGlyph },
  { id: "albums", label: "Albums", Icon: AlbumGlyph },
  { id: "songs", label: "Songs", Icon: NoteGlyph },
] as const;

/** What is on. Nothing sounds: the songs only take their time. */
function usePlayer() {
  const [{ queue, at }, setQueue] = useState({ queue: FIRST, at: 2 });
  const [playing, setPlaying] = useState(false);
  const current = queue[at]!;
  const next = useCallback(
    () => setQueue((now) => ({ ...now, at: (now.at + 1) % now.queue.length })),
    [],
  );
  useEffect(() => {
    if (!playing) return;
    const id = window.setTimeout(next, current.seconds * 1000);
    return () => window.clearTimeout(id);
  }, [current, next, playing]);
  const play = useCallback((tunes: readonly Tune[], from = 0) => {
    setQueue({ queue: tunes, at: from });
    setPlaying(true);
  }, []);
  const toggle = useCallback(() => setPlaying((on) => !on), []);
  const shuffle = useCallback(
    (tunes: readonly Tune[]) => {
      const mixed = [...tunes];
      for (let i = mixed.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [mixed[i], mixed[j]] = [mixed[j]!, mixed[i]!];
      }
      play(mixed);
    },
    [play],
  );
  return { current, playing, play, toggle, shuffle, next };
}

export default function PhoneMusic({ appearance }: ExampleAppProps) {
  const { next, ...player } = usePlayer();
  const [tab, setTab] = useState<Tab>("home");
  const [visited, setVisited] = useState<{ new: boolean; library: boolean }>({
    new: false,
    library: false,
  });
  const [shownTab, setShownTab] = useState<Tab>("home");
  const [folded, setFolded] = useState(false);
  const [saved, setSaved] = useState<ReadonlySet<string>>(new Set(SAVED));
  const [notice, setNotice] = useState<string | null>(null);
  const [stack, setStack] = useState<readonly Opened[]>([]);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  /** How many pages were open when the search began: it lies over those, and under later ones. */
  const [base, setBase] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const keys = useRef(0);

  useEffect(() => {
    if (!notice) return;
    const id = window.setTimeout(() => setNotice(null), 2200);
    return () => window.clearTimeout(id);
  }, [notice]);

  // Mount secondary tabs on first visit, giving the first frame to paint opacity: 0 before fading in.
  useEffect(() => {
    if (tab === "home" || visited[tab]) {
      setShownTab(tab);
      return;
    }
    setVisited((prev) => ({ ...prev, [tab]: true }));
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => setShownTab(tab));
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [tab, visited]);

  const open = useCallback((page: Page, from?: Element) => {
    const screen = root.current;
    if (!screen) return;
    let origin: Origin | null = null;
    if (from) {
      // The phone may be drawn smaller than it is.
      const all = screen.getBoundingClientRect();
      const scale = all.width / screen.offsetWidth;
      const rect = from.getBoundingClientRect();
      origin = {
        x: (rect.left - all.left) / scale,
        y: (rect.top - all.top) / scale,
        width: rect.width / scale,
        height: rect.height / scale,
      };
    }
    const key = ++keys.current;
    setStack((before) => [
      ...before,
      {
        ...page,
        key,
        origin,
        still: from?.querySelector("img")?.currentSrc,
        from: from?.closest("button") ?? null,
        closing: false,
      },
    ]);
    setFolded(true);
  }, []);
  const openRelease = useCallback(
    (release: Release, from?: Element) => open({ kind: "release", release }, from),
    [open],
  );
  const openArtist = useCallback(
    (artist: Artist, from?: Element) => open({ kind: "artist", artist }, from),
    [open],
  );
  const openList = useCallback((list: ListId) => open({ kind: "list", list }), [open]);
  const back = useCallback(() => {
    setStack((before) =>
      before.map((page, i) => (i === before.length - 1 ? { ...page, closing: true } : page)),
    );
    // Back at the top of what is under it, the bars unfold again.
    const pages = root.current?.querySelectorAll(".ph-page[data-shown], .am-scroll") ?? [];
    if ((pages[pages.length - 2]?.scrollTop ?? 0) <= 20) setFolded(false);
  }, []);
  const closed = (page: Opened) => {
    setStack((before) => before.filter((one) => one.key !== page.key));
    if (page.from instanceof HTMLElement) page.from.focus({ preventScroll: true });
  };

  /** Scrolling on folds the bars into one row, and scrolling back unfolds them. */
  const last = useRef({ el: null as Element | null, top: 0 });
  const scrollRaf = useRef(0);
  const scrollTarget = useRef<HTMLElement | null>(null);
  const onScroll = useCallback((event: UIEvent<HTMLElement>) => {
    scrollTarget.current = event.currentTarget;
    if (scrollRaf.current) return;
    scrollRaf.current = requestAnimationFrame(() => {
      scrollRaf.current = 0;
      const el = scrollTarget.current;
      if (!el) return;
      const rawTop = el.scrollTop;
      if (last.current.el === el && Math.abs(rawTop - last.current.top) < 8) return;
      const end = el.scrollHeight - el.clientHeight;
      const top = Math.min(end, Math.max(0, rawTop));
      if (last.current.el !== el) {
        last.current = { el, top };
        return;
      }
      const by = top - last.current.top;
      if (Math.abs(by) < 8) return;
      last.current.top = top;
      // An album opens with them folded: the first bit of scrolling leaves them so.
      setFolded((was) => by > 0 && (was || top > 20));
    });
  }, []);
  useEffect(
    () => () => {
      if (scrollRaf.current) cancelAnimationFrame(scrollRaf.current);
    },
    [],
  );

  const save = useCallback((id: string) => {
    setSaved((before) => {
      const after = new Set(before);
      if (!after.delete(id)) after.add(id);
      return after;
    });
  }, []);
  const share = useCallback(() => setNotice("Nothing leaves this demo"), []);

  const { current, playing, play, toggle, shuffle } = player;
  const musicActions = useMemo<MusicActions>(
    () => ({
      play,
      toggle,
      shuffle,
      share,
      save,
      openRelease,
      openArtist,
      onScroll,
    }),
    [play, toggle, shuffle, share, save, openRelease, openArtist, onScroll],
  );
  const musicState = useMemo<MusicState>(
    () => ({ current, playing, saved }),
    [current, playing, saved],
  );

  const searchLayer = usePresence(searching, SEARCH_MS);
  const closeSearch = useCallback(() => setSearching(false), []);
  const under = searching ? base : 0;
  /** The page in front, unless it is on its way out or the search lies over it. */
  const top = stack.slice(under).findLast((page) => !page.closing);
  const topLayer = usePresence(top !== undefined, 260);
  const ground = top && groundFor(top);
  const look = ground?.look ?? appearance;
  const shown = useRef(top);
  if (top) shown.current = top;
  const covered = searching && !top;

  // In full screen on a phone, the browser's bars take the page's color: see examples.css. It is
  // played, not set: a new style on the root has everything styled and captured again.
  const color = ground?.color;
  useEffect(() => {
    if (!color) return;
    const plays = [document.documentElement, document.body].map((page) =>
      page.animate({ backgroundColor: color }, { duration: 200, fill: "forwards" }),
    );
    return () => plays.forEach((play) => play.cancel());
  }, [color]);

  const onSearch = () => {
    if (searching) {
      // It is still there, under the pages opened from it.
      setStack((before) => before.slice(0, base));
      return;
    }
    setBase(stack.length);
    setQuery("");
    setSearching(true);
  };

  return (
    <MusicActionsContext value={musicActions}>
      <MusicStateContext value={musicState}>
        <GlassScene
          ref={root}
          className="ph am"
          appearance={look}
          data-look={appearance}
          data-glass={look}
          style={SPRINGS}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || event.defaultPrevented || !top) return;
            event.preventDefault();
            back();
          }}
        >
          <div className="am-tabs" inert={covered || top !== undefined}>
            <Home shown={tab === "home" && shownTab === "home"} />
            {(visited.new || tab === "new") && <News shown={tab === "new" && shownTab === "new"} />}
            {(visited.library || tab === "library") && (
              <Library shown={tab === "library" && shownTab === "library"} onList={openList} />
            )}
            <ProgressiveBlur
              className="ph-edge ph-edge-short"
              blur={14}
              hold={45}
              tint="rgb(var(--shade) / 0.7)"
              shown={!top}
            />
          </div>

        {stack.map((page, i) => {
          const { color, look: tone } = groundFor(page) ?? { color: undefined, look: appearance };
          return (
            <Sheet
              key={page.key}
              origin={page.origin}
              label={nameOf(page)}
              look={tone}
              ground={color}
              layer={searching && i >= base ? 4 : 2}
              covered={covered || (top !== undefined && top !== page)}
              closing={page.closing}
              onBack={back}
              onClosed={() => closed(page)}
            >
              {page.kind === "release" ? (
                <ReleasePage release={page.release} still={page.still} />
              ) : page.kind === "artist" ? (
                <ArtistPage artist={page.artist} still={page.still} />
              ) : (
                <ListPage list={page.list} />
              )}
            </Sheet>
          );
        })}

        <PhoneSearch
          open={searching}
          compact={folded}
          leaves={SEARCH_MS + 60}
          placeholder="Artists, Songs, Albums"
          query={query}
          onQuery={setQuery}
          onClose={closeSearch}
        >
          <Results query={query} />
        </PhoneSearch>

        {topLayer.mounted && (
          <div
            className="am-top"
            data-look={look}
            data-shown={topLayer.shown ? "" : undefined}
            inert={!top}
          >
            <GlassButton className="ph-round44" radius="capsule" aria-label="Back" onClick={back}>
              <BackGlyph size={24} />
            </GlassButton>
            <PageActions page={shown.current} />
          </div>
        )}

        <div
          className="ph-dock am-dock"
          data-look={look}
          data-hidden={covered ? "" : undefined}
          data-searching={searchLayer.mounted && !top ? "" : undefined}
          data-folded={folded ? "" : undefined}
          inert={covered}
        >
          <div className="ph-tabs" data-compact={folded ? "" : undefined}>
            <GlassTabBar
              aria-label="Music"
              minimized={folded}
              onMinimizedChange={setFolded}
              value={tab}
              onValueChange={(to) => {
                setTab(to as Tab);
                setStack([]);
                setSearching(false);
              }}
            >
              <GlassTab value="home" icon={<HouseGlyph size={27} />} label="Home" />
              <GlassTab value="new" icon={<SquaresGlyph size={27} />} label="New" />
              <GlassTab value="library" icon={<ShelfGlyph size={27} />} label="Library" />
            </GlassTabBar>
          </div>
          <div
            className="ph-find"
            data-compact={folded ? "" : undefined}
            data-grown={searchLayer.mounted && !top ? "" : undefined}
          >
            <GlassButton radius="capsule" aria-label="Search" onClick={onSearch}>
              <SearchGlyph size={28} />
            </GlassButton>
          </div>
          <GlassSurface className="am-mini" radius="capsule" role="group" aria-label="Playing">
            <button
              type="button"
              className="am-mini-song"
              aria-label={`${current.title}, ${current.artist}`}
              onClick={() => {
                const { release } = current;
                const already = top?.kind === "release" && top.release === release;
                if (release && !already) openRelease(release);
              }}
            >
              <Cover art={{ url: current.art }} size={44} />
              <span>
                <b>{current.title}</b>
                <small>{current.artist}</small>
              </span>
            </button>
            <button
              type="button"
              className="am-mini-key"
              aria-label={playing ? "Pause" : "Play"}
              onClick={toggle}
            >
              {playing ? <PauseGlyph size={23} /> : <PlayGlyph size={23} />}
            </button>
            <button
              type="button"
              className="am-mini-key am-mini-next"
              aria-label="Next"
              onClick={next}
            >
              <NextGlyph size={24} />
            </button>
          </GlassSurface>
        </div>

        {notice && (
          <GlassSurface
            enter
            key={notice}
            className="ph-notice am-notice"
            data-look={look}
            radius="capsule"
            floating
            role="status"
          >
            {notice}
          </GlassSurface>
        )}
      </GlassScene>
      </MusicStateContext>
    </MusicActionsContext>
  );
}

const nameOf = (page: Page) =>
  page.kind === "release"
    ? page.release.title
    : page.kind === "artist"
      ? page.artist.name
      : LISTS.find((list) => list.id === page.list)!.label;
const groundFor = (page: Page) =>
  page.kind === "release"
    ? groundOf(page.release)
    : page.kind === "artist"
      ? groundOf(page.artist)
      : undefined;

/** Share and more, in one capsule. */
const PageActions = memo(function PageActions({ page }: { readonly page: Page | undefined }) {
  const { save, share, openArtist, shuffle } = useMusicActions();
  const { saved } = useMusicState();
  if (!page || page.kind === "list") return null;
  const release = page.kind === "release" ? page.release : null;
  const artist = page.kind === "artist" ? page.artist : artistOf(page.release.artistId);
  const id = release?.id ?? artist!.id;
  const link = release
    ? `https://music.apple.com/us/album/${id}`
    : `https://music.apple.com/us/artist/${id}`;
  return (
    <GlassToolbar className="am-actions" aria-label="Page">
      <GlassToolbarButton aria-label="Share" onClick={share}>
        <ShareGlyph size={23} />
      </GlassToolbarButton>
      <GlassMenu>
        <GlassMenuTrigger
          render={
            <GlassToolbarButton aria-label="More">
              <MoreGlyph size={23} />
            </GlassToolbarButton>
          }
        />
        <GlassMenuPopup aria-label="More" align="end" width={272}>
          <GlassMenuItem
            icon={saved.has(id) ? <CheckGlyph /> : release ? <PlusGlyph /> : <StarGlyph />}
            onSelect={() => save(id)}
          >
            {release
              ? saved.has(id)
                ? "Remove from Library"
                : "Add to Library"
              : saved.has(id)
                ? "Undo Favorite"
                : "Favorite"}
          </GlassMenuItem>
          {release && artist && (
            <GlassMenuItem icon={<StandGlyph />} onSelect={() => openArtist(artist)}>
              Go to Artist
            </GlassMenuItem>
          )}
          {!release && artist && (
            <GlassMenuItem icon={<PlayGlyph />} onSelect={() => shuffle(topSongsOf(artist))}>
              Play Top Songs
            </GlassMenuItem>
          )}
          <GlassMenuSeparator />
          <GlassMenuItem
            icon={<OutGlyph />}
            render={<a href={link} target="_blank" rel="noreferrer" />}
          >
            Open in Apple Music
          </GlassMenuItem>
        </GlassMenuPopup>
      </GlassMenu>
    </GlassToolbar>
  );
});

const Home = memo(function Home({ shown }: { readonly shown: boolean }) {
  const { onScroll, openRelease } = useMusicActions();
  return (
    <div
      className="ph-page am-root"
      data-shown={shown ? "" : undefined}
      inert={!shown}
      onScroll={onScroll}
    >
      <div className="am-root-head">
        <h2>Home</h2>
        <img className="ph-avatar" src="/examples/thumb/40.webp" alt="" />
      </div>
      <section className="am-section">
        <h3>Top Picks for You</h3>
        <div className="am-shelf">
          {PICKS.map(([why, release]) => {
            const art = release.tall ?? release.cover;
            return (
              <div key={release.id} className="am-pick">
                <small>{why}</small>
                <button
                  type="button"
                  className="am-card"
                  data-ink={isDark(art.color) ? "white" : "black"}
                  style={{ "--card": art.color } as CSSProperties}
                  onPointerDown={() => warm(release)}
                  onClick={(event) => openRelease(release, event.currentTarget)}
                >
                  <img
                    src={artUrl(art.url, 620, art.ratio)}
                    alt=""
                    crossOrigin="anonymous"
                    draggable={false}
                  />
                  <span>
                    <b>{release.title}</b>
                    <small>{release.artist}</small>
                    <small>{release.year}</small>
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      </section>
      <Shelf title="Recently Played">
        {PLAYED.map((release) => (
          <ReleaseTile key={release.id} release={release} />
        ))}
      </Shelf>
      <Shelf title="Artists You Follow">
        {FOLLOWED.map((artist) => (
          <ArtistTile key={artist.id} artist={artist} />
        ))}
      </Shelf>
      <Shelf title="New Releases for You">
        {NEWEST.map((release) => (
          <ReleaseTile key={release.id} release={release} />
        ))}
      </Shelf>
    </div>
  );
});

const News = memo(function News({ shown }: { readonly shown: boolean }) {
  const { onScroll, openRelease } = useMusicActions();
  return (
    <div
      className="ph-page am-root"
      data-shown={shown ? "" : undefined}
      inert={!shown}
      onScroll={onScroll}
    >
      <div className="am-root-head">
        <h2>New</h2>
      </div>
      <div className="am-shelf">
        {FEATURED.map((release) => (
          <button
            key={release.id}
            type="button"
            className="am-wide"
            onClick={(event) =>
              openRelease(release, event.currentTarget.querySelector(".am-cover") ?? undefined)
            }
          >
            <small>New Album</small>
            <b>{release.title}</b>
            <small>{release.artist}</small>
            <Cover art={artistOf(release.artistId)?.art ?? release.cover} size={353} />
          </button>
        ))}
      </div>
      <Shelf title="Best New Songs">
        {NEWS_COLUMNS.map((tunes) => (
          <TuneList key={tunes[0]!.id} tunes={tunes} />
        ))}
      </Shelf>
      <Shelf title="Everyone’s Listening To" rows={2}>
        {RELEASES.map((release) => (
          <ReleaseTile key={release.id} release={release} />
        ))}
      </Shelf>
    </div>
  );
});

const Library = memo(function Library({
  shown,
  onList,
}: {
  readonly shown: boolean;
  readonly onList: (list: ListId) => void;
}) {
  const { onScroll } = useMusicActions();
  const { saved } = useMusicState();
  return (
    <div
      className="ph-page am-root"
      data-shown={shown ? "" : undefined}
      inert={!shown}
      onScroll={onScroll}
    >
      <div className="am-root-head">
        <h2>Library</h2>
      </div>
      <ul className="am-lists">
        {LISTS.map(({ id, label, Icon }) => (
          <li key={id}>
            <button type="button" onClick={() => onList(id)}>
              <Icon size={26} />
              {label}
              <ChevronGlyph size={15} />
            </button>
          </li>
        ))}
      </ul>
      <section className="am-section">
        <h3>Recently Added</h3>
        <SavedAlbums saved={saved} />
      </section>
    </div>
  );
});

const SavedAlbums = memo(function SavedAlbums({ saved }: { readonly saved: ReadonlySet<string> }) {
  // The last one added comes first.
  const releases = useMemo(
    () =>
      [...saved]
        .map((id) => releaseOf(id))
        .filter((release): release is Release => release !== undefined)
        .reverse(),
    [saved],
  );
  return releases.length ? (
    <div className="am-grid">
      {releases.map((release) => (
        <ReleaseTile key={release.id} release={release} size={172} />
      ))}
    </div>
  ) : (
    <p className="am-none">Albums you add to your library show up here.</p>
  );
});

/** A page of the library, slid in from the right. */
const ListPage = memo(function ListPage({ list }: { readonly list: ListId }) {
  const { onScroll, openArtist } = useMusicActions();
  const { saved } = useMusicState();
  const { artists, tunes } = useMemo(() => {
    const releases = RELEASES.filter((release) => saved.has(release.id));
    const artistIds = new Set(releases.map((one) => one.artistId));
    return {
      artists:
        list === "artists"
          ? ARTISTS.filter((artist) => saved.has(artist.id) || artistIds.has(artist.id)).toSorted(
              (a, b) => a.name.localeCompare(b.name),
            )
          : [],
      tunes:
        list === "songs"
          ? releases
              .flatMap(tunesOf)
              .toSorted((a, b) =>
                a.title.localeCompare(b.title, undefined, { ignorePunctuation: true }),
              )
          : [],
    };
  }, [list, saved]);
  return (
    <div className="am-scroll am-root am-root-list" onScroll={onScroll}>
      <h2>{LISTS.find((one) => one.id === list)!.label}</h2>
      {list === "albums" ? (
        <SavedAlbums saved={saved} />
      ) : list === "songs" ? (
        <TuneList tunes={tunes} />
      ) : (
        <ul className="am-people">
          {artists.map((artist) => (
            <li key={artist.id}>
              <button
                type="button"
                onClick={(event) =>
                  openArtist(artist, event.currentTarget.querySelector(".am-cover") ?? undefined)
                }
              >
                <Cover art={artist.art} size={48} className="am-face" />
                {artist.name}
                <ChevronGlyph size={15} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
});

const Results = memo(function Results({ query }: { readonly query: string }) {
  const found = useMemo(() => lookUp(query), [query]);
  if (!query.trim())
    return (
      <div className="am-section">
        <h3>Artists</h3>
        <div className="am-grid am-grid-3">
          {ARTISTS.map((artist) => (
            <ArtistTile key={artist.id} artist={artist} />
          ))}
        </div>
      </div>
    );
  const { artists, releases, tunes } = found;
  if (!artists.length && !releases.length && !tunes.length)
    return <p className="am-none">No results for “{query.trim()}”</p>;
  return (
    <>
      {artists.length > 0 && (
        <Shelf title="Artists">
          {artists.map((artist) => (
            <ArtistTile key={artist.id} artist={artist} />
          ))}
        </Shelf>
      )}
      {releases.length > 0 && (
        <Shelf title="Albums">
          {releases.map((release) => (
            <ReleaseTile key={release.id} release={release} />
          ))}
        </Shelf>
      )}
      {tunes.length > 0 && (
        <section className="am-section">
          <h3>Songs</h3>
          <TuneList tunes={tunes} />
        </section>
      )}
    </>
  );
});
