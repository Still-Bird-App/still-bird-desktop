import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";
import type { EngineEventListener, ProcessTexts } from "./engine";
import type { ScanProgress } from "../shared/ipc";
import {
  PHOTOS_ACCESS_NEEDED,
  PHOTOS_ALBUMS,
  PHOTOS_FOLDER,
  PHOTOS_ORGANIZE_FOLDER,
  PHOTOS_ORIGINALS,
  type PhotosAccess,
  type PhotosAlbum,
  type PhotosOrganizeRecord,
} from "../shared/photosLibrary";
import { PHOTOS_NO_CREATED_DATE, readScanTimeFilter } from "../shared/scanFilter";

/** What the window is told when the Photos helper can't be reached. */
export const PHOTOS_HELPER_TEXTS: ProcessTexts = {
  silent: "Photos is not responding. Try again.",
  failedToStart: "Still Bird couldn't open the Photos library. Reinstall the app and try again.",
  stopped: "The connection to Photos stopped. Open the album again to continue.",
};

/** One request to the Photos helper (`native/PhotosLibrary.swift`). */
export type PhotosHelper = <T = unknown>(cmd: string, args?: Record<string, unknown>, onEvent?: EngineEventListener) => Promise<T>;
/** One request to the Rust engine. */
export type EngineCall = (command: string, args: Record<string, unknown>) => Promise<unknown>;

/** An item as the helper lists it. */
type ListedAsset = {
  id: string;
  name: string;
  media: "photo" | "video";
  width: number;
  height: number;
  /** Size of the version Photos shows, or 0 when Photos doesn't say. */
  bytes: number;
  createdUnixMs: number;
  /** When the item last changed in Photos: an edit, but also a favorite or a caption. */
  modifiedUnixMs?: number;
  favorite: boolean;
  capturedAt?: string;
  latitude?: number;
  longitude?: number;
  duration?: number;
};

type Asset = ListedAsset & {
  /** Where the original is kept once fetched. The window knows the item by this path. */
  path: string;
  /** The mark the window last saw. */
  mark: string;
};

/** PhotoKit identifiers look like `9F983DBA-…/L0/001`. Anything else is not used to build a path. */
const IDENTIFIER = /^[A-Za-z0-9-]+(\/[A-Za-z0-9-]+)*$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ACCESS: readonly PhotosAccess[] = ["notDetermined", "authorized", "limited", "denied", "restricted"];
/** An album sits at most this many names deep: order, family, genus, species, with room to spare. */
const MAX_ALBUM_DEPTH = 8;
const CANCELLED = "the scan was cancelled";
const GONE = "This photo is no longer in the open Photos album. Reload the album to update the list.";
const NOT_FOR_PHOTOS = "This isn't available for items in the Photos library.";

/** Originals are copies of what Photos already keeps, so they are kept only up to this much. */
const DEFAULT_CACHE_BYTES = 8 * 1024 * 1024 * 1024;

function albumKey(id: string): string {
  return id.replaceAll("/", "~");
}

/** A folder name for an album title: Photos allows characters a path doesn't. */
function folderName(title: string): string {
  const cleaned = title.replace(/[/\\:\0]/g, "-").trim().replace(/^\.+/, "").slice(0, 80).trim();
  return cleaned || "Album";
}

/** A name Photos can show for an album or a folder. */
function isAlbumName(name: unknown): name is string {
  // eslint-disable-next-line no-control-regex
  return typeof name === "string" && name.trim() !== "" && name.length <= 200 && !/[\u0000-\u001f]/.test(name);
}

/** The name Photos keeps for a saved Live Photo: the suggested file name without its folder or extension. */
function liveStem(name: unknown): string {
  const file = typeof name === "string" ? name.split(/[/\\]/).pop() ?? "" : "";
  const stem = file.replace(/\.[A-Za-z0-9]{1,5}$/, "").replace(/[:\0]/g, "-").trim().replace(/^\.+/, "").slice(0, 80).trim();
  return stem || "Live Photo";
}

function stamp(asset: ListedAsset): string {
  return `${asset.bytes}:${asset.createdUnixMs}`;
}

/** The dates Photos is asked to list between: `[fromUnixMs, toExclusiveUnixMs)`. */
type ListingFilter = { field: "captured" | "modified"; fromUnixMs?: number; toExclusiveUnixMs?: number };

/**
 * The scan's time filter as the helper applies it. Photos searches by the date an
 * item was taken and by the date it last changed in Photos. It has no date for
 * when a file was created on disk, so that filter is refused instead of being
 * answered with a different date.
 */
