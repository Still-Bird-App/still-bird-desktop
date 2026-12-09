import type { MobileStart, MobileState } from "./mobile";

/**
 * The contract between the Electron main process, the preload bridge, and the
 * React window.
 */

export const ENGINE_COMMANDS = [
  "startup_folder",
  "scan_folder",
  "inspect_folder",
  "cancel_scan",
  "stop_scan",
  "photo_thumbnail",
  "photo_preview",
  "photo_region_preview",
  "photo_details",
  "save_review",
  "note_browse_result",
  "bird_identifier_status",
  "identify_photo",
  "plan_trash",
  "commit_trash",
  "restore_trash",
  "bird_species_list",
  "set_bird_region",
  "select_bird_species",
  "clear_bird_species",
  "organize_by_date",
  "organize_into_folders",
  "restore_organize",
  "export_edit",
  "measure_photo",
] as const;

export type EngineCommand = (typeof ENGINE_COMMANDS)[number];

export function isEngineCommand(value: unknown): value is EngineCommand {
  return typeof value === "string" && (ENGINE_COMMANDS as readonly string[]).includes(value);
}

/** What crosses IPC: a value, or a message to show in the window. */
export type Envelope<T> = { ok: true; value: T } | { ok: false; error: string };

export type ImageExtension = "heif" | "raw";

export const Channel = {
  installRegion: "still:install-region",
  birdModels: "still:bird-models",
  birdModelsProgress: "still:bird-models-progress",
  update: "still:update",
  updateChanged: "still:update-changed",
  mobile: "still:mobile",
  reviewChanged: "still:review-changed",
  scanProgress: "still:scan-progress",
  scanPhotos: "still:scan-photos",
  invoke: "still:engine-invoke",
  pickFolder: "still:pick-folder",
  importPhotos: "still:import-photos",
  photosLibrary: "still:photos-library",
  windowAction: "still:window-action",
  windowState: "still:window-state",
  windowStateChanged: "still:window-state-changed",
  reveal: "still:reveal",
  openImageExtensionStore: "still:open-image-extension-store",
  openExternal: "still:open-external",
  copyText: "still:copy-text",
  editAction: "still:edit-action",
  menuCommand: "still:menu-command",
  saveDialog: "still:save-dialog",
  saveFile: "still:save-file",
  livePhotoDialog: "still:live-photo-dialog",
  livePhotoToPhotos: "still:live-photo-to-photos",
  copyImage: "still:copy-image",
  openWith: "still:open-with",
  chooseEditor: "still:choose-editor",
  connectServer: "still:connect-server",
  lookupAddress: "still:lookup-address",
  mapSnapshot: "still:map-snapshot",
  track: "still:track",
  analyticsPreference: "still:analytics-preference",
  appInfo: "still:app-info",
  setLanguage: "still:set-language",
  appearance: "still:appearance",
  allowMedia: "still:allow-media",
  fieldGuide: "still:field-guide",
} as const;

/** Custom scheme that streams videos from the opened folder to the preview. */
export const MEDIA_SCHEME = "still-media";

export function mediaUrl(path: string): string {
  return `${MEDIA_SCHEME}://file/${encodeURIComponent(path)}`;
}

/** Usage events. None carries filenames, paths, species, coordinates, search text, or errors. */
export type UsageFeature =
  | "birdAlbums"
  | "dateAlbums"
  | "ratingAlbums"
  | "favorite"
  | "rating"
  | "compare"
  | "export"
  | "organize"
  | "trash"
  | "share"
  | "edit";

export type UsageOutcome = "completed" | "cancelled" | "failed";

export type UsageEvent =
  | { name: "libraryStarted" }
  | { name: "libraryFinished"; outcome: UsageOutcome; count: number; seconds: number }
  | { name: "identificationStarted" }
  | { name: "identificationFinished"; outcome: UsageOutcome; succeeded: number; failed: number; seconds: number }
  | { name: "checksStarted" }
  | { name: "checksFinished"; outcome: UsageOutcome; count: number; seconds: number }
  | { name: "feature"; feature: UsageFeature };

export type AppInfo = {
  version: string;
  /** Whether this build has a usage statistics project configured. */
  analyticsConfigured: boolean;
};

