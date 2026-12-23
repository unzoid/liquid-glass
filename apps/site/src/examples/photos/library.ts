import { PICTURES } from "./pictures";

export interface Item {
  /** Unique in the library; a picture can appear more than once. */
  readonly key: number;
  readonly picture: number;
  readonly aspect: number;
  readonly color: string;
  readonly label: string;
  /** When it was added to the library, which is also its order. */
  readonly date: Date;
  /** When it was taken: earlier, for photos other people shared. */
  readonly captured: Date;
  /** Seconds, for a video. */
  readonly seconds: number | null;
  readonly edited: boolean;
  readonly shared: boolean;
  readonly inAlbum: boolean;
}

export type FilterId =
  | "all"
  | "favorites"
  | "edited"
  | "shared"
  | "mine"
  | "no-album"
  | "photos"
  | "videos";

const COUNT = 240;
const NEWEST = new Date(2026, 11, 21, 20, 21);

/** The same shuffle on every visit, so the library looks lived in but never changes. */
function shuffled(length: number, seed: number): number[] {
  const order = Array.from({ length }, (_, i) => i);
  let state = seed;
  for (let i = length - 1; i > 0; i--) {
    state = (state * 48271) % 2147483647;
    const j = state % (i + 1);
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  return order;
}

/** The same day, between breakfast and nightfall: when people take photos. */
function daytime(date: Date): Date {
  const minutes = 8 * 60 + ((date.getHours() * 60 + date.getMinutes()) * 13) / 24;
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, minutes);
}

/** Oldest first, as the Library lists them; photos thin out the further back they go. */
export const LIBRARY: readonly Item[] = (() => {
  const orders = [
    shuffled(PICTURES.length, 11),
    shuffled(PICTURES.length, 5),
    shuffled(PICTURES.length, 83),
  ];
  return Array.from({ length: COUNT }, (_, i): Item => {
    const back = COUNT - 1 - i;
    const [picture, aspect, color, label] =
      PICTURES[orders[Math.floor(back / PICTURES.length)]![back % PICTURES.length]!]!;
    const date = daytime(new Date(NEWEST.getTime() - 0.04 * back ** 1.9 * 86_400_000));
    return {
      key: i,
      picture,
      aspect,
      color,
      label,
      date,
      captured: back % 9 === 4 ? new Date(date.getTime() - (2 + (back % 17)) * 86_400_000) : date,
      seconds: back % 7 === 3 ? 4 + ((back * 37) % 56) : null,
      edited: back % 6 === 1,
      shared: back % 9 === 4,
      inAlbum: back % 4 !== 0,
    };
  });
})();

export const FIRST_FAVORITES: ReadonlySet<number> = new Set(
  LIBRARY.filter((item) => item.key % 11 === 2).map((item) => item.key),
);

export function matches(item: Item, filter: FilterId, favorites: ReadonlySet<number>): boolean {
  switch (filter) {
    case "all":
      return true;
    case "favorites":
      return favorites.has(item.key);
    case "edited":
      return item.edited;
    case "shared":
      return item.shared;
    case "mine":
      return !item.shared;
    case "no-album":
      return !item.inAlbum;
    case "photos":
      return item.seconds === null;
    case "videos":
      return item.seconds !== null;
  }
}

export const thumbOf = (picture: number) => `/examples/thumb/${picture}.webp`;
export const fullOf = (picture: number) => `/examples/full/${picture}.webp`;

export const clockOf = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const day = (date: Date, year = false) =>
  `${SHORT_MONTHS[date.getMonth()]} ${date.getDate()}${year ? `, ${date.getFullYear()}` : ""}`;