function listingFilter(timeFilter: unknown): ListingFilter | null {
  const filter = readScanTimeFilter(timeFilter);
  if (!filter) return null;
  if (filter.field === "created") throw new Error(PHOTOS_NO_CREATED_DATE);
  return {
    field: filter.field,
    ...(filter.fromUnixMs !== undefined ? { fromUnixMs: filter.fromUnixMs } : {}),
    ...(filter.toExclusiveUnixMs !== undefined ? { toExclusiveUnixMs: filter.toExclusiveUnixMs } : {}),
  };
}

/**
 * The Photos library as a source the window browses in place.
 *
 * Nothing is copied to open an album. Pictures for the grid and the preview
 * come from Photos, which keeps them ready. An original is fetched only when
 * something has to read it (bird identification, a 1:1 detail, camera details,
 * an edit, a video) and is then kept in a size-limited folder, where the Rust
 * engine reads it like any file. Favorites are Photos' own; ratings, Trash
 * marks, and bird results stay in Still Bird's library, keyed by that path.
 */
export class PhotosLibrary {
  private roots: { albums: string; originals: string } | null = null;
  private assets = new Map<string, Asset>();
  /** The album whose items `assets` holds. */
  private album: string | null = null;
  private fetching = new Map<string, Promise<void>>();
  /** Originals read in this run, which pruning leaves alone. */
  private inUse = new Set<string>();
  /** Counts scans and cancellations, so a listing that was overtaken is dropped. */
  private scans = 0;
  private listings = 0;

  constructor(
    /** `<user data>/Apple Photos`. Created on first use. */
    private readonly root: string,
    private readonly helper: PhotosHelper,
    private readonly cacheBytes = DEFAULT_CACHE_BYTES,
  ) {}

  /**
   * What macOS has decided about the library. Reading it never shows the system's prompt,
   * so the window can say what the prompt is for before `albums` brings it up.
   */
  async access(): Promise<PhotosAccess> {
    const { authorization } = await this.helper<{ authorization: string }>("status");
    return ACCESS.find((access) => access === authorization) ?? "denied";
  }

  /** Albums to choose from. The first call asks macOS for access to Photos. */
  async albums(): Promise<PhotosAlbum[]> {
    let { authorization } = await this.helper<{ authorization: string }>("status");
    if (authorization === "notDetermined") ({ authorization } = await this.helper<{ authorization: string }>("authorize"));
    if (authorization !== "authorized" && authorization !== "limited") throw new Error(PHOTOS_ACCESS_NEEDED);
    const { albums } = await this.helper<{ albums: PhotosAlbum[] }>("albums");
    return albums.filter((album) => typeof album.id === "string" && IDENTIFIER.test(album.id));
  }

  /**
   * Ask macOS for leave to add items to Photos, which is all saving a Live Photo needs.
   * The first call shows the system's prompt; after that the answer is remembered.
   */
  async allowAdding(): Promise<void> {
    let { authorization } = await this.helper<{ authorization: string }>("status", { access: "add" });
    if (authorization === "notDetermined") ({ authorization } = await this.helper<{ authorization: string }>("authorize", { access: "add" }));
    if (authorization !== "authorized" && authorization !== "limited") throw new Error(PHOTOS_ACCESS_NEEDED);
  }

  /**
   * Add a Live Photo to the library as one item: the photo and the movie that plays it.
   * Photos reads the pair from two files under one name, kept only while it does.
   */
  async addLivePhoto(name: unknown, photo: unknown, movie: unknown): Promise<void> {
    if (!(photo instanceof Uint8Array) || !(movie instanceof Uint8Array) || photo.length === 0 || movie.length === 0) {
      throw new Error("The Live Photo could not be added to Photos.");
    }
    await this.allowAdding();
    await mkdir(this.root, { recursive: true });
    const folder = await mkdtemp(join(this.root, "Live-"));
    try {
      const stem = liveStem(name);
      const files = { photo: join(folder, `${stem}.jpg`), video: join(folder, `${stem}.mov`) };
      await writeFile(files.video, movie);
      await writeFile(files.photo, photo);
      const added = await this.helper<{ id?: unknown }>("importLivePhoto", files);
      if (typeof added?.id !== "string" || !added.id) throw new Error("The Live Photo could not be added to Photos.");
    } finally {
      await rm(folder, { recursive: true, force: true }).catch(() => {});
    }
  }