export type SaveDialogRequest = {
  title: string;
  defaultName: string;
  /** Extensions without the dot, such as ["jpg"]. */
  extensions: string[];
  /** Start in this folder. */
  folder?: string;
};

/**
 * How far a folder scan is. While `listing`, `done` is the photos found so far
 * and `total` is 0; while `reading`, `done` of `total` photos have been read.
 */
export type ScanProgress = { phase: "listing" | "reading" | "analyzing"; done: number; total: number };

/**
 * Photos a running scan has finished with, sent ahead of its answer so the window
 * can show them while the rest are read. `photos` and `birds` are shaped like the
 * scan's own. The engine serves their pictures and saves their reviews from then on.
 */
export type ScanPhotos<Photo = unknown, Bird = unknown> = { photos: Photo[]; birds: Bird[] };

/**
 * Which of a photo's dates a scan is narrowed by: when the file was created on
 * this disk, when it was last modified, or when the photo was taken.
 */
export type ScanTimeField = "created" | "modified" | "captured";

/**
 * Narrows `scan_folder` to the photos dated between two days, both included.
 * Left out, or with no day, the whole folder is scanned.
 *
 * Each day is sent twice. `from` and `to` are calendar dates, `YYYY-MM-DD`.
 * `fromUnixMs` is the start of `from` and `toExclusiveUnixMs` the start of the
 * day after `to`, both in this computer's time zone, so the engine and the
 * Photos helper agree with the window about where a day begins and ends.
 * Build one with `scanTimeFilter` in `scanFilter.ts`.
 */
export type ScanTimeFilter = {
  field: ScanTimeField;
  from?: string;
  to?: string;
  fromUnixMs?: number;
  toExclusiveUnixMs?: number;
};

export type ExternalEditor = { path: string; name: string } | null;

export type Language = "en" | "zh-Hans";

export type WindowAction = "minimize" | "toggle-maximize" | "close";

export type WindowState = {
  maximized: boolean;
  fullscreen: boolean;
  focused: boolean;
};

export type EditAction = "undo" | "redo" | "cut" | "copy" | "paste" | "selectAll";

/** Menu items the macOS menu bar forwards to the window. */
export type MenuCommand =
  | "undo"
  | "redo"
  | "open-folder"
  | "open-photos"
  | "reload-folder"
  | "scan-by-time"
  | "connect-mobile"
  | "connect-server"
  | "settings"
  | "getting-started"
  | "identify-birds"
  | "edit-photo"
  | "external-editor"
  | "compare"
  | "share"
  | "reveal"
  | "move-to-trash";

export type Platform = "darwin" | "win32" | "linux";

/** The window's colors: this computer's appearance, or always light or dark. */
export const APPEARANCES = ["system", "light", "dark"] as const;
export type Appearance = (typeof APPEARANCES)[number];

export function isAppearance(value: unknown): value is Appearance {
  return typeof value === "string" && (APPEARANCES as readonly string[]).includes(value);
}

/**
 * Window chrome style. "mac" keeps the native traffic lights inside the custom
 * titlebar; "windows" draws minimize, maximize, and close in the titlebar.
 * Everything else in the window is identical.
 */
export type Chrome = "mac" | "windows";

export const CHROME_ARGUMENT = "--still-chrome=";

export type PhotosImport = { folder: string; imported: number; failed: number };

/** A picture of the map around a capture location, in CSS pixels; drawn at the screen's scale. */
export type MapSnapshotRequest = {
  latitude: number;
  longitude: number;
  width: number;
  height: number;
  dark: boolean;
  language: Language;
};

