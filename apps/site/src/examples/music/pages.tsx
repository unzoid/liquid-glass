import {
  GlassMenu,
  GlassMenuActions,
  GlassMenuItem,
  GlassMenuPopup,
  GlassMenuSeparator,
  GlassMenuTrigger,
} from "@moerat/liquid-glass/react";
import {
  createContext,
  memo,
  startTransition,
  use,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode, UIEvent } from "react";
import { paintMelt } from "../melt";
import { fade, ProgressiveBlur } from "../ProgressiveBlur";
import {
  AddGlyph,
  CheckGlyph,
  ChevronGlyph,
  LosslessGlyph,
  MoreGlyph,
  PauseGlyph,
  PlayGlyph,
  PlusGlyph,
  RemoveGlyph,
  SendGlyph,
  ShuffleGlyph,
  StandGlyph,
  StarGlyph,
  TrackGlyph,
} from "../symbols";
import { artistOf, artUrl, isDark, RELEASES, releasesBy, topSongsOf, tunesOf } from "./charts";
import type { Art, Artist, Release, Tune } from "./charts";

/** Stable actions shared by every page without re-rendering when playback or library state changes. */
export interface MusicActions {
  readonly play: (tunes: readonly Tune[], at?: number) => void;
  readonly shuffle: (tunes: readonly Tune[]) => void;
  readonly toggle: () => void;
  readonly share: () => void;
  readonly save: (id: string) => void;
  /** Open a page out of the element that was tapped, or from the side without one. */
  readonly openRelease: (release: Release, from?: Element) => void;
  readonly openArtist: (artist: Artist, from?: Element) => void;
  readonly onScroll: (event: UIEvent<HTMLElement>) => void;
}
/** Playback and saved-library state, subscribed to only by components that display it. */
export interface MusicState {
  readonly current: Tune;
  readonly playing: boolean;
  readonly saved: ReadonlySet<string>;
}
export const MusicActionsContext = createContext<MusicActions | null>(null);
export const MusicStateContext = createContext<MusicState | null>(null);
export const useMusicActions = () => use(MusicActionsContext)!;
export const useMusicState = () => use(MusicStateContext)!;

/** A picture from Apple, on its own color until it is here. */
export const Cover = memo(function Cover({
  art,
  size,
  className = "",
  children,
}: {
  readonly art: Pick<Art, "url"> & Partial<Art>;
  /** Its width in points. */
  readonly size: number;
  readonly className?: string;
  readonly children?: ReactNode;
}) {
  return (
    <span className={`am-cover ${className}`} style={{ backgroundColor: art.color }}>
      <img
        src={artUrl(art.url, size * 2.6, art.ratio)}
        alt=""
        crossOrigin="anonymous"
        loading="lazy"
        decoding="async"
        draggable={false}
      />
      {children}
    </span>
  );
});

const Explicit = () => (
  <span className="am-e" role="img" aria-label="Explicit">
    E
  </span>
);

/** Three bars that move while it plays. */
const Bars = ({ moving }: { readonly moving: boolean }) => (
  <span className="mu-bars" data-moving={moving ? "" : undefined} aria-hidden="true">
    <i />
    <i />
    <i />
  </span>
);

