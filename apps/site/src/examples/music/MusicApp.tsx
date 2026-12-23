import {
  GlassButton,
  GlassPopover,
  GlassPopoverPopup,
  GlassPopoverTrigger,
  GlassScene,
  GlassSearchField,
  GlassSlider,
  GlassSurface,
  GlassSwitch,
} from "@moerat/liquid-glass/react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import type { ExampleAppProps } from "../registry";
import { createStage, springCss } from "../spring";
import type { SpringSpec } from "../spring";
import {
  BackGlyph,
  NextGlyph,
  PauseGlyph,
  PlayGlyph,
  QueueGlyph,
  ShuffleGlyph,
  SpeakerGlyph,
  TuneGlyph,
} from "../symbols";
import { ProgressiveBlur } from "../ProgressiveBlur";
import { fileOf, find, lengthOf, SONGS, TERMS } from "./albums";
import type { Album, Song } from "./albums";
import { createDeck } from "./deck";
import type { Deck, Sound } from "./deck";
import "./music.css";

const OPEN: SpringSpec = { damping: 0.86, response: 0.46 };
const CLOSE: SpringSpec = { damping: 0.95, response: 0.4 };
const SOFT = springCss({ damping: 0.9, response: 0.4 });
const FIRST_SOUND: Sound = { volume: 0.8, bass: 0.5, treble: 0.5, slowed: false, reverb: false };

interface Track {
  readonly song: Song;
  readonly album: Album;
}

/** From this song on, then around to the ones before it. */
function queueFrom(song: Song): readonly Track[] {
  const at = SONGS.findIndex((track) => track.song.id === song.id);
  return [...SONGS.slice(at), ...SONGS.slice(0, at)];
}

/** What is on, and the deck that plays it. */
function usePlayer() {
  const [queue, setQueue] = useState<readonly Track[]>(SONGS);
  const [at, setAt] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [now, setNow] = useState(0);
  const [sound, setSound] = useState(FIRST_SOUND);
  const deck = useRef<Deck | null>(null);
  const latest = useRef({ queue, at, sound });
  useLayoutEffect(() => {
    latest.current = { queue, at, sound };
    deck.current?.tune(sound);
  }, [at, queue, sound]);

  const start = useCallback((list: readonly Track[], index: number, from = 0) => {
    deck.current ??= createDeck(latest.current.sound, {
      end: () => {
        const { queue: rest, at: last } = latest.current;
        start(rest, (last + 1) % rest.length);
      },
      stop: () => setPlaying(false),
    });
    deck.current.play(fileOf(list[index]!.song), from);
    setQueue(list);
    setAt(index);
    setNow(from);
    setPlaying(true);
  }, []);
  const pause = useCallback(() => {
    deck.current?.pause();
    setPlaying(false);
  }, []);
  useEffect(() => {
    if (!playing) return;
    const id = window.setInterval(() => setNow(deck.current?.time() ?? 0), 250);
    return () => window.clearInterval(id);
  }, [playing]);
  useEffect(
    () => () => {
      deck.current?.close();
      deck.current = null;
    },
    [],
  );

  const skip = (by: 1 | -1) => {
    // Back starts the song over first, once it is under way.
    const next = by < 0 && now > 3 ? at : (at + by + queue.length) % queue.length;
    if (playing) start(queue, next);
    else {
      setAt(next);
      setNow(0);
    }
  };
  const seek = (seconds: number) => {
    if (playing) start(queue, at, seconds);
    else setNow(seconds);
  };
  const toggle = () => (playing ? pause() : start(queue, at, now));
  return { ...queue[at]!, queue, at, playing, now, sound, setSound, start, skip, seek, toggle };
}

