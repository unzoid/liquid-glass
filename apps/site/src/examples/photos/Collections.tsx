import {
  GlassButton,
  GlassMenu,
  GlassMenuItem,
  GlassMenuPopup,
  GlassMenuTrigger,
} from "@moerat/liquid-glass/react";
import type { MouseEvent } from "react";
import { BackGlyph, ChevronGlyph, DownGlyph, HeartFillGlyph, MoreGlyph } from "../symbols";
import { memo, useMemo, useState } from "react";
import { ProgressiveBlur } from "../ProgressiveBlur";
import { Grid } from "./Grid";
import { ALBUMS, FEATURED, fullOf, LIBRARY, MEMORIES, PETS, thumbOf } from "./library";
import type { Album, Item } from "./library";

const PINNED: readonly (Album & { readonly mark?: "heart" })[] = [
  {
    title: "Favorites",
    cover: LIBRARY.at(-9)!,
    items: LIBRARY.filter((item) => item.key % 11 === 2).slice(-18),
    mark: "heart",
  },
  { title: "Recently Saved", cover: LIBRARY.at(-2)!, items: LIBRARY.slice(-24) },
  {
    title: "Videos",
    cover: LIBRARY.at(-32)!,
    items: LIBRARY.filter((item) => item.seconds !== null).slice(-24),
  },
];

const SECTIONS = [
  { title: "Memories", albums: MEMORIES },
  { title: "Pinned", albums: PINNED },
  { title: "Albums", albums: ALBUMS },
  { title: "Pets", albums: PETS },
  { title: "Featured Photos", albums: FEATURED },
] as const;

function Section({
  title,
  albums,
  size,
  open,
  onToggle,
  onOpen,
}: {
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly title: string;
  readonly albums: readonly (Album & { readonly mark?: "heart" })[];
  readonly size: "large" | "small";
  readonly onOpen: (album: Album) => void;
}) {
  return (
    <section className="ph-section" data-open={open ? "" : undefined}>
      <div className="ph-section-head">
        <h3>
          {title} <ChevronGlyph size={16} />
        </h3>
        <button
          type="button"
          className="ph-chip"
          aria-label={open ? `Hide ${title}` : `Show ${title}`}
          aria-expanded={open}
          onClick={onToggle}
        >
          <DownGlyph size={15} />
        </button>
      </div>
      <div className="ph-shelf-clip" inert={!open}>
        <div className="ph-shelf" data-size={size}>
          {albums.map((album, i) => (
            <button key={i} type="button" className="ph-tile" onClick={() => onOpen(album)}>
              <img
                src={size === "large" ? fullOf(album.cover.picture) : thumbOf(album.cover.picture)}
                alt=""
                loading="lazy"
                decoding="async"
                draggable={false}
              />
              {album.title !== "Featured" && (
                <span className="ph-tile-name">
                  {album.title}
                  {album.subtitle && <small>{album.subtitle}</small>}
                </span>
              )}
              {album.mark && (
                <span className="ph-tile-mark">
                  <HeartFillGlyph size={19} />
                </span>
              )}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

export const Collections = memo(function Collections({
  shown,
  inert,
  avatar,
  onOpen,
}: {
  readonly shown: boolean;
  readonly inert: boolean;
  readonly avatar: string;
  readonly onOpen: (album: Album) => void;
}) {
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const toggle = (title: string) => {
    const next = new Set(closed);
    if (!next.delete(title)) next.add(title);
    setClosed(next);
  };
  return (
    <div className="ph-page ph-collections" data-shown={shown ? "" : undefined} inert={inert}>
      <div className="ph-collections-head">
        <h2>Collections</h2>
        <GlassMenu>
          <GlassMenuTrigger
            className="ph-round44"
            radius="capsule"
            aria-label="Collections options"
          >
            <MoreGlyph size={24} />
          </GlassMenuTrigger>
          <GlassMenuPopup aria-label="Collections options" align="end" width={210}>
            <GlassMenuItem disabled={!closed.size} onSelect={() => setClosed(new Set())}>
              Expand All
            </GlassMenuItem>
            <GlassMenuItem
              disabled={closed.size === SECTIONS.length}
              onSelect={() => setClosed(new Set(SECTIONS.map((section) => section.title)))}
            >
              Collapse All
            </GlassMenuItem>
          </GlassMenuPopup>
        </GlassMenu>
        <img className="ph-avatar" src={avatar} alt="" />
      </div>
      {SECTIONS.map(({ title, albums }) => (
        <Section
          key={title}
          title={title}
          albums={albums}
          size={title === "Memories" ? "large" : "small"}
          open={!closed.has(title)}
          onToggle={() => toggle(title)}
          onOpen={onOpen}
        />
      ))}
    </div>
  );
});

/** One album's photos, pushed in from the right over the page it came from. */
export function AlbumPage({
  album,
  deleted,
  shown,
  favorites,
  open,
  onBack,
  onOpen,
}: {
  readonly album: Album;
  readonly deleted: ReadonlySet<number>;
  readonly shown: boolean;
  readonly favorites: ReadonlySet<number>;
  readonly open: number | null;
  readonly onBack: () => void;
  readonly onOpen: (items: readonly Item[], key: number) => void;
}) {
  const items = useMemo(
    () => album.items.filter((item) => !deleted.has(item.key)),
    [album, deleted],
  );
  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    const cell = (event.target as Element).closest<HTMLElement>("[data-key]");
    if (cell) onOpen(items, Number(cell.dataset.key));
  };
  return (
    <div className="ph-album" data-shown={shown ? "" : undefined} inert={!shown || open !== null}>
      <div className="ph-album-scroll" onClick={onClick}>
        <div className="ph-album-cover">
          <img src={fullOf(album.cover.picture)} alt="" draggable={false} />
          <ProgressiveBlur side="bottom" blur={16} hold={25} tint="rgb(0 0 0 / 0.5)" />
          <h2>
            {album.title}
            <small>
              {items.length} {items.length === 1 ? "Item" : "Items"}
            </small>
          </h2>
        </div>
        <Grid items={items} columns={3} favorites={favorites} open={open} />
      </div>
      <GlassButton
        className="ph-round44 ph-album-back"
        radius="capsule"
        aria-label="Back"
        onClick={onBack}
      >
        <BackGlyph size={24} />
      </GlassButton>
    </div>
  );
}