const TuneMenu = memo(function TuneMenu({
  tune,
  here,
}: {
  readonly tune: Tune;
  readonly here?: Release;
}) {
  const { save, share, openRelease, openArtist } = useMusicActions();
  const { saved } = useMusicState();
  const { release } = tune;
  const artist = release && artistOf(release.artistId);
  return (
    <GlassMenu>
      <GlassMenuTrigger
        render={
          <button type="button" className="am-more" aria-label={`More for ${tune.title}`}>
            <MoreGlyph size={20} />
          </button>
        }
      />
      <GlassMenuPopup
        aria-label={tune.title}
        side="auto"
        align="end"
        offset={4}
        alignOffset={5}
        width={250}
      >
        <GlassMenuActions aria-label={tune.title}>
          <GlassMenuItem
            icon={saved.has(tune.id) ? <RemoveGlyph /> : <AddGlyph />}
            onSelect={() => save(tune.id)}
          >
            {saved.has(tune.id) ? "Remove" : "Add to Library"}
          </GlassMenuItem>
          <GlassMenuItem icon={<SendGlyph />} onSelect={share}>
            Share
          </GlassMenuItem>
        </GlassMenuActions>
        {((release && release !== here) || artist) && <GlassMenuSeparator />}
        {release && release !== here && (
          <GlassMenuItem
            icon={<TrackGlyph />}
            subtitle={release.title}
            onSelect={() => openRelease(release)}
          >
            Go to Album
          </GlassMenuItem>
        )}
        {artist && (
          <GlassMenuItem icon={<StandGlyph />} onSelect={() => openArtist(artist)}>
            Go to Artist
          </GlassMenuItem>
        )}
      </GlassMenuPopup>
    </GlassMenu>
  );
});

/** Songs with their covers. */
export const TuneList = memo(function TuneList({ tunes }: { readonly tunes: readonly Tune[] }) {
  const { play, toggle } = useMusicActions();
  const { current, playing } = useMusicState();
  return (
    <ul className="am-tunes">
      {tunes.map((tune, i) => (
        <li key={tune.id}>
          <button
            type="button"
            className="am-tune"
            onClick={() => (tune.id === current.id ? toggle() : play(tunes, i))}
          >
            <Cover art={{ url: tune.art }} size={48}>
              {tune.id === current.id && (
                <span className="am-cover-on">
                  <Bars moving={playing} />
                </span>
              )}
            </Cover>
            <span>
              <b>
                <span>{tune.title}</span>
                {tune.explicit && <Explicit />}
              </b>
              <small>{tune.note ?? tune.artist}</small>
            </span>
          </button>
          <TuneMenu tune={tune} />
        </li>
      ))}
    </ul>
  );
});

export const ReleaseTile = memo(function ReleaseTile({
  release,
  size = 160,
}: {
  readonly release: Release;
  readonly size?: number;
}) {
  const { openRelease } = useMusicActions();
  return (
    <button
      type="button"
      className="am-tile"
      onPointerDown={() => warm(release)}
      onClick={(event) =>
        openRelease(release, event.currentTarget.querySelector(".am-cover") ?? undefined)
      }
    >
      <Cover art={release.cover} size={size} />
      <b>
        <span>{release.title}</span>
        {release.explicit && <Explicit />}
      </b>
      <small>{release.artist}</small>
    </button>
  );
});

export const ArtistTile = memo(function ArtistTile({ artist }: { readonly artist: Artist }) {
  const { openArtist } = useMusicActions();
  return (
    <button
      type="button"
      className="am-tile am-tile-face"
      onClick={(event) =>
        openArtist(artist, event.currentTarget.querySelector(".am-cover") ?? undefined)
      }
    >
      <Cover art={artist.art} size={116} className="am-face" />
      <b>
        <span>{artist.name}</span>
      </b>
    </button>
  );
});

export const Shelf = memo(function Shelf({
  title,
  children,
  rows,
}: {
  readonly title: string;
  readonly children: ReactNode;
  /** Several rows that scroll together. */
  readonly rows?: number;
}) {
  return (
    <section className="am-section">
      <h3>
        {title} <ChevronGlyph size={16} />
      </h3>
      <div className="am-shelf" data-rows={rows}>
        {children}
      </div>
    </section>
  );
});

const HERO = 393;
const INSET = 248;
const heroOf = ({ tall, cover }: Release) =>
  tall ? artUrl(tall.url, HERO * 2.4, tall.ratio) : artUrl(cover.url, INSET * 2.6);
/** Asked for as the finger comes down, the picture is there once the page has opened. */
export const warm = (release: Release) => {
  const image = new Image();
  image.crossOrigin = "anonymous";
  image.src = heroOf(release);
};