/** The API the preload script exposes as `window.still`. */
export type StillBridge = {
  installRegion(region: string): Promise<void>;
  /**
   * The bird recognition models, which are downloaded once. `download` resolves when they are
   * installed, and `cancel` stops it; a later download continues where this one stopped.
   */
  birdModels(action: "status" | "download" | "cancel"): Promise<import("./birdModels").BirdModelsStatus>;
  onBirdModelsProgress(listener: (progress: import("./birdModels").BirdModelsProgress) => void): () => void;
  update(action: import("./updates").UpdateAction): Promise<import("./updates").UpdateState>;
  onUpdate(listener: (state: import("./updates").UpdateState) => void): () => void;
  onReviewChanged?(listener: (review: { path: string; rating: number; mark: "none" | "keep" | "trash"; source?: "desktop" }) => void): () => void;
  /** Progress of the folder scan in flight. Returns the function that stops listening. */
  onScanProgress?(listener: (progress: ScanProgress) => void): () => void;
  /** Photos the folder scan in flight has finished with. Returns the function that stops listening. */
  onScanPhotos?(listener: (ready: ScanPhotos) => void): () => void;
  mobile(action: "status" | "start" | "stop" | "renew" | "disconnect" | "duration", options?: MobileStart): Promise<MobileState>;
  platform: Platform;
  chrome: Chrome;
  invoke<T>(command: EngineCommand, args?: Record<string, unknown>): Promise<T>;
  pickFolder(): Promise<string | null>;
  importPhotos(): Promise<PhotosImport | null>;
  /**
   * The Mac's Photos library, browsed in place. `access` is what macOS has decided, read without
   * asking; `albums` lists what can be opened, asking macOS for access the first time; `open`
   * answers with the folder path that stands for an album.
   */
  photosLibrary?: {
    access(): Promise<import("./photosLibrary").PhotosAccess>;
    albums(): Promise<import("./photosLibrary").PhotosAlbum[]>;
    open(album: { id: string; title: string }): Promise<string>;
  };
  pathForFile(file: File): string;
  windowAction(action: WindowAction): void;
  windowState(): Promise<WindowState>;
  onWindowState(listener: (state: WindowState) => void): () => void;
  onMenuCommand(listener: (command: MenuCommand) => void): () => void;
  edit(action: EditAction): void;
  reveal(path: string): Promise<void>;
  openImageExtensionStore(extension: ImageExtension): Promise<void>;
  openExternal(url: string): Promise<void>;
  copyText(text: string): Promise<void>;
  /** Ask where to save a file. Null when cancelled. */
  saveDialog(request: SaveDialogRequest): Promise<string | null>;
  /** Write bytes the window rendered, such as a share card, to a path from saveDialog. */
  saveFile(path: string, bytes: Uint8Array): Promise<void>;
  /**
   * Ask where to save a Live Photo: a photo and a movie under one name. Asks again before
   * replacing a file the save panel did not ask about. Null when cancelled.
   */
  livePhotoDialog?(request: SaveDialogRequest): Promise<import("./livePhoto").LivePhotoPaths | null>;
  /**
   * Save a Live Photo straight into the Mac's Photos library, as one item. `allow` asks macOS
   * for leave to add to Photos, so it can be settled before the Live Photo is made; `add`
   * hands over the photo and its movie under the name Photos keeps for them. Only on a Mac.
   */
  livePhotoToPhotos?: {
    allow(): Promise<void>;
    add(name: string, files: { photo: Uint8Array; movie: Uint8Array }): Promise<void>;
  };
  copyImage(bytes: Uint8Array): Promise<void>;
  /** Open a photo in the chosen editor, or the system default app when none is chosen. */
  openWith(path: string, editor: string | null): Promise<void>;
  chooseEditor(): Promise<ExternalEditor>;
  /** Connect to an SMB share, then ask for the photo folder on it. Null when cancelled. */
  connectServer(address: string): Promise<string | null>;
  lookupAddress(latitude: number, longitude: number, language: Language): Promise<string | null>;
  /** Apple Maps around the point as a JPEG data URL on a Mac; null where the system has no map. */
  mapSnapshot(request: MapSnapshotRequest): Promise<string | null>;
  /**
   * The bird field guide: copies of up to three photos of each species, kept in a folder of
   * their own. Every change answers with the whole guide; `chooseFolder` answers null when cancelled.
   */
  fieldGuide?(request: import("./fieldGuide").FieldGuideRequest): Promise<import("./fieldGuide").FieldGuide | null>;
  track(event: UsageEvent): void;
  analyticsPreference(enabled?: boolean): Promise<boolean>;
  appInfo(): Promise<AppInfo>;
  setLanguage(language: Language): void;
  /** The saved appearance; with a value, applies and saves it first. */
  appearance?(next?: Appearance): Promise<Appearance>;
};