export default function MusicApp({ appearance }: ExampleAppProps) {
  const player = usePlayer();
  const { song, album, playing, toggle } = player;
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState<Album | null>(null);
  const [closing, setClosing] = useState(false);
  /** Something has scrolled up under the controls at the top. */
  const [under, setUnder] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const albums = useMemo(() => find(query), [query]);
  const open = shown !== null && !closing;

  // Space plays and pauses, unless what has the focus uses it itself.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const el = event.target instanceof Element ? event.target : null;
      if (event.key !== " " || event.defaultPrevented) return;
      if (el !== document.body && !root.current?.contains(el)) return;
      if (el?.closest("a, button, input, [role='slider'], [role='dialog']")) return;
      event.preventDefault();
      toggle();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle]);

  // In full screen on a phone, the browser's bars take the page's color: see examples.css.
  useEffect(() => {
    const page = document.documentElement;
    const ground = appearance === "light" ? "22%, #fafafa" : "34%, #101012";
    page.style.setProperty("--app-bg", `color-mix(in oklab, ${album.tone} ${ground})`);
    return () => void page.style.removeProperty("--app-bg");
  }, [album.tone, appearance]);

  const { start, queue, at } = player;
  const upcoming = useMemo(() => queue.slice(at + 1, at + 7), [queue, at]);
  const pickUpcoming = useCallback((i: number) => start(queue, at + 1 + i), [start, queue, at]);

  const show = (next: Album) => {
    setUnder(false);
    setClosing(false);
    setShown(next);
  };

  return (
    <GlassScene
      ref={root}
      className="mu"
      appearance={appearance}
      data-look={appearance}
      style={
        {
          "--mu-tone": album.tone,
          "--soft": SOFT.easing,
          "--soft-t": SOFT.duration,
        } as CSSProperties
      }
    >
      <div
        ref={page}
        className="mu-page"
        inert={shown !== null}
        onScroll={(event) => setUnder(event.currentTarget.scrollTop > 12)}
      >
        <h2>Records</h2>
        {albums.length ? (
          <div className="mu-shelf">
            {albums.map((one) => (
              <button
                key={one.id}
                type="button"
                className="mu-album"
                data-album={one.id}
                onClick={() => show(one)}
              >
                <Sleeve album={one} out={shown?.id === one.id} />
                <b>
                  {one.id === album.id && playing && <Bars moving />}
                  {one.title}
                </b>
                <small>{one.artist}</small>
              </button>
            ))}
          </div>
        ) : (
          <p className="mu-none">Nothing here is called “{query.trim()}”.</p>
        )}
      </div>

      {shown && (
        <Record
          key={shown.id}
          album={shown}
          page={page}
          closing={closing}
          onScroll={(top) => setUnder(top > 12)}
          onClosed={() => {
            setShown(null);
            setClosing(false);
            setUnder((page.current?.scrollTop ?? 0) > 12);
          }}
          onClose={() => setClosing(true)}
          current={song.id}
          playing={playing}
          onPlay={(picked) => player.start(queueFrom(picked), 0)}
          onShuffle={() => {
            const mixed = shown.songs.map((one) => ({ song: one, album: shown }));
            for (let i = mixed.length - 1; i > 0; i--) {
              const j = Math.floor(Math.random() * (i + 1));
              [mixed[i], mixed[j]] = [mixed[j]!, mixed[i]!];
            }
            const rest = queueFrom(shown.songs.at(-1)!).filter(
              (track) => track.album.id !== shown.id,
            );
            player.start([...mixed, ...rest], 0);
          }}
          onToggle={toggle}
        />
      )}

      <ProgressiveBlur
        className="mu-edge"
        blur={14}
        hold={40}
        tint="color-mix(in srgb, var(--bg) 78%, transparent)"
        shown={under && !closing}
      />
      <div className="mu-top">
        <GlassButton
          className="mu-round mu-back"
          radius="capsule"
          aria-label="All records"
          data-shown={open ? "" : undefined}
          inert={!open}
          onClick={() => setClosing(true)}
        >
          <BackGlyph size={22} />
        </GlassButton>
        <GlassSearchField
          className="mu-search"
          label="Search records"
          placeholder="Search"
          value={query}
          onValueChange={(next) => {
            setQuery(next);
            if (shown) setClosing(true);
          }}
        />
        <SoundPopover sound={player.sound} onChange={player.setSound} />
        <QueuePopover tracks={upcoming} onPick={pickUpcoming} />
      </div>

      <PlayerBar player={player} onShow={() => show(album)} />
    </GlassScene>
  );
}