/** The cover as a short film, where the browser plays Apple's format. The still stays under it. */
function Motion({ src }: { readonly src: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const [on, setOn] = useState(false);
  useEffect(() => {
    const el = video.current;
    if (!el || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (!el.canPlayType("application/vnd.apple.mpegurl")) return;
    const play = () => void el.play().catch(() => {});
    // Once the page has opened.
    let id = window.setTimeout(() => {
      el.src = src;
      play();
    }, 700);
    // It stands still while the page moves, when nobody can tell, and once it has left the
    // screen: on a phone, what it takes to play is missing from the scroll.
    const page = el.closest(".am-scroll");
    const onScroll = () => {
      if (!el.src) return;
      if (!el.paused) el.pause();
      window.clearTimeout(id);
      id = window.setTimeout(() => {
        if (page && page.scrollTop < el.offsetHeight) play();
      }, 200);
    };
    page?.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      page?.removeEventListener("scroll", onScroll);
      window.clearTimeout(id);
      el.removeAttribute("src");
      el.load();
    };
  }, [src]);
  return (
    <video
      ref={video}
      data-lg-ignore=""
      data-shown={on ? "" : undefined}
      muted
      loop
      playsInline
      disablePictureInPicture
      onPlaying={() => setOn(true)}
    />
  );
}

const TINT = { background: fade("var(--page)", "bottom") };

/** A page's picture, over the smaller one it grew out of until it is here. It melts into the page. */
function Picture({
  src,
  still,
  motion,
  melt,
  hold,
}: {
  readonly src: string;
  readonly still?: string;
  readonly motion?: string;
  /** How much of its height it takes to melt, and how much of that is all blur, %. */
  readonly melt: number;
  readonly hold: number;
}) {
  const [here, setHere] = useState(false);
  const small = useRef<HTMLCanvasElement>(null);
  const large = useRef<HTMLCanvasElement>(null);
  const shown = here || !still ? "" : undefined;
  return (
    <>
      {still && (
        <img
          src={still}
          alt=""
          crossOrigin="anonymous"
          decoding="sync"
          onLoad={(event) => small.current && paintMelt(small.current, event.currentTarget, hold)}
        />
      )}
      <img
        src={src}
        alt=""
        crossOrigin="anonymous"
        draggable={false}
        data-shown={shown}
        onLoad={(event) => {
          if (large.current) paintMelt(large.current, event.currentTarget, hold);
          setHere(true);
        }}
      />
      {motion && <Motion src={motion} />}
      <div className="am-melt" style={{ height: `${melt}%` }}>
        {still && <canvas ref={small} data-lg-ignore="" />}
        <canvas ref={large} data-lg-ignore="" data-shown={shown} />
        <i style={TINT} />
      </div>
    </>
  );
}

/** A page's scroller: what the title and the blur over it do as it scrolls. */
function PageScroll({
  title,
  past,
  children,
}: {
  readonly title: string;
  /** Scrolled this far, the title is off the screen and the bar shows it. */
  readonly past: number;
  readonly children: ReactNode;
}) {
  const { onScroll } = useMusicActions();
  const [gone, setGone] = useState(false);
  const goneRef = useRef(false);
  const scroller = useRef<HTMLDivElement>(null);
  const heroRef = useRef<HTMLElement | null>(null);
  const stretched = useRef(false);
  return (
    <>
      <div
        ref={scroller}
        className="am-scroll"
        onScroll={(event) => {
          onScroll(event);
          const el = event.currentTarget;
          const { scrollTop } = el;
          const nextGone = scrollTop > past;
          if (goneRef.current !== nextGone) {
            goneRef.current = nextGone;
            setGone(nextGone);
          }
          // Pulled down past its start, the picture stretches to fill what opens above it.
          if (scrollTop < 0) {
            heroRef.current ??= el.querySelector<HTMLElement>(".am-hero-art");
            const hero = heroRef.current;
            if (hero) {
              hero.style.transform = `translateY(${scrollTop}px) scale(${1 - scrollTop / hero.offsetHeight})`;
              stretched.current = true;
            }
          } else if (stretched.current && heroRef.current) {
            heroRef.current.style.transform = "";
            stretched.current = false;
          }
        }}
      >
        {children}
      </div>
      <ProgressiveBlur
        className="am-edge"
        blur={14}
        hold={40}
        tint="color-mix(in srgb, var(--page) 80%, transparent)"
        shown={gone}
      />
      <p className="am-bar-title" data-shown={gone ? "" : undefined} aria-hidden="true">
        {title}
      </p>
    </>
  );
}

interface Opened {
  readonly still?: string;
}

/** The songs that fit under the picture. */
const FIRST = 8;
/** False while a page opens: what is further down can wait until that has gone smoothly. */
function useOpened(): boolean {
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    const id = window.setTimeout(() => startTransition(() => setOpened(true)), 620);
    return () => window.clearTimeout(id);
  }, []);
  return opened;
}

