import { captureTime, captureDayKey, comparePhoto, groupPhotos, taxonomicGrouping, type PhotoGrouping, type GroupOrder, type GroupSection } from "../../../shared/photoOrder";
import { placeBird, taxonGroup, taxonOf } from "../../../shared/birdTaxonomy";
import { folderTitle, type BirdInsight } from "./browse";
import { chineseName, familyName, genusName, localBirdName, orderName } from "./birdNames";
import { compareRanks, framesBestFirst, type BurstIndex, type FrameRank } from "./bursts";
import { dayLabel, inRange, photoDay, type DateRange } from "./dates";
import type { GridState } from "./shortcuts";
import { locale, plural, t } from "@/lib/i18n";

export { photoTime } from "./dates";

const fileNames = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export type SortOrder = "name" | "date" | "date_asc" | "size" | "rating" | "quality";
export type BrowseFile = {
  bytes: number;
  modifiedUnixMs: number;
  capturedAt?: string | null;
  media?: "photo" | "video";
};
export type BrowseOptions = GroupOrder & {
  grouping?: PhotoGrouping;
  previousPositions?: ReadonlyMap<string, number>;
  search?: string;
  sort?: SortOrder;
  files?: Readonly<Record<string, BrowseFile>>;
  /** Only photos taken on these days. */
  dateRange?: DateRange | null;
  bursts?: BurstIndex | null;
  /** Show each burst as one card: its cover frame. */
  collapseBursts?: boolean;
  /** Technical rank of a frame, for burst order and covers. */
  rank?: (path: string) => FrameRank | null;
};

/** Short species list, matching the Mac sidebar before "Show more". */
export const BIRD_ROW_LIMIT = 8;
export const UNKNOWN_BIRD = "Unknown bird";

export type LibraryView =
  | { kind: "all" }
  | { kind: "birdsDetected" }
  | { kind: "noBird" }
  | { kind: "notFavorites" }
  | { kind: "favorites" }
  | { kind: "trash" }
  | { kind: "best" }
  | { kind: "recommendedDelete" }
  | { kind: "bursts" }
  | { kind: "burst"; id: string }
  | { kind: "videos" }
  | { kind: "day"; day: string }
  | { kind: "rating"; rating: number }
  | { kind: "species"; label: string };

export type SpeciesCount = {
  label: string;
  count: number;
};

export type LibraryCounts = {
  all: number;
  birdsDetected: number;
  noBird: number;
  favorites: number;
  trash: number;
  best: number;
  recommendedDelete: number;
  bursts: number;
  videos: number;
  species: SpeciesCount[];
  ratings: number[];
  /** Species label to its eBird code, for display names. */
  codes: Record<string, string>;
};

export type IdentifyProgress = {
  done: number;
  total: number;
};

/** A found bird is any result except "No bird found", including an uncertain species. */
export function isFoundBird(insight: BirdInsight | undefined): insight is BirdInsight {
  return Boolean(insight && insight.speciesAnalyzed !== false && insight.level !== "noBird" && insight.label.trim());
}

function detectedBird(insight: BirdInsight | undefined): boolean {
  return Boolean(insight?.birdBox || (isFoundBird(insight) && !insight.manual));
}

function noBirdFound(insight: BirdInsight | undefined): boolean {
  return insight?.level === "noBird";
}

