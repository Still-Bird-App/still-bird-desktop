import { useSyncExternalStore } from "react";
import { FIELD_GUIDE_LIMIT, speciesKey, type FieldGuide, type FieldGuideAdd, type FieldGuideRequest, type FieldGuideSpecies } from "../../../shared/fieldGuide";
import { mediaUrl } from "../../../shared/ipc";
import { chineseName } from "./birdNames";
import type { BirdInsight, SpeciesEntry } from "./browse";
import { language, locale } from "@/lib/i18n";
import { placeBird, taxonOf, type BirdPlacement, type TaxonFamily, type TaxonOrder } from "../../../shared/birdTaxonomy";

export { FIELD_GUIDE_LIMIT, speciesKey };
export type { FieldGuide, FieldGuideSpecies };

/**
 * The field guide as the window knows it. It is read once at launch and replaced by the
 * answer to every change, so cards, badges, and the guide's own page agree.
 */
const EMPTY: FieldGuide = { folder: "", species: [] };
let current: FieldGuide = EMPTY;
const listeners = new Set<() => void>();

function publish(next: FieldGuide) {
  current = next;
  for (const listener of listeners) listener();
}

export function fieldGuide(): FieldGuide {
  return current;
}

export function useFieldGuide(): FieldGuide {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
    () => current,
  );
}

/** Tests start with an empty guide. */
export function resetFieldGuide(next: FieldGuide = EMPTY) {
  publish(next);
}

export function fieldGuideAvailable(): boolean {
  return typeof window !== "undefined" && typeof window.still?.fieldGuide === "function";
}

/** Ask the main process for a change; the guide it answers with becomes the current one. */
export async function fieldGuideRequest(request: FieldGuideRequest): Promise<FieldGuide | null> {
  const call = typeof window === "undefined" ? undefined : window.still?.fieldGuide;
  if (!call) throw new Error("The field guide is only available in the Still Bird window.");
  const next = await call(request);
  if (next) publish(next);
  return next;
}

export function loadFieldGuide(): Promise<FieldGuide | null> {
  return fieldGuideAvailable() ? fieldGuideRequest({ action: "load" }).catch(() => null) : Promise.resolve(null);
}

/** A photo can be collected once it carries a species: a suggestion or the person's own choice. */
export function collectable(insight: BirdInsight | undefined): insight is BirdInsight {
  return Boolean(insight && insight.speciesAnalyzed !== false && insight.level === "species" && insight.label.trim());
}

export function insightKey(insight: BirdInsight): string {
  return speciesKey(insight.speciesCode, insight.label);
}

export type GuideIndex = {
  /** Species by key. */
  species: ReadonlyMap<string, FieldGuideSpecies>;
  /** Original paths of collected photos. */
  sources: ReadonlySet<string>;
  /** The species' place in the collection, starting at 1. */
  number: ReadonlyMap<string, number>;
};

export function indexGuide(guide: FieldGuide): GuideIndex {
  const species = new Map<string, FieldGuideSpecies>();
  const sources = new Set<string>();
  const number = new Map<string, number>();
  guide.species.forEach((item, index) => {
    species.set(item.key, item);
    number.set(item.key, index + 1);
    for (const photo of item.photos) sources.add(photo.sourcePath);
  });
  return { species, sources, number };
}

/** What a photo is to the guide: already in it, a species the guide lacks, or one it has. */
export type GuideStatus = "collected" | "new" | "known" | null;

export function guideStatus(path: string | undefined, insight: BirdInsight | undefined, index: GuideIndex): GuideStatus {
  if (!path || !collectable(insight)) return null;
  if (index.sources.has(path)) return "collected";
  return index.species.has(insightKey(insight)) ? "known" : "new";
}

export type NewBird = {
  key: string;
  code: string | null;
  label: string;
  scientificName: string | null;
  /** Photos of this species, the best first. */
  paths: string[];
};

/** Higher technical quality first, then the model's confidence; a person's own choice counts as certain. */
function compareShots(a: BirdInsight, b: BirdInsight): number {
  const quality = (b.qualityScore ?? -1) - (a.qualityScore ?? -1);
  if (quality !== 0) return quality;
  return (b.manual ? 1 : b.confidence) - (a.manual ? 1 : a.confidence);
}

/**
 * Species among `paths` that the guide doesn't have yet, each with its photos best first.
 * Species keep the order their first photo has in `paths`.
 */
export function newBirds(paths: readonly string[], birds: Readonly<Record<string, BirdInsight>>, index: GuideIndex): NewBird[] {
  const found = new Map<string, NewBird>();
  for (const path of paths) {
    const insight = birds[path];
    if (!collectable(insight)) continue;
    const key = insightKey(insight);
    if (index.species.has(key)) continue;
    const entry = found.get(key);
    if (entry) entry.paths.push(path);
    else found.set(key, { key, code: insight.speciesCode ?? null, label: insight.label, scientificName: insight.scientificName ?? null, paths: [path] });
  }
  for (const entry of found.values()) entry.paths.sort((a, b) => compareShots(birds[a], birds[b]));
  return [...found.values()];
}

/** The name to show for a collected species, which may come from a region that isn't loaded now. */
export function guideName(species: Pick<FieldGuideSpecies, "code" | "label" | "chineseName">): string {
  if (language() !== "zh-Hans") return species.label;
  return chineseName(species.code) ?? species.chineseName ?? species.label;
}