/** A record's sleeve: its picture with the title set on it, at any size. */
const Sleeve = memo(function Sleeve({
  album,
  small = false,
  out = false,
}: {
  readonly album: Album;
  readonly small?: boolean;
  /** Its place on the shelf stays empty while it is open. */
  readonly out?: boolean;
}) {
  return (
    <span
      className="mu-cover"
      data-small={small ? "" : undefined}
      style={{ backgroundColor: album.tone, visibility: out ? "hidden" : undefined }}
    >
      <img
        src={`/examples/${small ? "thumb" : "full"}/${album.picture}.webp`}
        alt=""
        loading={small ? undefined : "lazy"}
        decoding="async"
        draggable={false}
        style={{ objectPosition: small ? undefined : album.crop }}
      />
      {!small && album.sleeve !== "plain" && (
        <span className="mu-type" data-set={album.sleeve} aria-hidden="true">
          <b>{album.title}</b>
          <i>{album.artist}</i>
        </span>
      )}
    </span>
  );
});

/** Three bars that move while it plays. */
function Bars({ moving }: { readonly moving: boolean }) {
  return (
    <span className="mu-bars" data-moving={moving ? "" : undefined} aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  );
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** An open record: its sleeve comes off the shelf, and goes back to it. */
function Record({
  album,
  page,
  closing,
  onScroll,
  onClosed,
  onClose,
  current,
  playing,
  onPlay,
  onShuffle,
  onToggle,
}: {
  readonly album: Album;
  readonly page: React.RefObject<HTMLDivElement | null>;
  readonly closing: boolean;
  readonly onScroll: (top: number) => void;
  readonly onClosed: () => void;
  readonly onClose: () => void;
  readonly current: string;
  readonly playing: boolean;
  readonly onPlay: (song: Song) => void;
  readonly onShuffle: () => void;
  readonly onToggle: () => void;
}) {
  const sheet = useRef<HTMLDivElement>(null);
  const sleeve = useRef<HTMLDivElement>(null);
  const words = useRef<HTMLDivElement>(null);
  const from = useRef({ x: 0, y: 0, scale: 0.6, found: false });
  const [stage] = useState(() =>
    createStage({ out: 0 }, ({ out }) => {
      const { x, y, scale, found } = from.current;
      const seen = Math.min(1, Math.max(0, out));
      return [
        [
          sleeve.current,
          {
            transform: `translate(${mix(x, 0, out)}px,${mix(y, 0, out)}px) scale(${mix(scale, 1, out)})`,
            opacity: found ? 1 : seen,
          },
        ],
        [
          words.current,
          { transform: `translateX(${28 * (1 - out)}px)`, opacity: Math.max(0, seen * 2.5 - 1.5) },
        ],
        [page.current, { transform: `scale(${1 - 0.04 * out})`, opacity: 1 - seen }],
      ];
    }),
  );

  /** Where its place on the shelf is, seen from where the open sleeve rests. */
  const measure = useCallback(() => {
    const el = sleeve.current;
    const scroller = sheet.current;
    const shelf = page.current;
    if (!el || !scroller || !shelf) return;
    const cover = shelf.querySelector<HTMLElement>(`[data-album="${album.id}"] .mu-cover`);
    let x = 0;
    let y = 0;
    for (
      let node: HTMLElement | null = cover;
      node && node !== shelf;
      node = node.offsetParent as HTMLElement | null
    ) {
      x += node.offsetLeft;
      y += node.offsetTop;
    }
    from.current = cover
      ? {
          x: x - el.offsetLeft,
          y: y - shelf.scrollTop - (el.offsetTop - scroller.scrollTop),
          scale: cover.offsetWidth / el.offsetWidth,
          found: true,
        }
      : { x: el.offsetWidth * 0.1, y: el.offsetWidth * 0.1, scale: 0.8, found: false };
  }, [album.id, page]);

  useLayoutEffect(() => {
    const shelf = page.current;
    measure();
    stage.draw();
    void stage.to({ out: 1 }, OPEN);
    return () => {
      stage.stop();
      if (shelf) shelf.style.transform = shelf.style.opacity = "";
    };
  }, [measure, page, stage]);

  const closed = useRef(onClosed);
  closed.current = onClosed;
  useLayoutEffect(() => {
    if (!closing) return;
    measure();
    void stage.to({ out: 0 }, CLOSE).then(() => closed.current());
  }, [closing, measure, stage]);

  const mine = album.songs.some((song) => song.id === current);
  return (
    <div
      ref={sheet}
      className="mu-record"
      role="dialog"
      aria-label={album.title}
      inert={closing}
      onScroll={(event) => onScroll(event.currentTarget.scrollTop)}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        onClose();
      }}
    >
      <div ref={sleeve} className="mu-record-sleeve">
        <Sleeve album={album} />
      </div>
      <div ref={words} className="mu-record-words">
        <h2>{album.title}</h2>
        <p>
          {album.artist} · {album.year}
        </p>
        <div className="mu-record-keys">
          <button
            type="button"
            className="mu-play"
            autoFocus
            onClick={() => (mine ? onToggle() : onPlay(album.songs[0]!))}
          >
            {mine && playing ? <PauseGlyph size={20} /> : <PlayGlyph size={20} />}
            {mine && playing ? "Pause" : "Play"}
          </button>
          {album.songs.length > 1 && (
            <button type="button" className="mu-play" data-quiet="" onClick={onShuffle}>
              <ShuffleGlyph size={20} /> Shuffle
            </button>
          )}
        </div>
        <ol>
          {album.songs.map((song, i) => (
            <li key={song.id}>
              <button
                type="button"
                className="mu-song"
                aria-current={song.id === current ? "true" : undefined}
                onClick={() => (song.id === current ? onToggle() : onPlay(song))}
              >
                <span>{song.id === current ? <Bars moving={playing} /> : i + 1}</span>
                <b>{song.title}</b>
                <small>{lengthOf(song.seconds)}</small>
              </button>
            </li>
          ))}
        </ol>
        {album.note && <p>{album.note}</p>}
        <p className="mu-credit">
          <a href={album.source} target="_blank" rel="noreferrer">
            Source
          </a>
          <a href={TERMS[album.terms]} target="_blank" rel="noreferrer">
            {album.terms}
          </a>
        </p>
      </div>
    </div>
  );
}

