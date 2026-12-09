import { createGrid, COLUMN_COUNT, type GridState, type Mark } from "./shortcuts";
import { localBirdName } from "./birdNames";
import { plural, t } from "@/lib/i18n";
import type { ImageExtension, ScanPhotos, ScanProgress, ScanTimeFilter } from "../../../shared/ipc";
import type { PhotosOrganizeRecord } from "../../../shared/photosLibrary";

export type { ScanProgress };

export type ScannedPhoto = {
  name: string;
  relativePath: string;
  path: string;
  bytes: number;
  modifiedUnixMs: number;
  /** The actual Photos modification date, kept separately from the engine cache stamp. */
  photosModifiedUnixMs?: number | null;
  /** When the file was created, on a disk that keeps that. Items in the Photos library have none. */
  createdUnixMs?: number;
  extension: string;
  width?: number;
  height?: number;
  capturedAt?: string | null;
  rating?: number;
  mark?: Mark | string;
  /** "photo" or "video". Older engines omit it for photos. */
  media?: "photo" | "video";
  camera?: string | null;
  lens?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  /** Seconds, when a video's library reports its length. */
  duration?: number;
};

export type DetailRegion = readonly [number, number, number, number];
export type RegionPreview = ThumbnailPayload & {
  source: "original" | "embedded_preview";
  sourceWidth: number;
  sourceHeight: number;
  pixelRect: [number, number, number, number];
};
export type RegionLoader = (path: string, region: DetailRegion, viewport: readonly [number, number]) => Promise<RegionPreview>;

export type ThumbnailPayload = {
  jpegBase64: string;
  width: number;
  height: number;
};

export type BrowseStatus = {
  count: number;
  firstName: string;
  thumbnailBytes: number;
};

export type TrashCandidate = {
  path: string;
  bytes: number;
  modifiedUnixMs: number;
};

export type TrashPlan = {
  trashLabel: string;
  local: TrashCandidate[];
  permanent: TrashCandidate[];
  /** Set when the photos are in the Mac's Photos library, which deletes them itself. */
  library?: "photos";
};

export type TrashedFile = {
  path: string;
  trashPath: string | null;
};

export type TrashCommitResult = {
  moved: TrashedFile[];
  deleted: string[];
  missing: string[];
  failures: string[];
  library?: "photos";
  /** The person declined when macOS asked; nothing was deleted. */
  cancelled?: boolean;
};

export type TrashRestoreResult = {
  restored: string[];
  failures: string[];
};

export type InsightCandidate = {
  code: string;
  label: string;
  scientificName: string;
  probability: number;
};

export type AnalysisMode = "identify" | "best" | "both";

export const deleteReasonLabels = {
  noBird: "No bird detected",
  blurry: "Out of focus",
  poorExposure: "Poor exposure",
  lowQuality: "Low overall quality",
} as const;

export type BirdInsight = {
  path: string;
  label: string;
  level: string;
  confidence: number;
  detectorScore: number;
  qualityScore: number | null;
  focusScore: number | null;
  exposureScore: number | null;
  subjectSizeScore: number | null;
  recommended: boolean;
  recommendedDelete?: boolean;
  deleteReasons?: (keyof typeof deleteReasonLabels)[];
  speciesCode?: string | null;
  scientificName?: string | null;
  candidates?: InsightCandidate[];
  /** `[x, y, width, height]` fractions of the upright photo, top-left origin. */
  birdBox?: [number, number, number, number] | null;
  /** A person chose this species. */
  manual?: boolean;
  speciesAnalyzed?: boolean;
};

export type SpeciesEntry = {
  code: string;
  commonName: string;
  scientificName: string;
  chineseName?: string | null;
};

export type BirdContext = { folder: string; region?: string };

export type SpeciesList = {
  folder?: string | null;
  confirmed?: boolean;
  regionId: string;
  region: string;
  /** Installed regions. One with `pack` is an area of that pack, such as a country. */
  regions: Array<{ id: string; name: string; pack?: string }>;
  species: SpeciesEntry[];
};