export function libraryCounts(
  library: GridState,
  birds: Readonly<Record<string, BirdInsight>>,
  options: Pick<BrowseOptions, "files" | "bursts" | "rank"> = {},
): LibraryCounts {
  const total = library.paths?.length ?? library.count;
  let birdsDetected = 0;
  let noBird = 0;
  let favorites = 0;
  let trash = 0;
  let best = 0;
  let recommendedDelete = 0;
  let videos = 0;
  const ratings = Array<number>(6).fill(0);
  const species = new Map<string, number>();
  const codes: Record<string, string> = {};
  for (let index = 0; index < total; index += 1) {
    ratings[library.ratings[index] ?? 0] += 1;
    const mark = library.marks[index] ?? "none";
    if (mark === "keep") favorites += 1;
    if (mark === "trash") trash += 1;
    const path = library.paths?.[index] ?? "";
    if (options.files?.[path]?.media === "video") videos += 1;
    const insight = birdAt(library, index, birds);
    if (detectedBird(insight)) birdsDetected += 1;
    if (noBirdFound(insight)) noBird += 1;
    if (insight?.recommended && strongestInBurst(path, birds, options)) best += 1;
    if (insight?.recommendedDelete) recommendedDelete += 1;
    if (!isFoundBird(insight)) continue;
    species.set(insight.label, (species.get(insight.label) ?? 0) + 1);
    if (insight.speciesCode) codes[insight.label] = insight.speciesCode;
  }
  return {
    all: total,
    birdsDetected,
    noBird,
    favorites,
    trash,
    best,
    recommendedDelete,
    bursts: options.bursts?.bursts.length ?? 0,
    videos,
    ratings,
    species: sortSpecies(species),
    codes,
  };
}

/** Recommended shots keep only the strongest qualifying frame of each burst. */
function strongestInBurst(
  path: string,
  birds: Readonly<Record<string, BirdInsight>>,
  options: Pick<BrowseOptions, "bursts" | "rank">,
): boolean {
  const burst = options.bursts?.byPath.get(path);
  const rank = options.rank;
  if (!burst || !rank) return true;
  const own = rank(path);
  if (!own) return true;
  return !burst.frames.some((other, index) => {
    if (other === path || !birds[other]?.recommended) return false;
    const theirs = rank(other);
    if (!theirs) return false;
    const order = compareRanks(theirs, own);
    return order > 0 || (order === 0 && index < burst.frames.indexOf(path));
  });
}