  /** The folder path that stands for an album. Opening that folder opens the album. */
  folderFor(album: { id: string; title: string }): string {
    if (typeof album?.id !== "string" || !IDENTIFIER.test(album.id)) throw new Error("Choose an album in Photos.");
    const folder = join(this.directories().albums, albumKey(album.id), folderName(String(album.title ?? "")));
    mkdirSync(folder, { recursive: true });
    return folder;
  }

  isAlbumFolder(path: unknown): path is string {
    return typeof path === "string" && this.mentions(path) && path.startsWith(this.directories().albums + sep);
  }

  /** True for the path of an item in the library, whether or not its original has been fetched. */
  isAsset(path: unknown): path is string {
    return typeof path === "string" && this.mentions(path) && path.startsWith(this.directories().originals + sep);
  }

  /** The folder videos are served from, once an album has been opened. */
  get originals(): string | null {
    return this.roots?.originals ?? null;
  }

  /** Fetch an item's original so it can be read from its path. Used for videos, which the window streams. */
  async prepare(path: string): Promise<void> {
    if (this.isAsset(path)) await this.fetch(this.known(path), true);
  }

  /**
   * Answer an engine command when it concerns the Photos library. `undefined`
   * leaves the command to the engine.
   */
  handle(command: string, payload: Record<string, unknown>, engine: EngineCall, onProgress?: (progress: ScanProgress) => void): Promise<unknown> | undefined {
    try {
      return this.route(command, payload, engine, onProgress);
    } catch (error) {
      return Promise.reject(error);
    }
  }

  private route(command: string, payload: Record<string, unknown>, engine: EngineCall, onProgress?: (progress: ScanProgress) => void): Promise<unknown> | undefined {
    if (command === "scan_folder" || command === "cancel_scan") this.scans += 1;
    if (command === "cancel_scan") {
      if (this.listings > 0) void this.helper("cancel").catch(() => {});
      return undefined;
    }
    const path = payload.path;
    switch (command) {
      case "inspect_folder":
        if (!this.isAlbumFolder(path)) return undefined;
        // Smart recognition during the scan reads every original. For a library that would
        // fetch them all at once, so an album always opens with the plain scan.
        return engine(command, payload).then((info) => ({ ...(info as object), isFirstOpen: false }));
      case "scan_folder":
        return this.isAlbumFolder(path) ? this.scan(path, engine, onProgress, payload.timeFilter) : undefined;
      case "photo_thumbnail":
      case "photo_preview":
        if (!this.isAsset(path)) return undefined;
        return this.helper("picture", { id: this.known(path).id, edge: command === "photo_preview" ? 2048 : 600 });
      case "photo_region_preview":
      case "identify_photo":
      case "measure_photo":
        if (!this.isAsset(path)) return undefined;
        return this.fetch(this.known(path), true).then(() => engine(command, payload));
      case "photo_details":
        return this.isAsset(path) ? this.details(this.known(path), engine) : undefined;
      case "save_review":
        return this.isAsset(path) ? this.saveReview(this.known(path), payload, engine) : undefined;
      case "export_edit":
        return this.isAsset(path) ? this.exportEdit(this.known(path), payload, engine) : undefined;
      case "plan_trash":
      case "commit_trash":
      case "organize_by_date": {
        const files = Array.isArray(payload.files) ? (payload.files as Array<Record<string, unknown>>) : [];
        if (!files.some((file) => this.isAsset(file?.path))) return undefined;
        const assets = files.map((file) => ({ file, asset: this.known(file?.path) }));
        if (command === "plan_trash") return Promise.resolve(this.planTrash(assets));
        if (command === "commit_trash") return this.commitTrash(assets.map((item) => item.asset), engine);
        return this.organizeByDate(assets);
      }
      case "organize_into_folders": {
        const files = Array.isArray(payload.files) ? (payload.files as Array<Record<string, unknown>>) : [];
        if (!files.some((file) => this.isAsset(file?.path))) return undefined;
        return this.organizeIntoAlbums(files.map((file) => ({ file, asset: this.known(file?.path) })));
      }
      case "restore_organize":
        return payload.record ? this.undoOrganize(payload.record as PhotosOrganizeRecord) : undefined;
      case "restore_trash":
        if (!(Array.isArray(payload.entries) && payload.entries.some((entry) => this.isAsset((entry as { path?: unknown })?.path)))) return undefined;
        return Promise.reject(new Error("Photos keeps deleted items in Recently Deleted. Restore them in the Photos app."));
      default:
        return undefined;
    }
  }