export type OrganizedMove = { from: string; to: string; bytes: number; modifiedUnixMs: number };

export type OrganizeResult = {
  moved: OrganizedMove[];
  failures: string[];
  createdFolders: string[];
  /** In the Photos library, organizing adds photos to albums and moves nothing. */
  library?: "photos";
  /** What was added there, which Undo takes out again. */
  record?: PhotosOrganizeRecord;
};

export type PhotoEditSpec = {
  quarterTurns: number;
  flipHorizontal: boolean;
  flipVertical: boolean;
  crop: [number, number, number, number];
};

export type ExportFormat = "jpeg" | "png" | "tiff";

export type FrameQuality = { score: number; focusScore: number; exposureScore: number };

export type PhotoDetailsState =
  | { status: "loading" }
  | { status: "unavailable" }
  | { status: "error"; message: string }
  | { status: "ready"; info: PhotoDetails };

export type PhotoDetails = {
  metadataStatus: "read" | "missing" | "unavailable";
  width: number;
  height: number;
  camera: string | null;
  lens: string | null;
  iso: number | null;
  shutter: string | null;
  aperture: string | null;
  focalLength: string | null;
  exposureBias: string | null;
  mode: string | null;
  capturedAt?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  altitude?: number | null;
};

export type BirdStatus = {
  ready: boolean;
  detail: string;
};

export type FolderInspection = {
  canonicalPath: string;
  isFirstOpen: boolean;
  isNetworkFolder: boolean;
  confirmedRegion: string | null;
  qualityReady: boolean;
  speciesReady: boolean;
};

export type ScanAnalysis = { analysisMode: AnalysisMode; region?: string };

export type FolderScan = {
  missingImageExtensions?: ImageExtension[];
  analysisSummary?: { mode: AnalysisMode; analyzed: number; skipped: number; failed: number };
  photos: ScannedPhoto[];
  reviewWarning: string | null;
  birds?: BirdInsight[];
  /** Set when the folder stands for an album of the Mac's Photos library. */
  library?: "photos";
  /** Photos a stopped scan had not finished. They are left out of `photos`. */
  unscanned?: number;
};

/** Photos a running scan has finished with, and their bird results. */
export type ReadyPhotos = ScanPhotos<ScannedPhoto, BirdInsight>;

export function birdStatusTitle(insight: BirdInsight): string {
  if (insight.speciesAnalyzed === false) return t("Not identified");
  switch (insight.level) {
    case "species":
      return insight.manual
        ? localBirdName(insight.label, insight.speciesCode)
        : t("Suggested: {name}", { name: localBirdName(insight.label, insight.speciesCode) });
    case "genus":
    case "family":
      return t("Group: {name}", { name: localBirdName(insight.label, insight.speciesCode) });
    case "unknown":
      return t("Species uncertain");
    case "noBird":
      return t("No bird found");
    default:
      return insight.label;
  }
}

export function confidencePercent(value: number): string {
  if (value > 0 && value < 0.01) return t("under 1%");
  return `${Math.round(value * 100)}%`;
}

export function eBirdUrl(code: string): string | null {
  if (!/^[A-Za-z0-9]+$/.test(code)) return null;
  return `https://ebird.org/species/${code}`;
}

export function birdChip(insight: BirdInsight): string {
  const best = insight.recommended ? `${t("Best")} · ` : "";
  const score = insight.qualityScore == null ? "" : ` · ${insight.qualityScore}`;
  const label = insight.speciesAnalyzed === false ? t("Not identified") : localBirdName(insight.label, insight.speciesCode);
  return `${best}${label}${score}`;
}

export function birdPreviewTitle(insight: BirdInsight): string {
  const status = insight.recommendedDelete ? t("Recommended for deletion") : insight.recommended ? t("Recommended") : "";
  const confidence = insight.level === "noBird" || insight.manual || insight.speciesAnalyzed === false ? "" : ` · ${Math.round(insight.confidence * 100)}%`;
  const name = insight.speciesAnalyzed === false ? t("Not identified") : insight.level === "noBird" ? t("No bird found") : localBirdName(insight.label, insight.speciesCode);
  return status ? `${status} · ${name}${confidence}` : `${name}${confidence}`;
}