/** Most-photographed names first. "Unknown bird" stays last, as it does on Mac. */
function sortSpecies(counts: ReadonlyMap<string, number>): SpeciesCount[] {
  return [...counts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((left, right) => {
      const leftUnknown = left.label === UNKNOWN_BIRD;
      const rightUnknown = right.label === UNKNOWN_BIRD;
      if (leftUnknown !== rightUnknown) return leftUnknown ? 1 : -1;
      if (left.count !== right.count) return right.count - left.count;
      return left.label.localeCompare(right.label, undefined, { sensitivity: "base" });
    });
}

export function visibleSpecies(
  species: readonly SpeciesCount[],
  selected: string | null,
  showAll: boolean,
  limit = BIRD_ROW_LIMIT,
): SpeciesCount[] {
  if (showAll || species.length <= limit) return species.slice();
  return species.filter((bird, index) => index < limit || bird.label === selected);
}

export function showBurstCovers(view: LibraryView, options: BrowseOptions): boolean {
  return Boolean(options.collapseBursts && options.bursts && !options.search?.trim() &&
    view.kind !== "burst" && view.kind !== "bursts" && view.kind !== "recommendedDelete");
}

export function visibleIndices(
  library: GridState,
  view: LibraryView,
  birds: Readonly<Record<string, BirdInsight>>,
  options: BrowseOptions = {},
): number[] {
  return orderedPhotos(library, view, birds, options).items;
}

function orderedPhotos(
  library: GridState,
  view: LibraryView,
  birds: Readonly<Record<string, BirdInsight>>,
  options: BrowseOptions,
): { items: number[]; sections?: GroupSection[] } {
  const total = library.paths?.length ?? library.count;
  const indices: number[] = [];
  const query = options.search?.trim().toLocaleLowerCase() ?? "";
  const collapse = showBurstCovers(view, options);
  for (let index = 0; index < total; index += 1) {
    const insight = birdAt(library, index, birds);
    const path = library.paths?.[index] ?? "";
    const searchable = [library.names?.[index], insight?.label, insight?.scientificName, chineseName(insight?.speciesCode)]
      .join(" ")
      .toLocaleLowerCase();
    if (!matchesIndex(library, index, view, birds, options)) continue;
    if (query && !searchable.includes(query)) continue;
    if (options.dateRange) {
      const file = options.files?.[path];
      if (!file || !inRange(photoDay(file), options.dateRange)) continue;
    }
    if (collapse) {
      const burst = options.bursts!.byPath.get(path);
      if (burst && options.bursts!.cover.get(burst.id) !== path) continue;
    }
    if (view.kind === "best" && !strongestInBurst(path, birds, options)) continue;
    indices.push(index);
  }
  if (view.kind === "bursts") {
    const byPath = new Map(indices.map(index => [library.paths?.[index], index]));
    const items: number[] = [];
    const sections: GroupSection[] = [];
    for (const burst of options.bursts?.bursts ?? []) {
      const start = items.length;
      for (const path of burst.frames) {
        const index = byPath.get(path);
        if (index !== undefined) items.push(index);
      }
      if (items.length > start) {
        sections.push({ id: burst.id, label: library.names?.[items[start]] ?? t("Burst"), start, total: items.length - start });
      }
    }
    return { items, sections };
  }
  if (view.kind === "burst" && options.bursts && options.sort !== "date" && options.sort !== "date_asc") {
    const burst = options.bursts.bursts.find((item) => item.id === view.id);
    if (burst) {
      const order = new Map(framesBestFirst(burst, options.rank ?? (() => null)).map((path, position) => [path, position]));
      return { items: indices.sort((a, b) => (order.get(library.paths?.[a] ?? "") ?? 0) - (order.get(library.paths?.[b] ?? "") ?? 0)) };
    }
  }
  if (options.grouping && options.grouping !== "none" && view.kind !== "burst") {
    return groupedIndices(indices, library, birds, options);
  }
  const file = (index: number) => options.files?.[library.paths?.[index] ?? ""];
  if (options.sort === "date" || options.sort === "date_asc") {
    return { items: indices.sort((a, b) => comparePhoto(a, b, options.sort === "date_asc" ? "asc" : "desc",
      index => ({ time: captureTime(file(index) ?? {}), name: library.names?.[index] ?? "" })) || a - b) };
  }
  const value = (index: number): number => {
    switch (options.sort) {
      case "size": return file(index)?.bytes ?? 0;
      case "rating": return library.ratings[index] ?? 0;
      case "quality": return birdAt(library, index, birds)?.qualityScore ?? -1;
      default: return 0;
    }
  };
  const values = new Map(indices.map((index) => [index, value(index)]));
  return { items: indices.sort((a, b) => values.get(b)! - values.get(a)! ||
    fileNames.compare(library.names?.[a] ?? "", library.names?.[b] ?? "") || a - b) };
}

function groupedIndices(indices: readonly number[], library: GridState, birds: Readonly<Record<string, BirdInsight>>, options: BrowseOptions) {
  const grouping = options.grouping as Exclude<PhotoGrouping, "none">;
  return groupPhotos(indices, { ...options, grouping, withinDirection: options.withinDirection ?? "desc", info: index => {
    const path = library.paths?.[index] ?? "";
    const file = options.files?.[path] ?? {};
    const bird = birds[path];
    const rating = library.ratings[index] ?? 0;
    const placement = taxonomicGrouping(grouping) && bird?.speciesAnalyzed !== false ? placeBird(bird) : undefined;
    let key: string | null, label: string, rank: number | undefined;
    if (grouping === "date") [key, label] = [captureDayKey(file), captureDayKey(file) ?? t("Unknown capture date")];
    else if (grouping === "rating") [key, label] = [String(rating), plural(rating, "{count} star", "{count} stars")];
    else if (grouping === "species") {
      key = bird?.speciesCode || null;
      label = key ? localBirdName(bird?.label ?? key, key) : t("Unidentified species");
      rank = taxonOf(key)?.rank;
    } else {
      const group = taxonGroup(placement, grouping);
      key = group?.key ?? null;
      rank = group?.rank;
      label = !placement || !group ? t("Unclassified")
        : grouping === "order" ? orderName(placement.order) : grouping === "family" ? familyName(placement.family)
        : placement.genus ? genusName(placement.genus) : group.key;
    }
    return { key, label, rank,
      previousPosition: options.previousPositions?.get(path),
      qualityScore: bird?.qualityScore, focusScore: bird?.focusScore, time: captureTime(file), rating, name: library.names?.[index] ?? "" };
  } });
}

export function visibleGrid(
  library: GridState,
  view: LibraryView,
  birds: Readonly<Record<string, BirdInsight>>,
  options: BrowseOptions = {},
): GridState {
  const { items: indices, sections } = orderedPhotos(library, view, birds, options);
  const focusPos = indices.indexOf(library.focus);
  const focus = focusPos >= 0 ? focusPos : 0;
  return {
    groups: sections,
    count: indices.length,
    columns: library.columns,
    focus,
    preview: library.preview && focusPos >= 0,
    ratings: indices.map((index) => library.ratings[index] ?? 0),
    marks: indices.map((index) => library.marks[index] ?? "none"),
    selected: indices.map((index) => library.selected[index] ?? false),
    names: library.names ? indices.map((index) => library.names?.[index] ?? "") : undefined,
    paths: library.paths ? indices.map((index) => library.paths?.[index] ?? "") : undefined,
  };
}

/** Keep keyboard focus on a photo that is still in the current sidebar view. */
export function retargetFocus(
  library: GridState,
  view: LibraryView,
  birds: Readonly<Record<string, BirdInsight>>,
  options: BrowseOptions = {},
): GridState {
  const indices = visibleIndices(library, view, birds, options);
  if (indices.includes(library.focus)) return library;
  if (indices.length === 0) return library.preview ? { ...library, preview: false } : library;
  const nearest = indices.find((index) => index >= library.focus) ?? indices[indices.length - 1];
  return { ...library, focus: nearest, preview: false };
}

/** Write a shortcut applied to the filtered grid back onto the full library. */
export function commitVisibleChange(
  library: GridState,
  nextVisible: GridState,
  view: LibraryView,
  birds: Readonly<Record<string, BirdInsight>>,
  options: BrowseOptions = {},
): GridState {
  const ratings = library.ratings.slice();
  const marks = library.marks.slice();
  const selected = library.selected.slice();
  const paths = library.paths ?? [];
  nextVisible.paths?.forEach((path, index) => {
    const libraryIndex = paths.indexOf(path);
    if (libraryIndex < 0) return;
    ratings[libraryIndex] = nextVisible.ratings[index] ?? 0;
    marks[libraryIndex] = nextVisible.marks[index] ?? "none";
    selected[libraryIndex] = nextVisible.selected[index] ?? false;
  });
  const focusPath = nextVisible.paths?.[nextVisible.focus];
  const focusIndex = focusPath ? paths.indexOf(focusPath) : -1;
  return retargetFocus(
    {
      ...library,
      ratings,
      marks,
      selected,
      focus: focusIndex >= 0 ? focusIndex : library.focus,
      preview: nextVisible.preview,
    },
    view,
    birds,
    options,
  );
}

export function reviewChanges(before: GridState, after: GridState) {
  return (before.paths ?? []).flatMap((path, index) => {
    const rating = before.ratings[index] ?? 0;
    const mark = before.marks[index] ?? "none";
    return rating === after.ratings[index] && mark === after.marks[index] ? [] : [{ path, index, rating, mark }];
  });
}

export function workspaceTitle(view: LibraryView, folderPath: string | null, codes: Record<string, string> = {}): string {
  if (!folderPath) return t("Library");
  switch (view.kind) {
    case "all":
      return folderTitle(folderPath);
    case "rating":
      if (view.rating === 0) return t("Unrated");
      return plural(view.rating, "{count} star", "{count} stars");
    case "birdsDetected":
      return t("Birds detected");
    case "noBird":
      return t("No bird found");
    case "notFavorites":
      return t("Not favorited");
    case "favorites":
      return t("Favorites");
    case "trash":
      return t("For Trash");
    case "recommendedDelete":
      return t("Recommended for deletion");
    case "best":
      return t("Recommended shots");
    case "bursts":
      return t("Bursts");
    case "burst":
      return t("Burst");
    case "videos":
      return t("Videos");
    case "day":
      return dayLabel(view.day, locale());
    case "species":
      return localBirdName(view.label, codes[view.label]);
  }
}

export function workspaceEyebrow(view: LibraryView): string {
  switch (view.kind) {
    case "all":
    case "birdsDetected":
    case "noBird":
    case "notFavorites":
    case "favorites":
    case "trash":
    case "rating":
    case "videos":
      return t("Bird library");
    case "day":
      return t("Dates");
    case "species":
      return t("Birds");
    case "recommendedDelete":
    case "best":
    case "bursts":
    case "burst":
      return t("Your best shots");
  }
}

export function workspaceSubtitle(view: LibraryView): string {
  switch (view.kind) {
    case "all":
      return t("Your bird photography, from first import to a growing species collection.");
    case "rating":
      return view.rating === 0 ? t("Photos without a star rating.") : t("Photos with this star rating.");
    case "birdsDetected":
      return t("Photos in which a bird was detected.");
    case "noBird":
      return t("No bird was detected in these photos. Recheck a photo if a distant or hidden bird was missed.");
    case "notFavorites":
      return t("Photos outside your favorites.");
    case "favorites":
      return t("The ones you love, protected from bulk selection.");
    case "trash":
      return t("Waiting for your confirmation. Nothing moves until you choose Move to Trash.");
    case "recommendedDelete":
      return t("Review these photos before marking them for Trash. Favorites and rated photos are protected from bulk marking.");
    case "best":
      return t("Bird photos suggested for their subject sharpness, exposure, and usable detail. Review the scores before choosing your favorites.");
    case "bursts":
      return t("Photos one camera took less than a second apart. Pick best frames compares every frame on this computer.");
    case "burst":
      return t("Every frame of this burst, best first once frames are compared.");
    case "videos":
      return t("Videos play in the preview. They are rated and organized like photos, and never identified.");
    case "day":
      return t("Date taken, or file modified when no capture date is available.");
    case "species":
      return t("Suggested species, identified on this computer. Check them before relying on them.");
  }
}

function birdAt(
  library: GridState,
  index: number,
  birds: Readonly<Record<string, BirdInsight>>,
): BirdInsight | undefined {
  const path = library.paths?.[index];
  return path ? birds[path] : undefined;
}

function matchesIndex(
  library: GridState,
  index: number,
  view: LibraryView,
  birds: Readonly<Record<string, BirdInsight>>,
  options: BrowseOptions = {},
): boolean {
  const path = library.paths?.[index] ?? "";
  switch (view.kind) {
    case "bursts":
      return Boolean(options.bursts?.byPath.has(path));
    case "burst":
      return options.bursts?.byPath.get(path)?.id === view.id;
    case "videos":
      return options.files?.[path]?.media === "video";
    case "day": {
      const file = options.files?.[path];
      return Boolean(file) && photoDay(file!) === view.day;
    }
    case "all":
      return true;
    case "rating":
      return (library.ratings[index] ?? 0) === view.rating;
    case "birdsDetected":
      return detectedBird(birdAt(library, index, birds));
    case "noBird":
      return noBirdFound(birdAt(library, index, birds));
    case "notFavorites":
      return library.marks[index] !== "keep";
    case "favorites":
      return library.marks[index] === "keep";
    case "trash":
      return library.marks[index] === "trash";
    case "recommendedDelete":
      return birdAt(library, index, birds)?.recommendedDelete === true;
    case "best":
      return birdAt(library, index, birds)?.recommended === true;
    case "species": {
      const insight = birdAt(library, index, birds);
      return isFoundBird(insight) && insight.label === view.label;
    }
  }
}