export const ReleasePage = memo(function ReleasePage({
  release,
  still,
}: Opened & { readonly release: Release }) {
  const { play, shuffle, toggle, save, openArtist } = useMusicActions();
  const { current, playing, saved } = useMusicState();
  const opened = useOpened();
  const { tall, cover } = release;
  const tunes = tunesOf(release);
  const mine = current.release === release && tunes.some((tune) => tune.id === current.id);
  const artist = artistOf(release.artistId);
  const { others, like } = useMemo(() => {
    const othersList = releasesBy(release.artistId).filter((one) => one !== release);
    const likeList = RELEASES.filter((one) => one !== release && !othersList.includes(one))
      .toSorted((a, b) => Number(b.genre === release.genre) - Number(a.genre === release.genre))
      .slice(0, 8);
    return { others: othersList, like: likeList };
  }, [release]);
  return (
    <PageScroll title={release.title} past={400}>
      <header className="am-hero" data-tall={tall ? "" : undefined}>
        <div className="am-hero-art">
          {tall ? (
            <Picture
              src={heroOf(release)}
              still={still}
              motion={release.motion}
              melt={Math.max(0.4, tall.fade ?? 0) * 100}
              hold={18}
            />
          ) : (
            <Cover art={cover} size={INSET} className="am-inset" />
          )}
        </div>
        <div className="am-intro" data-fine="">
          <h2>{release.title}</h2>
          <button
            type="button"
            className="am-by"
            onClick={() => artist && openArtist(artist)}
            disabled={!artist}
          >
            {release.artist}
          </button>
          <p>
            {release.genre} · {release.year}
            {release.badges.map((badge) => (
              <span key={badge}>
                {" · "}
                {badge === "Lossless" && <LosslessGlyph size={11} />} {badge}
              </span>
            ))}
          </p>
          <div className="am-keys">
            <button
              type="button"
              className="am-key"
              aria-label="Shuffle"
              onClick={() => shuffle(tunes)}
            >
              <ShuffleGlyph size={22} />
            </button>
            <button
              type="button"
              className="am-play"
              onClick={() => (mine ? toggle() : play(tunes))}
            >
              {mine && playing ? <PauseGlyph size={19} /> : <PlayGlyph size={19} />}
              {mine && playing ? "Pause" : "Play"}
            </button>
            <button
              type="button"
              className="am-key"
              aria-label={saved.has(release.id) ? "Remove from Library" : "Add to Library"}
              onClick={() => save(release.id)}
            >
              {saved.has(release.id) ? <CheckGlyph size={20} /> : <PlusGlyph size={20} />}
            </button>
          </div>
        </div>
      </header>
      <div data-fine="">
        <ol className="am-tracks">
          {tunes.slice(0, opened ? undefined : FIRST).map((tune, i) => (
            <li key={tune.id} data-popular={release.tracks[i]!.popular ? "" : undefined}>
              <button
                type="button"
                className="am-track"
                aria-current={mine && tune.id === current.id ? "true" : undefined}
                onClick={() => (mine && tune.id === current.id ? toggle() : play(tunes, i))}
              >
                <span>{mine && tune.id === current.id ? <Bars moving={playing} /> : i + 1}</span>
                <b>
                  <span>{tune.title}</span>
                  {tune.explicit && <Explicit />}
                </b>
              </button>
              <TuneMenu tune={tune} here={release} />
            </li>
          ))}
        </ol>
        {opened && (
          <>
            <p className="am-about">{release.about.join("\n")}</p>
            {others.length > 0 && (
              <Shelf title={`More by ${release.artist}`}>
                {others.map((one) => (
                  <ReleaseTile key={one.id} release={one} />
                ))}
              </Shelf>
            )}
            <Shelf title="You Might Also Like">
              {like.map((one) => (
                <ReleaseTile key={one.id} release={one} />
              ))}
            </Shelf>
          </>
        )}
      </div>
    </PageScroll>
  );
});