export function birdPreviewScore(insight: BirdInsight): string | null {
  if (
    insight.qualityScore == null ||
    insight.focusScore == null ||
    insight.exposureScore == null ||
    insight.subjectSizeScore == null
  ) {
    return null;
  }
  return t("Technical quality {score} / 100 · Sharpness {focus} · Exposure {exposure} · Bird detail {detail}", {
    score: insight.qualityScore,
    focus: insight.focusScore,
    exposure: insight.exposureScore,
    detail: insight.subjectSizeScore,
  });
}

export type FolderBrowser = {
  startupFolder(): Promise<string | null>;
  pickFolder(): Promise<string | null>;
  inspectFolder?(path: string): Promise<FolderInspection>;
  /**
   * `onProgress` hears how far the scan is; a slow or network folder can take minutes.
   * With `timeFilter` the scan answers with only the photos between its dates.
   */
  scanFolder(path: string, onProgress?: (progress: ScanProgress) => void, analysis?: ScanAnalysis, timeFilter?: ScanTimeFilter): Promise<FolderScan>;
  /**
   * Hear of the photos a running scan has finished with, while it reads the rest. Their
   * thumbnails, previews, details, and reviews work from then on. Returns the function
   * that stops listening.
   */
  onScanPhotos?(listener: (ready: ReadyPhotos) => void): () => void;
  /** Stop the scan in flight; its `scanFolder` promise then rejects. */
  cancelScan?(): Promise<void>;
  /**
   * End the scan in flight with the photos `onScanPhotos` has heard of: its `scanFolder`
   * promise resolves with those, and `unscanned` counts the rest.
   */
  stopScan?(): Promise<void>;
  thumbnail(path: string): Promise<ThumbnailPayload>;
  preview?(path: string): Promise<ThumbnailPayload>;
  regionPreview?: RegionLoader;
  saveReview?(path: string, rating: number, mark: Mark): Promise<void>;
  noteStatus?(status: BrowseStatus): Promise<void>;
  planTrash?(files: TrashCandidate[]): Promise<TrashPlan>;
  commitTrash?(files: Array<TrashCandidate & { permanent: boolean }>): Promise<TrashCommitResult>;
  restoreTrash?(entries: Array<{ path: string; trashPath: string }>): Promise<TrashRestoreResult>;
  birdStatus?(mode?: AnalysisMode): Promise<BirdStatus>;
  identifyPhoto?(path: string, mode?: AnalysisMode, context?: BirdContext): Promise<BirdInsight>;
  photoDetails?(path: string): Promise<PhotoDetails>;
  /** Show the file in Finder or File Explorer. */
  reveal?(path: string): Promise<void>;
  copyText?(text: string): Promise<void>;
  openExternal?(url: string): Promise<void>;
  speciesList?(): Promise<SpeciesList>;
  setRegion?(region: string, folder: string): Promise<void>;
  selectSpecies?(path: string, code: string): Promise<BirdInsight>;
  clearSpecies?(path: string): Promise<BirdInsight | null>;
  organizeByDate?(files: Array<{ path: string; bytes: number; modifiedUnixMs: number; day: string }>): Promise<OrganizeResult>;
  /**
   * Move files into nested folders inside the open folder, each named by `folder`'s names in turn.
   * In the Photos library the last name is an album the item joins, inside folders for the rest.
   */
  organizeIntoFolders?(files: Array<{ path: string; bytes: number; modifiedUnixMs: number; folder: string[] }>): Promise<OrganizeResult>;
  restoreOrganize?(moved: OrganizedMove[], createdFolders: string[], record?: PhotosOrganizeRecord): Promise<OrganizeResult>;
  exportEdit?(path: string, edit: PhotoEditSpec, format: ExportFormat, destination: string, options?: ExportEditOptions): Promise<string>;
  measurePhoto?(path: string): Promise<FrameQuality>;
};

