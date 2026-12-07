import { placeBird, type BirdPlacement, type TaxonLevel } from "../../../shared/birdTaxonomy";
import { captureTime, compareNullableNumbers, type GroupOrder } from "../../../shared/photoOrder";
import { folderTitle, type BirdInsight, type ScannedPhoto } from "./browse";
import type { GridState } from "./shortcuts";
import { chineseName } from "./birdNames";
import { language } from "@/lib/i18n";

/** A name every system accepts for a folder: no separators or reserved characters, no trailing dot or space. */
export function folderName(text: string): string {
  const name = text
    // eslint-disable-next-line no-control-regex
    .replace(/[/\\:*?"<>|\u0000-\u001f]+/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120)
    .replace(/[. ]+$/, "");
  return name === "" || name === "." || name === ".." ? "-" : name;
}

/**
 * The nested folders for a bird, from its order down to `level`, or as far as it was
 * identified. In Chinese each name pairs the Chinese with the scientific name, as the field
 * guide names its species folders.
 */
export function taxonFolders(placement: BirdPlacement, level: TaxonLevel, bird: Pick<BirdInsight, "label" | "speciesCode">): string[] {
  const chinese = language() === "zh-Hans";
  const folders = [
    chinese ? `${placement.order.zh} ${placement.order.name}` : placement.order.name,
  ];
  if (level !== "order") folders.push(chinese ? `${placement.family.zh} ${placement.family.name}` : placement.family.english);
  if ((level === "genus" || level === "species") && placement.genus) {
    folders.push(chinese && placement.genus.zh ? `${placement.genus.zh} ${placement.genus.name}` : placement.genus.name);
  }
  if (level === "species" && placement.genus && placement.species) {
    const local = chinese ? chineseName(bird.speciesCode) : undefined;
    folders.push(local ? `${local} ${bird.label}` : bird.label);
  }
  return folders.map(folderName);
}

export type TaxonomyFile = { path: string; bytes: number; modifiedUnixMs: number; folder: string[] };

export type TaxonomyPlan = {
  /** Files to move, each with its folders. In the Photos library: items to add, each with its folders and, last, its album. */
  files: TaxonomyFile[];
  /** Distinct deepest folders the files go into. In the Photos library, the albums. */
  folders: number;
  /** Files already in their folder. */
  inPlace: number;
  /** Photos without a bird placed in the taxonomy, which stay where they are. */
  unplaced: number;
  /** One file's folders, to show what the names look like. */
  example: string[] | null;
};

export const groupSortLabels = {
  taxonomy: "Taxonomic order",
  count_desc: "Photo count: most first",
  count_asc: "Photo count: fewest first",
  name_asc: "Name: A to Z",
  name_desc: "Name: Z to A",
} as const;

export const withinSortLabels = {
  date_desc: "Date taken: newest first",
  date_asc: "Date taken: oldest first",
  rating_desc: "Within groups: highest rated first",
  rating_asc: "Within groups: lowest rated first",
  qualityScore_desc: "Within groups: highest technical score first",
  focusScore_desc: "Within groups: highest sharpness first",
  name_asc: "Filename: A to Z",
  name_desc: "Filename: Z to A",
} as const;

export type TaxonomySort = { group: keyof typeof groupSortLabels; within: keyof typeof withinSortLabels };

export function taxonomySortPreferences(preferences: GroupOrder): TaxonomySort {
  const group = `${preferences.groupSort}_${preferences.groupDirection}`;
  const within = `${preferences.withinSort}_${preferences.withinDirection}`;
  return {
    group: Object.hasOwn(groupSortLabels, group) ? group as TaxonomySort["group"] : "taxonomy",
    within: Object.hasOwn(withinSortLabels, within) ? within as TaxonomySort["within"] : "date_desc",
  };
}

type AlbumPhoto = {
  entry: TaxonomyFile;
  name: string;
  time: number | null;
  rating: number;
  qualityScore: number | null;
  focusScore: number | null;
};

type AlbumNode = {
  name: string;
  rank: number;
  total: number;
  children: Map<string, AlbumNode>;
  photos: AlbumPhoto[];
};

function albumNode(name: string, rank: number): AlbumNode {
  return { name, rank, total: 0, children: new Map(), photos: [] };
}

function orderedAlbumFiles(root: AlbumNode, sort: TaxonomySort): TaxonomyFile[] {
  const names = new Intl.Collator(language(), { numeric: true, sensitivity: "base" });
  function compareGroups(a: AlbumNode, b: AlbumNode) {
    const byName = names.compare(a.name, b.name);
    switch (sort.group) {
      case "count_desc": return b.total - a.total || byName;
      case "count_asc": return a.total - b.total || byName;
      case "name_desc": return -byName;
      case "name_asc": return byName;
      case "taxonomy": return a.rank - b.rank || byName || b.photos.length - a.photos.length;
    }
  }
  function comparePhotos(a: AlbumPhoto, b: AlbumPhoto) {
    const byName = names.compare(a.name, b.name);
    const direction = sort.within.endsWith("_asc") ? "asc" : "desc";
    const byTime = compareNullableNumbers(a.time, b.time, direction) || byName;
    switch (sort.within) {
      case "name_asc": return byName;
      case "name_desc": return -byName;
      case "rating_asc": return a.rating - b.rating || byTime;
      case "rating_desc": return b.rating - a.rating || byTime;
      case "qualityScore_desc": return compareNullableNumbers(a.qualityScore, b.qualityScore, "desc") || byTime;
      case "focusScore_desc": return compareNullableNumbers(a.focusScore, b.focusScore, "desc") || byTime;
      default: return byTime;
    }
  }
  const files: TaxonomyFile[] = [];
  function visit(node: AlbumNode) {
    for (const photo of node.photos.sort(comparePhotos)) files.push(photo.entry);
    for (const child of [...node.children.values()].sort(compareGroups)) visit(child);
  }
  visit(root);
  return files;
}

/** Local files move in scan order. In Photos, each path ends in an album, inside zero or more folders. */
export function planTaxonomy(
  root: string,
  paths: readonly string[],
  files: Readonly<Record<string, Pick<ScannedPhoto, "bytes" | "modifiedUnixMs" | "capturedAt" | "photosModifiedUnixMs"> | undefined>>,
  birds: Readonly<Record<string, BirdInsight | undefined>>,
  level: TaxonLevel,
  sort?: TaxonomySort,
  review?: Pick<GridState, "names" | "ratings">,
): TaxonomyPlan {
  const separator = root.includes("\\") && !root.includes("/") ? "\\" : "/";
  const plan: TaxonomyPlan = { files: [], folders: 0, inPlace: 0, unplaced: 0, example: null };
  const targets = new Set<string>();
  const albumRoot = sort && albumNode("", 0);
  for (const [index, path] of paths.entries()) {
    const file = files[path];
    if (!file) continue;
    const bird = birds[path];
    const placement = bird && bird.speciesAnalyzed !== false ? placeBird(bird) : undefined;
    if (!bird || !placement) {
      plan.unplaced += 1;
      continue;
    }
    const folder = taxonFolders(placement, level, bird);
    const target = [root.replace(/[\\/]+$/, ""), ...folder].join(separator);
    if (!albumRoot && path.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"))) === target) {
      plan.inPlace += 1;
      continue;
    }
    targets.add(target);
    const entry = { path, bytes: file.bytes, modifiedUnixMs: file.modifiedUnixMs, folder };
    if (albumRoot) {
      const ranks = [placement.order.index, placement.family.index, placement.genus?.index, placement.species?.rank];
      let parent = albumRoot;
      for (const [depth, name] of folder.entries()) {
        // Photos may have both a family-level album and a folder of the same name.
        const isAlbum = depth === folder.length - 1;
        const key = (isAlbum ? "album:" : "folder:") + name;
        let node = parent.children.get(key);
        if (!node) {
          node = albumNode(name, ranks[depth]!);
          parent.children.set(key, node);
        }
        node.total++;
        parent = node;
      }
      parent.photos.push({
        entry,
        name: folderTitle(review?.names?.[index] ?? path),
        time: captureTime({
          capturedAt: file.capturedAt,
          modifiedUnixMs: file.photosModifiedUnixMs === undefined ? file.modifiedUnixMs : file.photosModifiedUnixMs ?? undefined,
        }),
        rating: review?.ratings[index] ?? 0,
        qualityScore: bird.qualityScore,
        focusScore: bird.focusScore,
      });
    } else {
      plan.files.push(entry);
    }
    if (!plan.example || folder.length > plan.example.length) plan.example = folder;
  }
  if (albumRoot && sort) plan.files = orderedAlbumFiles(albumRoot, sort);
  plan.folders = targets.size;
  return plan;
}