export const ArtistPage = memo(function ArtistPage({
  artist,
  still,
}: Opened & { readonly artist: Artist }) {
  const { play, shuffle, save, openRelease, toggle } = useMusicActions();
  const { saved, current, playing } = useMusicState();
  const opened = useOpened();
  const songs = topSongsOf(artist);
  const releases = releasesBy(artist.id);
  const latest = useMemo(
    () => releases.toSorted((a, b) => b.year - a.year)[0],
    [releases],
  );
  const mine = songs.some((song) => song.id === current.id);
  return (
    <PageScroll title={artist.name} past={330}>
      <header className="am-hero am-hero-artist">
        <div className="am-hero-art">
          <Picture src={artUrl(artist.art.url, 1100)} still={still} melt={46} hold={10} />
        </div>
        <div className="am-intro" data-fine="">
          <h2>{artist.name}</h2>
          <div className="am-keys">
            <button
              type="button"
              className="am-key"
              aria-label="Shuffle"
              onClick={() => shuffle(songs)}
            >
              <ShuffleGlyph size={22} />
            </button>
            <button
              type="button"
              className="am-play"
              aria-label={mine && playing ? "Pause" : "Play"}
              onClick={() => (mine ? toggle() : play(songs))}
            >
              {mine && playing ? <PauseGlyph size={32} /> : <PlayGlyph size={32} />}
            </button>
            <button
              type="button"
              className="am-key"
              aria-label="Favorite"
              aria-pressed={saved.has(artist.id)}
              onClick={() => save(artist.id)}
            >
              <StarGlyph size={22} />
            </button>
          </div>
        </div>
      </header>
      <div data-fine="">
        {latest && (
          <div className="am-latest">
            <button
              type="button"
              onPointerDown={() => warm(latest)}
              onClick={(event) =>
                openRelease(latest, event.currentTarget.querySelector(".am-cover") ?? undefined)
              }
            >
              <Cover art={latest.cover} size={90} />
              <span>
                <small>{latest.about[0]}</small>
                <b>
                  <span>{latest.title}</span>
                  {latest.explicit && <Explicit />}
                </b>
                <small>{latest.tracks.length} songs</small>
              </span>
            </button>
            <button
              type="button"
              className="am-key"
              aria-label={saved.has(latest.id) ? "Remove from Library" : "Add to Library"}
              onClick={() => save(latest.id)}
            >
              {saved.has(latest.id) ? <CheckGlyph size={16} /> : <PlusGlyph size={16} />}
            </button>
          </div>
        )}
        <section className="am-section">
          <h3>
            Top Songs <ChevronGlyph size={16} />
          </h3>
          <TuneList tunes={songs} />
        </section>
        {opened && (
          <Shelf title="Albums">
            {releases.map((one) => (
              <ReleaseTile key={one.id} release={one} />
            ))}
          </Shelf>
        )}
      </div>
    </PageScroll>
  );
});

/** The color of a page, and the glass and text that go on it. */
export function groundOf(page: Release | Artist): { color: string; look: "light" | "dark" } {
  const art = "tracks" in page ? (page.tall ?? page.cover) : page.art;
  return { color: art.color, look: isDark(art.color) ? "dark" : "light" };
}