export type ExportEditOptions = {
  overwrite?: boolean;
  toDisk?: boolean;
};

export function gridFromPhotos(photos: ScannedPhoto[], columns = COLUMN_COUNT): GridState {
  return {
    ...createGrid(photos.length, columns),
    names: photos.map((photo) => photo.relativePath),
    paths: photos.map((photo) => photo.path),
    ratings: photos.map((photo) => reviewRating(photo.rating)),
    marks: photos.map((photo) => reviewMark(photo.mark)),
  };
}

/** Add the photos a running scan has just finished with. Focus, selection, and the preview stay where they are. */
export function addScannedPhotos(grid: GridState, photos: ScannedPhoto[]): GridState {
  const known = new Set(grid.paths ?? []);
  const added = photos.filter((photo) => !known.has(photo.path));
  if (added.length === 0) return grid;
  return {
    ...grid,
    count: grid.count + added.length,
    names: [...(grid.names ?? []), ...added.map((photo) => photo.relativePath)],
    paths: [...(grid.paths ?? []), ...added.map((photo) => photo.path)],
    ratings: [...grid.ratings, ...added.map((photo) => reviewRating(photo.rating))],
    marks: [...grid.marks, ...added.map((photo) => reviewMark(photo.mark))],
    selected: [...grid.selected, ...added.map(() => false)],
  };
}

/**
 * The finished scan's photos in the scan's order. The ones `showing` already held keep
 * their reviews and selection, which may be newer than what the scan read, and the
 * photo in focus stays in focus.
 */
export function settleScannedPhotos(showing: GridState, photos: ScannedPhoto[]): GridState {
  const held = new Map((showing.paths ?? []).map((path, index) => [path, index]));
  const grid = gridFromPhotos(photos, showing.columns);
  photos.forEach((photo, index) => {
    const before = held.get(photo.path);
    if (before === undefined) return;
    grid.ratings[index] = showing.ratings[before] ?? 0;
    grid.marks[index] = showing.marks[before] ?? "none";
    grid.selected[index] = showing.selected[before] ?? false;
  });
  const focus = grid.paths?.indexOf(showing.paths?.[showing.focus] ?? "") ?? -1;
  return { ...grid, focus: Math.max(focus, 0), preview: showing.preview && focus >= 0 };
}

function reviewRating(rating: number | undefined): number {
  if (rating === undefined || !Number.isInteger(rating) || rating < 0 || rating > 5) return 0;
  return rating;
}

function reviewMark(mark: string | undefined): Mark {
  if (mark === "keep" || mark === "trash" || mark === "none") return mark;
  return "none";
}