  /** Refuse an action that needs a file the person owns, such as showing it in Finder. */
  refuse(path: unknown): void {
    if (this.isAsset(path)) throw new Error(NOT_FOR_PHOTOS);
  }

  private mentions(path: string): boolean {
    return path.includes(`${sep}${PHOTOS_FOLDER}${sep}`);
  }

  private directories(): { albums: string; originals: string } {
    if (!this.roots) {
      const albums = join(this.root, PHOTOS_ALBUMS);
      const originals = join(this.root, PHOTOS_ORIGINALS);
      mkdirSync(albums, { recursive: true });
      mkdirSync(originals, { recursive: true });
      // The engine resolves links before it compares paths, so start from the resolved ones.
      this.roots = { albums: realpathSync(albums), originals: realpathSync(originals) };
    }
    return this.roots;
  }

  private albumId(folder: string): string | null {
    const key = folder.slice(this.directories().albums.length + 1).split(sep)[0] ?? "";
    const id = key.replaceAll("~", "/");
    return IDENTIFIER.test(id) ? id : null;
  }

  private known(path: unknown): Asset {
    const asset = typeof path === "string" ? this.assets.get(path) : undefined;
    if (!asset) throw new Error(GONE);
    return asset;
  }

  /**
   * List an album and hand the list to the engine. With a time filter Photos lists only the
   * items between its dates, so the rest of a large library is never described, and the
   * window knows the album as those items alone.
   */
  private async scan(folder: string, engine: EngineCall, onProgress?: (progress: ScanProgress) => void, timeFilter?: unknown): Promise<unknown> {
    const token = this.scans;
    const album = this.albumId(folder);
    if (!album) throw new Error("This album is no longer in Photos.");
    const filter = listingFilter(timeFilter);
    const { originals } = this.directories();
    await mkdir(folder, { recursive: true });
    await this.prune().catch(() => {});
    this.listings += 1;
    let listed: ListedAsset[];
    try {
      const reply = await this.helper<{ assets: ListedAsset[] }>("assets", filter ? { album, filter } : { album }, (event, data) => {
        const progress = data as { done?: unknown; total?: unknown } | null;
        if (event === "progress" && token === this.scans && typeof progress?.done === "number" && typeof progress.total === "number") {
          onProgress?.({ phase: "reading", done: progress.done, total: progress.total });
        }
      });
      listed = Array.isArray(reply?.assets) ? reply.assets : [];
    } finally {
      this.listings -= 1;
    }
    // A scan started or cancelled meanwhile owns the window now.
    if (token !== this.scans) throw new Error(CANCELLED);
    const assets = new Map<string, Asset>();
    const photos: Array<Record<string, unknown>> = [];
    for (const item of listed) {
      if (typeof item?.id !== "string" || !IDENTIFIER.test(item.id)) continue;
      if (typeof item.name !== "string" || !item.name || /[/\\:\0]/.test(item.name) || item.name.startsWith(".")) continue;
      const path = join(originals, ...item.id.split("/"), item.name);
      if (assets.has(path)) continue;
      assets.set(path, { ...item, path, mark: "none" });
      photos.push({
        relativePath: `${item.id}/${item.name}`,
        name: item.name,
        bytes: item.bytes,
        // The capture time: unlike Photos' modification date, it doesn't move when a favorite changes.
        modifiedUnixMs: item.createdUnixMs,
        width: item.width,
        height: item.height,
        capturedAt: item.capturedAt ?? null,
        latitude: item.latitude ?? null,
        longitude: item.longitude ?? null,
        favorite: item.favorite === true,
        duration: item.duration ?? null,
      });
    }
    const result = (await engine("scan_listed", { folder, root: originals, photos })) as { photos?: Array<{ path: string; mark: string; photosModifiedUnixMs?: number | null }> };
    for (const photo of result.photos ?? []) {
      const asset = assets.get(photo.path);
      if (asset) {
        asset.mark = photo.mark;
        // The engine's modifiedUnixMs is a stable cache stamp. Keep the actual Photos date for sorting.
        photo.photosModifiedUnixMs = asset.modifiedUnixMs ?? null;
      }
    }
    this.assets = assets;
    this.album = album;
    return { ...result, library: "photos" };
  }

  /** Whether the original on disk is the version Photos holds now. */
  private async fetched(asset: Asset): Promise<boolean> {
    try {
      return existsSync(asset.path) && (await readFile(join(dirname(asset.path), ".version"), "utf8")) === stamp(asset);
    } catch {
      return false;
    }
  }