const SoundPopover = memo(function SoundPopover({
  sound,
  onChange,
}: {
  readonly sound: Sound;
  readonly onChange: (sound: Sound) => void;
}) {
  const level = (key: "bass" | "treble", label: string) => {
    const text = (value: number) => {
      const steps = Math.round((value - 0.5) * 20);
      return steps > 0 ? `+${steps}` : steps < 0 ? `−${-steps}` : "0";
    };
    return (
      <label className="mu-level">
        <span>
          {label} <small>{text(sound[key])}</small>
        </span>
        <GlassSlider
          aria-label={label}
          value={sound[key] * 100}
          step={0}
          getValueText={(value) => text(value / 100)}
          onValueChange={(value) => onChange({ ...sound, [key]: value / 100 })}
        />
      </label>
    );
  };
  const part = (key: "slowed" | "reverb", label: string) => (
    <div className="mu-part">
      <span>{label}</span>
      <GlassSwitch
        aria-label={label}
        checked={sound[key]}
        onCheckedChange={(on) => onChange({ ...sound, [key]: on })}
      />
    </div>
  );
  return (
    <GlassPopover>
      <GlassPopoverTrigger className="mu-round" radius="capsule" aria-label="Sound">
        <TuneGlyph size={24} />
      </GlassPopoverTrigger>
      <GlassPopoverPopup
        aria-label="Sound"
        className="mu-pop"
        side="bottom"
        align="end"
        width={280}
        autoFocus={false}
      >
        {level("bass", "Bass")}
        {level("treble", "Treble")}
        {part("slowed", "Slowed")}
        {part("reverb", "Reverb")}
      </GlassPopoverPopup>
    </GlassPopover>
  );
});