/** "Dec 2 – 19, 2026", as the Library titles what is on screen. */
export function rangeOf(from: Date, to: Date): string {
  if (
    from.getFullYear() === to.getFullYear() &&
    from.getMonth() === to.getMonth() &&
    from.getDate() === to.getDate()
  )
    return day(to, true);
  if (from.getFullYear() !== to.getFullYear()) return `${day(from, true)} – ${day(to, true)}`;
  if (from.getMonth() !== to.getMonth()) return `${day(from)} – ${day(to, true)}`;
  return `${day(from)} – ${to.getDate()}, ${to.getFullYear()}`;
}

export interface Period {
  readonly id: string;
  readonly title: string;
  readonly cover: Item;
  /** The newest item in the period. */
  readonly last: Item;
}

/** One card per year or month, oldest first. */
export function periodsOf(items: readonly Item[], by: "years" | "months"): Period[] {
  const periods = new Map<string, Item[]>();
  for (const item of items) {
    const id =
      by === "years"
        ? String(item.date.getFullYear())
        : `${item.date.getFullYear()}-${item.date.getMonth()}`;
    const list = periods.get(id);
    if (list) list.push(item);
    else periods.set(id, [item]);
  }
  return [...periods].map(([id, list]) => {
    const wide = list.filter((item) => item.aspect > 1.2);
    const cover = (wide.length ? wide : list)[Math.floor((wide.length || list.length) / 2)]!;
    return {
      id,
      cover,
      last: list.at(-1)!,
      title:
        by === "years"
          ? id
          : list[0]!.date.toLocaleDateString("en-US", { month: "short", year: "numeric" }),
    };
  });
}

export interface Album {
  readonly title: string;
  readonly subtitle?: string;
  readonly cover: Item;
  readonly items: readonly Item[];
}

/** The first item in the library with each of these labels, in this order. */
function album(title: string, labels: string, subtitle?: string): Album {
  const items = labels
    .split(",")
    .map((label) => LIBRARY.findLast((item) => item.label === label.trim()))
    .filter((item) => item !== undefined);
  return { title, subtitle, cover: items[0]!, items };
}

export const MEMORIES: readonly Album[] = [
  album(
    "Dunes",
    "red dunes, desert dunes, sand dunes, desert dune, desert road, turquoise beach, palm trees",
    "OVER THE YEARS",
  ),
  album(
    "High Places",
    "alpine peaks, snowy ridge, cable cars, mountain lake, mountain range, snowy mountain, mountain road, hill and clouds",
    "BEST OF 2026",
  ),
  album(
    "After Dark",
    "city signs at night, bridge at dusk, street at night, city lights, night lights, city at night, concert lights, bridge at night",
    "NIGHTS OUT",
  ),
  album(
    "By the Water",
    "sunset over the sea, red boat, harbour boat, canal, canal boats, pier, sea cliffs, bay and city",
    "TRIPS",
  ),
];

export const ALBUMS: readonly Album[] = [
  album(
    "Road Trips",
    "camper van, desert road, two vintage cars, vintage car, classic cars, mountain road, sunlit road, road at sunset",
  ),
  album("Cafés", "coffee cup, tea, cafe table, cafe with plants, red mug, honey"),
  album(
    "Canals",
    "canal boats, canal, colourful houses, old town skyline, cobbled alley, bicycle by a lake",
  ),
  album(
    "Garden",
    "water lily, purple flower, cherry blossom, pink blossom, dandelion, leaf with dew, potted cactus",
  ),
  album("Old Things", "old camera, guitar, red tricycle, old door, dream catcher, vintage car"),
];

export const PETS: readonly Album[] = [
  album("Pepper", "puppy, cat, highland cow"),
  album("Milo", "cat, puppy"),
  album("Wild", "leopard, pelicans on a pier, seagull, highland cow, cows on grass"),
];

export const FEATURED: readonly Album[] = [
  album("Featured", "hot air balloon, blue forest, sunset field"),
  album("Featured", "forest at dusk, misty valley, train in fog"),
  album("Featured", "island village, sea cliffs, turquoise beach"),
  album("Featured", "autumn leaves, forest path, green forest"),
];