  /**
   * Put the item's original at its path. With `network`, Photos downloads it
   * from iCloud when this Mac keeps only a smaller copy; without, such an item fails.
   */
  private fetch(asset: Asset, network: boolean): Promise<void> {
    const key = `${asset.path}\0${network}`;
    const running = this.fetching.get(key);
    if (running) return running;
    const work = (async () => {
      this.inUse.add(asset.path);
      if (await this.fetched(asset)) return;
      await this.helper("export", { id: asset.id, destination: asset.path, network });
      await writeFile(join(dirname(asset.path), ".version"), stamp(asset));
    })().finally(() => this.fetching.delete(key));
    this.fetching.set(key, work);
    return work;
  }

  /** Camera details need the original. One that is only in iCloud is not downloaded just to be looked at. */
  private async details(asset: Asset, engine: EngineCall): Promise<unknown> {
    try {
      await this.fetch(asset, false);
    } catch {
      return {
        metadataStatus: "unavailable",
        width: asset.width,
        height: asset.height,
        camera: null, lens: null, iso: null, shutter: null, aperture: null, focalLength: null, exposureBias: null, mode: null,
        capturedAt: asset.capturedAt ?? null,
        latitude: asset.latitude ?? null,
        longitude: asset.longitude ?? null,
        altitude: null,
      };
    }
    return engine("photo_details", { path: asset.path });
  }

  /**
   * Favorite is Photos' own flag, so it is written there first. A Trash mark
   * exists only in Still Bird; taking it off a photo that Photos still holds
   * as a favorite shows the favorite again instead of clearing it.
   */
  private async saveReview(asset: Asset, payload: Record<string, unknown>, engine: EngineCall): Promise<unknown> {
    let mark = payload.mark;
    if (mark === "none" && asset.mark === "trash" && asset.favorite) mark = "keep";
    const favorite = mark === "keep" ? true : mark === "none" ? false : null;
    if (favorite !== null && favorite !== asset.favorite) {
      await this.helper("favorite", { id: asset.id, value: favorite });
      asset.favorite = favorite;
    }
    await engine("save_review", { ...payload, mark });
    if (typeof mark === "string") asset.mark = mark;
    return { mark };
  }

  private planTrash(items: Array<{ file: Record<string, unknown>; asset: Asset }>): unknown {
    return {
      trashLabel: "Recently Deleted",
      local: items.map(({ file, asset }) => ({ path: asset.path, bytes: file.bytes, modifiedUnixMs: file.modifiedUnixMs })),
      permanent: [],
      library: "photos",
    };
  }

  /** Photos moves the items to Recently Deleted after macOS asks the person to confirm. */
  private async commitTrash(assets: Asset[], engine: EngineCall): Promise<unknown> {
    const reply = await this.helper<{ deleted: string[]; cancelled: boolean }>("delete", { ids: assets.map((asset) => asset.id) });
    const result = { moved: [], deleted: [] as string[], missing: [] as string[], failures: [] as string[], library: "photos", cancelled: reply.cancelled === true };
    if (result.cancelled) return result;
    const deleted = new Set(reply.deleted);
    for (const asset of assets) (deleted.has(asset.id) ? result.deleted : result.missing).push(asset.path);
    const gone = [...result.deleted, ...result.missing];
    try {
      await engine("clear_removed_marks", { paths: gone });
    } catch (error) {
      result.failures.push(error instanceof Error ? error.message : String(error));
    }
    for (const path of gone) {
      this.assets.delete(path);
      this.inUse.delete(path);
      await rm(dirname(path), { recursive: true, force: true }).catch(() => {});
    }
    return result;
  }

  /** Add each item to an album named for its day, inside one folder in Photos. Nothing is moved. */
  private async organizeByDate(items: Array<{ file: Record<string, unknown>; asset: Asset }>): Promise<unknown> {
    const days = new Map<string, string[]>();
    for (const { file, asset } of items) {
      const day = String(file.day ?? "");
      if (!DAY.test(day)) throw new Error("The date album name is not a date.");
      days.set(day, [...(days.get(day) ?? []), asset.id]);
    }
    const albums = [...days.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([title, ids]) => ({ title, ids }));
    const record = await this.helper<PhotosOrganizeRecord>("organize", { folder: PHOTOS_ORGANIZE_FOLDER, albums });
    return { ...this.organizeResult(record), record };
  }