const QueuePopover = memo(function QueuePopover({
  tracks,
  onPick,
}: {
  readonly tracks: readonly Track[];
  readonly onPick: (index: number) => void;
}) {
  return (
    <GlassPopover>
      <GlassPopoverTrigger className="mu-round" radius="capsule" aria-label="Up next">
        <QueueGlyph size={23} />
      </GlassPopoverTrigger>
      <GlassPopoverPopup
        aria-label="Up next"
        className="mu-pop mu-pop-queue"
        side="bottom"
        align="end"
        width={300}
        autoFocus={false}
      >
        <h3>Up Next</h3>
        <ol>
          {tracks.map(({ song, album }, i) => (
            <li key={song.id}>
              <button type="button" className="mu-next" onClick={() => onPick(i)}>
                <Sleeve album={album} small />
                <span>
                  <b>{song.title}</b>
                  <small>{album.artist}</small>
                </span>
              </button>
            </li>
          ))}
        </ol>
      </GlassPopoverPopup>
    </GlassPopover>
  );
});

function PlayerBar({
  player,
  onShow,
}: {
  readonly player: ReturnType<typeof usePlayer>;
  readonly onShow: () => void;
}) {
  const { song, album, playing, now, sound, setSound, skip, seek, toggle } = player;
  /** The time under the thumb while it is dragged: the song only jumps once it is let go. */
  const [held, setHeld] = useState<number | null>(null);
  const shown = Math.min(song.seconds, held ?? now);
  return (
    <GlassSurface className="mu-bar" radius={32} floating role="group" aria-label="Player">
      <div className="mu-keys">
        <button type="button" className="mu-key" aria-label="Previous" onClick={() => skip(-1)}>
          <NextGlyph size={26} className="mu-flip" />
        </button>
        <button
          type="button"
          className="mu-key mu-key-main"
          aria-label={playing ? "Pause" : "Play"}
          onClick={toggle}
        >
          {playing ? <PauseGlyph size={32} /> : <PlayGlyph size={32} />}
        </button>
        <button type="button" className="mu-key" aria-label="Next" onClick={() => skip(1)}>
          <NextGlyph size={26} />
        </button>
      </div>
      <button type="button" className="mu-now" aria-label={`Open ${album.title}`} onClick={onShow}>
        <Sleeve album={album} small />
        <span>
          <b>{song.title}</b>
          <small>{album.artist}</small>
        </span>
      </button>
      <div className="mu-time">
        <span>{lengthOf(shown)}</span>
        <GlassSlider
          key={song.id}
          aria-label="Time"
          max={song.seconds}
          step={0}
          value={shown}
          getValueText={lengthOf}
          onValueChange={setHeld}
          onValueCommit={(seconds) => {
            setHeld(null);
            seek(seconds);
          }}
          tint="currentColor"
        />
        <span>-{lengthOf(song.seconds - shown)}</span>
      </div>
      <div className="mu-volume">
        <SpeakerGlyph size={21} />
        <GlassSlider
          aria-label="Volume"
          value={sound.volume * 100}
          step={0}
          getValueText={(value) => `${Math.round(value)}%`}
          onValueChange={(value) => setSound({ ...sound, volume: value / 100 })}
          tint="currentColor"
        />
      </div>
    </GlassSurface>
  );
}