/** The second line under a name: the English name in Chinese, nothing in English. */
export function guideSecondName(species: Pick<FieldGuideSpecies, "code" | "label" | "chineseName">): string | null {
  return guideName(species) === species.label ? null : species.label;
}

export function pictureUrl(path: string): string {
  return mediaUrl(path);
}

/** A data URL's bytes, to hand the main process the picture the window already has. */
export function dataUrlBytes(url: string): Uint8Array {
  const base64 = url.slice(url.indexOf(",") + 1);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export type CollectSource = {
  path: string;
  insight: BirdInsight;
  /** A JPEG data URL of the photo. */
  picture: string;
  capturedAt?: string | null;
  width?: number;
  height?: number;
  camera?: string | null;
  replace?: string;
};

export function collectRequest(source: CollectSource): FieldGuideAdd {
  const chinese = chineseName(source.insight.speciesCode);
  return {
    sourcePath: source.path,
    code: source.insight.speciesCode ?? null,
    label: source.insight.label,
    chineseName: chinese ?? null,
    folderName: language() === "zh-Hans" && chinese ? `${chinese} ${source.insight.label}` : source.insight.label,
    scientificName: source.insight.scientificName ?? null,
    preview: dataUrlBytes(source.picture),
    capturedAt: source.capturedAt ?? null,
    width: source.width,
    height: source.height,
    qualityScore: source.insight.qualityScore,
    camera: source.camera ?? null,
    replace: source.replace,
  };
}

/** A family's species in the field guide: those collected, and the region's still to find. */
export type GuideFamilyGroup = {
  /** Null holds collected species no region list places. */
  family: TaxonFamily | null;
  collected: FieldGuideSpecies[];
  missing: SpeciesEntry[];
  /** Species of the family in the region list or the guide, and how many are collected, whatever is shown. */
  total: number;
  found: number;
};

export type GuideOrderGroup = {
  order: TaxonOrder | null;
  families: GuideFamilyGroup[];
  total: number;
  found: number;
};

/**
 * The field guide as orders and families in taxonomic order, each with its species in
 * taxonomic order. Every order and family of the region list or the guide is listed with its
 * counts; `showCollected` and `showMissing` choose which species appear in them.
 */
export function guideByTaxonomy(
  guide: FieldGuide,
  checklist: readonly SpeciesEntry[] | null | undefined,
  showCollected: (species: FieldGuideSpecies) => boolean = () => true,
  showMissing: (entry: SpeciesEntry) => boolean = () => true,
): GuideOrderGroup[] {
  type Family = GuideFamilyGroup & { ranks: Map<string, number>; keys: Set<string> };
  const families = new Map<string, Family>();
  const unplaced: Family = { family: null, collected: [], missing: [], total: 0, found: 0, ranks: new Map(), keys: new Set() };
  const familyOf = (placement: BirdPlacement | undefined): Family => {
    if (!placement) return unplaced;
    let entry = families.get(placement.family.name);
    if (!entry) {
      entry = { family: placement.family, collected: [], missing: [], total: 0, found: 0, ranks: new Map(), keys: new Set() };
      families.set(placement.family.name, entry);
    }
    return entry;
  };
  const rankOf = (placement: BirdPlacement | undefined) =>
    placement?.species?.rank ?? (placement?.genus ? taxonOf(placement.genus.species[0])!.rank : Infinity);

  const collected = new Set<string>();
  for (const species of guide.species) {
    collected.add(species.key);
    const placement = placeBird({ level: "species", label: species.label, speciesCode: species.code, scientificName: species.scientificName });
    const family = familyOf(placement);
    family.keys.add(species.key);
    family.found += 1;
    family.ranks.set(species.key, rankOf(placement));
    if (showCollected(species)) family.collected.push(species);
  }
  for (const entry of checklist ?? []) {
    const placement = placeBird({ level: "species", label: entry.commonName, speciesCode: entry.code, scientificName: entry.scientificName });
    const family = familyOf(placement);
    family.keys.add(entry.code);
    if (collected.has(entry.code)) continue;
    family.ranks.set(entry.code, rankOf(placement));
    if (showMissing(entry)) family.missing.push(entry);
  }

  const orders = new Map<string, GuideOrderGroup>();
  const listed = [...families.values()].sort((a, b) => a.family!.index - b.family!.index);
  if (unplaced.keys.size > 0) listed.push(unplaced);
  const result: GuideOrderGroup[] = [];
  for (const { ranks, keys, ...family } of listed) {
    const byRank = (a: string, b: string) => ranks.get(a)! - ranks.get(b)!;
    family.collected.sort((a, b) => byRank(a.key, b.key) || guideName(a).localeCompare(guideName(b), locale()));
    family.missing.sort((a, b) => byRank(a.code, b.code));
    family.total = keys.size;
    const order = family.family?.order ?? null;
    let group = orders.get(order?.name ?? "");
    if (!group) {
      group = { order, families: [], total: 0, found: 0 };
      orders.set(order?.name ?? "", group);
      result.push(group);
    }
    group.families.push(family);
    group.total += family.total;
    group.found += family.found;
  }
  return result;
}
