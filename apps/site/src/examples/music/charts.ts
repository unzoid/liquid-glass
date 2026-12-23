import data from "./charts.json";

/** A picture on Apple's servers, asked for at the size it is shown. */
export interface Art {
  readonly url: string;
  readonly ratio: number;
  /** The colors Apple takes from it: a ground to put it on, and a text color for that ground. */
  readonly color: string;
  readonly ink: string;
  /** Where a tall picture starts to turn into its ground, from the bottom. */
  readonly fade?: number;
}

export interface Release {
  readonly id: string;
  readonly title: string;
  readonly artist: string;
  readonly artistId: string;
  readonly genre: string;
  readonly year: number;
  readonly explicit?: boolean;
  readonly badges: readonly string[];
  readonly cover: Art;
  /** The cover drawn to fill a phone's width, if it has one. */
  readonly tall?: Art;
  /** The same as a short film, as HLS. */
  readonly motion?: string;
  /** Its date, its length and its owner. */
  readonly about: readonly string[];
  readonly tracks: readonly Track[];
}

export interface Track {
  readonly title: string;
  readonly seconds: number;
  readonly explicit: boolean;
  readonly popular: boolean;
}

export interface Artist {
  readonly id: string;
  readonly name: string;
  readonly art: Art;
  readonly songs: readonly {
    readonly title: string;
    readonly from: string;
    readonly art: string;
    readonly explicit: boolean;
  }[];
}

/** A song as the player and the lists show it, wherever it is from. */
export interface Tune {
  readonly id: string;
  readonly title: string;
  readonly artist: string;
  readonly art: string;
  readonly seconds: number;
  readonly explicit: boolean;
  /** Shown under it in place of the artist: the album it is from. */
  readonly note?: string;
  readonly release?: Release;
}

/** Collected from Apple Music's public pages by scripts/charts.mjs. */
export const RELEASES: readonly Release[] = data.albums.map((album) => ({
  ...(album as unknown as Release),
  tracks: (album.tracks as [string, number, number][]).map(([title, seconds, flags]) => ({
    title,
    seconds,
    explicit: (flags & 1) > 0,
    popular: (flags & 2) > 0,
  })),
}));

export const ARTISTS: readonly Artist[] = data.artists.map((artist) => ({
  ...artist,
  songs: (artist.songs as [string, string, string, number][]).map(
    ([title, from, art, explicit]) => ({ title, from, art, explicit: explicit > 0 }),
  ),
}));

const BY_ID = new Map(RELEASES.map((release) => [release.id, release]));
const ARTIST_BY_ID = new Map(ARTISTS.map((artist) => [artist.id, artist]));
const RELEASES_BY_ARTIST = new Map<string, Release[]>();
for (const release of RELEASES) {
  const list = RELEASES_BY_ARTIST.get(release.artistId);
  if (list) list.push(release);
  else RELEASES_BY_ARTIST.set(release.artistId, [release]);
}
const EMPTY_RELEASES: readonly Release[] = [];
export const releaseOf = (id: string) => BY_ID.get(id)!;
export const artistOf = (id: string) => ARTIST_BY_ID.get(id);
export const releasesBy = (id: string): readonly Release[] =>
  RELEASES_BY_ARTIST.get(id) ?? EMPTY_RELEASES;

export const artUrl = (url: string, width: number, ratio = 1) =>
  `https://is1-ssl.mzstatic.com/image/thumb/${url}/${Math.round(width)}x${Math.round(width / ratio)}bb.webp`;

/** Whether white text reads better on a color than black. */
export function isDark(color: string): boolean {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16) / 255) as [
    number,
    number,
    number,
  ];
  return 0.299 * r + 0.587 * g + 0.114 * b < 0.56;
}

const TUNES_CACHE = new WeakMap<Release, readonly Tune[]>();
export const tunesOf = (release: Release): readonly Tune[] => {
  let cached = TUNES_CACHE.get(release);
  if (!cached) {
    cached = release.tracks.map((track, i) => ({
      ...track,
      id: `${release.id}-${i}`,
      artist: release.artist,
      art: release.cover.url,
      release,
    }));
    TUNES_CACHE.set(release, cached);
  }
  return cached;
};

const TOP_SONGS_CACHE = new WeakMap<Artist, readonly Tune[]>();
export const topSongsOf = (artist: Artist): readonly Tune[] => {
  let cached = TOP_SONGS_CACHE.get(artist);
  if (!cached) {
    const artistReleases = releasesBy(artist.id);
    cached = artist.songs.map(({ from, ...song }, i) => ({
      ...song,
      note: from,
      id: `${artist.id}-${i}`,
      artist: artist.name,
      seconds: 200,
      release: artistReleases.find((release) => from.startsWith(release.title)),
    }));
    TOP_SONGS_CACHE.set(artist, cached);
  }
  return cached;
};

const words = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .split(/\s+/)
    .filter(Boolean);

/** Everything that holds all the words typed. Accents and capitals don't matter. */
export function lookUp(query: string) {
  const typed = words(query);
  const has = (...text: string[]) => {
    const all = words(text.join(" ")).join(" ");
    return typed.length > 0 && typed.every((word) => all.includes(word));
  };
  return {
    artists: ARTISTS.filter((artist) => has(artist.name)),
    releases: RELEASES.filter((release) => has(release.title, release.artist)),
    tunes: RELEASES.flatMap(tunesOf)
      .filter((tune) => has(tune.title, tune.artist))
      .slice(0, 20),
  };
}