  /**
   * Add each item to the album its `folder` names end in, inside folders for the names before
   * it, all within the same folder in Photos as the date albums. Nothing is moved.
   */
  private async organizeIntoAlbums(items: Array<{ file: Record<string, unknown>; asset: Asset }>): Promise<unknown> {
    const groups = new Map<string, { title: string; path: string[]; ids: string[] }>();
    for (const { file, asset } of items) {
      const names = Array.isArray(file.folder) ? (file.folder as unknown[]) : [];
      if (names.length === 0 || names.length > MAX_ALBUM_DEPTH || !names.every(isAlbumName)) throw new Error("The album name can't be used in Photos.");
      const key = names.join("\0");
      const group = groups.get(key) ?? { title: names[names.length - 1], path: names.slice(0, -1), ids: [] };
      group.ids.push(asset.id);
      groups.set(key, group);
    }
    // In the order the window gave them, which is the order the albums appear in Photos.
    const record = await this.helper<PhotosOrganizeRecord>("organize", { folder: PHOTOS_ORGANIZE_FOLDER, albums: [...groups.values()] });
    return { ...this.organizeResult(record), record };
  }

  private async undoOrganize(record: PhotosOrganizeRecord): Promise<unknown> {
    await this.helper("undoOrganize", record as unknown as Record<string, unknown>);
    return this.organizeResult(record);
  }

  /** The same shape as moving files into date folders, so the window counts both alike. */
  private organizeResult(record: PhotosOrganizeRecord): { moved: unknown[]; failures: string[]; createdFolders: string[]; library: string } {
    const byId = new Map([...this.assets.values()].map((asset) => [asset.id, asset]));
    const moved = record.albums.flatMap((album) =>
      album.added.flatMap((id) => {
        const asset = byId.get(id);
        return asset ? [{ from: asset.path, to: asset.path, bytes: asset.bytes, modifiedUnixMs: asset.createdUnixMs }] : [];
      }),
    );
    return { moved, failures: [], createdFolders: record.albums.filter((album) => album.created).map((album) => album.title), library: "photos" };
  }

  /** Save an edited copy as a new item in Photos, or directly to a chosen folder on disk. */
  private async exportEdit(asset: Asset, payload: Record<string, unknown>, engine: EngineCall): Promise<string> {
    const toDisk = payload.toDisk === true;
    if (toDisk) {
      const destination = typeof payload.destination === "string" ? payload.destination : "";
      if (!destination) throw new Error("Choose where to save the edited copy.");
      await this.fetch(asset, true);
      const { toDisk: _drop, ...enginePayload } = payload;
      return await engine("export_edit", enginePayload) as string;
    }
    const name = basename(String(payload.destination ?? ""));
    if (!name || name.startsWith(".")) throw new Error("Choose a name for the edited copy.");
    await this.fetch(asset, true);
    const folder = await mkdtemp(join(this.root, "Edit-"));
    try {
      const file = join(folder, name);
      const { overwrite: _dropOverwrite, toDisk: _dropToDisk, ...enginePayload } = payload;
      await engine("export_edit", { ...enginePayload, destination: file });
      const added = await this.helper<{ id: string }>("import", { file, ...(this.album ? { album: this.album } : {}) });
      if (typeof added?.id !== "string" || !IDENTIFIER.test(added.id)) throw new Error("Photos did not add the edited copy.");
      return join(this.directories().originals, ...added.id.split("/"), name);
    } finally {
      await rm(folder, { recursive: true, force: true }).catch(() => {});
    }
  }

  /** Remove the originals fetched longest ago once they pass the limit. Photos still has every one. */
  private async prune(): Promise<void> {
    const { originals } = this.directories();
    const files: Array<{ path: string; bytes: number; modified: number }> = [];
    const walk = async (folder: string): Promise<void> => {
      for (const entry of await readdir(folder, { withFileTypes: true })) {
        const path = join(folder, entry.name);
        if (entry.isDirectory()) await walk(path);
        else if (entry.isFile() && !entry.name.startsWith(".")) {
          const info = await stat(path);
          files.push({ path, bytes: info.size, modified: info.mtimeMs });
        }
      }
    };
    await walk(originals);
    let total = files.reduce((sum, file) => sum + file.bytes, 0);
    if (total <= this.cacheBytes) return;
    files.sort((a, b) => a.modified - b.modified);
    for (const file of files) {
      if (total <= this.cacheBytes * 0.75) break;
      if (this.inUse.has(file.path)) continue;
      await rm(dirname(file.path), { recursive: true, force: true });
      total -= file.bytes;
    }
  }
}
