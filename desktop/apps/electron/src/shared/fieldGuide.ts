/**
 * The bird field guide: a personal collection of up to three photos of each species.
 * Every collected photo is a copy kept in the field guide's own folder, so the collection
 * stays whole when the folder it came from is moved, culled, or disconnected.
 */

/** How many photos one species holds. A fourth has to replace one of them. */
export const FIELD_GUIDE_LIMIT = 3;

export type FieldGuidePhoto = {
  id: string;
  /** The collected copy, relative to the field guide folder. */
  file: string;
  /** Absolute path of the collected copy. */
  filePath: string;
  /** Absolute path of the JPEG the window shows. */
  previewPath: string;
  /** Where the photo was collected from, and its name there. */
  sourcePath: string;
  name: string;
  collectedAt: number;
  capturedAt?: string | null;
  width?: number;
  height?: number;
  qualityScore?: number | null;
  camera?: string | null;
};

export type FieldGuideSpecies = {
  /** The eBird code, or `label:<name>` for a species without one. */
  key: string;
  code: string | null;
  /** English common name, as identification saves it. */
  label: string;
  chineseName?: string | null;
  scientificName: string | null;
  firstCollectedAt: number;
  /** The first photo is the cover. */
  photos: FieldGuidePhoto[];
};

export type FieldGuide = {
  /** The folder that holds the collected copies. */
  folder: string;
  /** In the order each species was first collected. */
  species: FieldGuideSpecies[];
};

/** One photo to collect. `preview` is a JPEG the window already decoded. */
export type FieldGuideAdd = {
  sourcePath: string;
  code: string | null;
  label: string;
  chineseName?: string | null;
  scientificName: string | null;
  /** What to call the species' folder the first time it is collected: its name in the window's language. */
  folderName?: string;
  preview: Uint8Array;
  capturedAt?: string | null;
  width?: number;
  height?: number;
  qualityScore?: number | null;
  camera?: string | null;
  /** The collected photo this one takes the place of, when the species is full. */
  replace?: string;
};

export type FieldGuideRequest =
  | { action: "load" }
  | { action: "add"; photos: FieldGuideAdd[] }
  | { action: "remove"; key: string; photo: string }
  | { action: "cover"; key: string; photo: string }
  /** Show a collected photo, a species folder, or the whole field guide in Finder or File Explorer. */
  | { action: "reveal"; key?: string; photo?: string }
  /** Ask for another folder and copy the collection there. Answers null when cancelled. */
  | { action: "chooseFolder" };

export function speciesKey(code: string | null | undefined, label: string): string {
  return code ? code : `label:${label}`;
}

/** Milestones that name a collector's progress, by species collected. */
export const FIELD_GUIDE_LEVELS = [
  { at: 0, title: "New field guide" },
  { at: 1, title: "First feather" },
  { at: 5, title: "Fledgling" },
  { at: 10, title: "Backyard birder" },
  { at: 25, title: "Field naturalist" },
  { at: 50, title: "Seasoned birder" },
  { at: 100, title: "Century club" },
  { at: 200, title: "Master lister" },
  { at: 500, title: "Legend of the flyway" },
] as const;

export type FieldGuideLevel = {
  /** 0 for an empty guide. */
  index: number;
  title: string;
  /** The next milestone, or null at the top. */
  next: { at: number; title: string; remaining: number } | null;
  /** How far from this milestone to the next, 0–1. */
  progress: number;
};

export function fieldGuideLevel(count: number): FieldGuideLevel {
  let index = 0;
  for (let i = 0; i < FIELD_GUIDE_LEVELS.length; i += 1) if (count >= FIELD_GUIDE_LEVELS[i].at) index = i;
  const current = FIELD_GUIDE_LEVELS[index];
  const next = FIELD_GUIDE_LEVELS[index + 1];
  return {
    index,
    title: current.title,
    next: next ? { at: next.at, title: next.title, remaining: next.at - count } : null,
    progress: next ? (count - current.at) / (next.at - current.at) : 1,
  };
}
