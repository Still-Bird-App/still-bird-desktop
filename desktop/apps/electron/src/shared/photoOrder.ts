/** Ordering shared by the Electron grid and the paginated phone API. */
export type Direction = "asc" | "desc";
export type PhotoGrouping = "none" | "date" | "species" | "rating" | "order" | "family" | "genus";
export type GroupSort = "default" | "rating" | "date" | "count" | "taxonomy";
export type DatedPhoto = { capturedAt?: string | null; modifiedUnixMs?: number };
export type GroupInfo = { id: string; label: string; total: number };
export type GroupSection = GroupInfo & { start: number };
export type WithinSort = "date" | "rating" | "qualityScore" | "focusScore";
export type GroupOrder = { groupSort?: GroupSort; groupDirection?: Direction; withinSort?: WithinSort; withinDirection?: Direction };
const names = new Intl.Collator("zh-Hans", { numeric: true, sensitivity: "base" });

function captureDay(photo: DatedPhoto): string | null {
  const day = photo.capturedAt?.slice(0, 10);
  return day && /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day ? day : null;
}

/** Missing/invalid EXIF falls back to modification time; completely unknown dates stay last. */
export function captureTime(photo: DatedPhoto): number | null {
  const time = captureDay(photo) ? Date.parse(photo.capturedAt!) : NaN;
  if (Number.isFinite(time)) return time;
  return Number.isFinite(photo.modifiedUnixMs) ? photo.modifiedUnixMs! : null;
}

/** Group by the recorded capture day, independent of the phone's time zone. */
export function captureDayKey(photo: DatedPhoto): string | null {
  const day = captureDay(photo);
  if (day && Number.isFinite(Date.parse(photo.capturedAt!))) return day;
  const time = captureTime(photo);
  if (time === null) return null;
  const date = new Date(time);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function compareNullableNumbers(a: number | null, b: number | null, direction: Direction): number {
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
  return direction === "asc" ? a - b : b - a;
}

export function comparePhoto<T>(a: T, b: T, direction: Direction, info: (item: T) => { time: number | null; name: string }): number {
  const left = info(a), right = info(b);
  return compareNullableNumbers(left.time, right.time, direction) || names.compare(left.name, right.name);
}

/** Groupings by a level of the bird taxonomy, which can list their groups in taxonomic order. */
export function taxonomicGrouping(grouping: PhotoGrouping): grouping is "order" | "family" | "genus" | "species" {
  return grouping === "order" || grouping === "family" || grouping === "genus" || grouping === "species";
}

/** Older clients used "default" or a metric from another grouping mode. */
export function resolveGroupSort(grouping: PhotoGrouping, sort?: GroupSort): Exclude<GroupSort, "default"> {
  if (grouping === "date" || grouping === "rating") {
    if (!sort || sort === "default" || sort === grouping) return grouping;
  }
  if (taxonomicGrouping(grouping)) {
    if (sort === "taxonomy" || sort === "count") return sort;
    // Species groups were listed by photo count before taxonomic order existed.
    return grouping === "species" ? "count" : "taxonomy";
  }
  return "count";
}

/** Aggregates are computed from the full filtered, collapsed set before pagination. */
export function groupPhotos<T>(items: readonly T[], options: GroupOrder & {
  grouping: Exclude<PhotoGrouping, "none">;
  /** `rank` places a taxonomic group in the taxonomic sequence. */
  info: (item: T) => { key: string | null; label: string; rank?: number; time: number | null; rating: number; previousPosition?: number; qualityScore?: number | null; focusScore?: number | null; name: string };
}): { items: T[]; sections: GroupSection[] } {
  const groups = new Map<string | null, { key: string | null; label: string; rank?: number; items: T[] }>();
  for (const item of items) {
    const info = options.info(item);
    const group = groups.get(info.key);
    if (!group) groups.set(info.key, { ...info, items: [item] });
    else group.items.push(item);
  }
  const sort = resolveGroupSort(options.grouping, options.groupSort);
  const direction = options.groupDirection ?? "desc";
  const factor = direction === "asc" ? 1 : -1;
  const sorted = [...groups.values()].sort((a, b) => {
    if (a.key === null || b.key === null) return a.key === b.key ? 0 : a.key === null ? 1 : -1;
    // Taxonomic order reads from the top of the tree whichever way groups are otherwise sorted.
    if (sort === "taxonomy") return (a.rank ?? Infinity) - (b.rank ?? Infinity) || names.compare(a.label, b.label) || a.key.localeCompare(b.key);
    const order = factor * (sort === "count" ? a.items.length - b.items.length :
      sort === "rating" ? Number(a.key) - Number(b.key) : a.key.localeCompare(b.key));
    return order || names.compare(a.label, b.label) || a.key.localeCompare(b.key);
  });
  const ordered: T[] = [], sections: GroupSection[] = [];
  for (const group of sorted) {
    // Omitted for legacy API clients, which retain the original scan order.
    if (options.withinSort || options.withinDirection) {
      const direction = options.withinDirection ?? "desc";
      group.items.sort((a, b) => {
        const left = options.info(a), right = options.info(b);
        const metric = options.withinSort;
        if (metric === "qualityScore" || metric === "focusScore") {
          return compareNullableNumbers(left[metric] ?? null, right[metric] ?? null, direction) ||
            compareNullableNumbers(left.previousPosition ?? null, right.previousPosition ?? null, "asc");
        }
        const rating = options.withinSort === "rating" ? left.rating - right.rating : 0;
        return (direction === "asc" ? rating : -rating) ||
          compareNullableNumbers(left.time, right.time, direction) || names.compare(left.name, right.name);
      });
    }
    sections.push({ id: group.key ?? "", label: group.label, total: group.items.length, start: ordered.length });
    for (const item of group.items) ordered.push(item);
  }
  return { items: ordered, sections };
}