export function folderTitle(path: string): string {
  const parts = path.split(/[/\\]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

export function photoCountLabel(count: number): string {
  return plural(count, "{count} photo", "{count} photos");
}

export function errorMessage(error: unknown): string {
  if (typeof error === "string" && error.trim()) return error;
  if (error instanceof Error && error.message) return error.message;
  return t("The folder could not be opened");
}

export function thumbnailUrl(thumb: ThumbnailPayload): string {
  return `data:image/jpeg;base64,${thumb.jpegBase64}`;
}

/** Decode a few originals at a time so a large folder does not stampede the decoder. */
export function createThumbnailLoader(
  fetchThumb: (path: string) => Promise<ThumbnailPayload>,
  limit = 4,
): (path: string) => Promise<string> {
  const cache = new Map<string, Promise<string>>();
  let active = 0;
  const waiting: Array<() => void> = [];

  function pump() {
    while (active < limit && waiting.length > 0) {
      const start = waiting.shift();
      if (!start) return;
      active += 1;
      start();
    }
  }

  return (path: string) => {
    const cached = cache.get(path);
    if (cached) return cached;
    const promise = new Promise<string>((resolve, reject) => {
      waiting.push(() => {
        fetchThumb(path)
          .then((thumb) => resolve(thumbnailUrl(thumb)), reject)
          .finally(() => {
            active -= 1;
            pump();
          });
      });
    });
    cache.set(path, promise);
    pump();
    return promise;
  };
}

/** The folder browser backed by the Electron preload bridge and the Rust engine. */
export function electronBrowser(): FolderBrowser | null {
  if (typeof window === "undefined" || !window.still) return null;
  const still = window.still;
  return {
    startupFolder: () => still.invoke<string | null>("startup_folder"),
    pickFolder: () => still.pickFolder(),
    inspectFolder: (path) => still.invoke<FolderInspection>("inspect_folder", { path }),
    scanFolder: (path, onProgress, analysis, timeFilter) => {
      const stop = onProgress ? still.onScanProgress?.(onProgress) : undefined;
      return still.invoke<FolderScan>("scan_folder", { path, ...analysis, ...(timeFilter ? { timeFilter } : {}) }).finally(() => stop?.());
    },
    onScanPhotos: (listener) => still.onScanPhotos?.((ready) => listener(ready as ReadyPhotos)) ?? (() => {}),
    async cancelScan() {
      await still.invoke("cancel_scan");
    },
    async stopScan() {
      await still.invoke("stop_scan");
    },
    thumbnail: (path) => still.invoke<ThumbnailPayload>("photo_thumbnail", { path }),
    preview: (path) => still.invoke<ThumbnailPayload>("photo_preview", { path }),
    regionPreview: (path, region, viewport) => still.invoke<RegionPreview>("photo_region_preview", { path, region, viewport }),
    async saveReview(path, rating, mark) {
      await still.invoke("save_review", { path, rating, mark });
    },
    async noteStatus(status) {
      await still.invoke("note_browse_result", status);
    },
    planTrash: (files) => still.invoke<TrashPlan>("plan_trash", { files }),
    commitTrash: (files) => still.invoke<TrashCommitResult>("commit_trash", { files }),
    restoreTrash: (entries) => still.invoke<TrashRestoreResult>("restore_trash", { entries }),
    birdStatus: (mode) => still.invoke<BirdStatus>("bird_identifier_status", { mode: mode ?? "both" }),
    identifyPhoto: (path, mode, context) => still.invoke<BirdInsight>("identify_photo", { path, mode: mode ?? "both", ...context }),
    photoDetails: (path) => still.invoke<PhotoDetails>("photo_details", { path }),
    reveal: (path) => still.reveal(path),
    copyText: (text) => still.copyText(text),
    openExternal: (url) => still.openExternal(url),
    speciesList: () => still.invoke<SpeciesList>("bird_species_list"),
    async setRegion(region, folder) {
      await still.invoke("set_bird_region", { region, folder });
    },
    selectSpecies: (path, code) => still.invoke<BirdInsight>("select_bird_species", { path, code }),
    clearSpecies: (path) => still.invoke<BirdInsight | null>("clear_bird_species", { path }),
    organizeByDate: (files) => still.invoke<OrganizeResult>("organize_by_date", { files }),
    organizeIntoFolders: (files) => still.invoke<OrganizeResult>("organize_into_folders", { files }),
    restoreOrganize: (moved, createdFolders, record) => still.invoke<OrganizeResult>("restore_organize", { moved, createdFolders, ...(record ? { record } : {}) }),
    exportEdit: (path, edit, format, destination, options) => still.invoke<string>("export_edit", {
      path,
      edit,
      format,
      destination,
      ...(options?.overwrite ? { overwrite: true } : {}),
      ...(options?.toDisk ? { toDisk: true } : {}),
    }),
    measurePhoto: (path) => still.invoke<FrameQuality>("measure_photo", { path }),
  };
}

/** Old cached insights predate the flag and already include species analysis. */
export function needsAnalysis(insight: BirdInsight | undefined, mode: AnalysisMode): boolean {
  return !insight || (mode !== "best" && insight.speciesAnalyzed === false)
    || (mode !== "identify" && insight.qualityScore == null);
}
