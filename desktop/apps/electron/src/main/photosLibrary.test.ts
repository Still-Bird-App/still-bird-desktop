// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PhotosLibrary, type EngineCall, type PhotosHelper } from "./photosLibrary";
import { isPhotosAlbumFolder, PHOTOS_ACCESS_NEEDED, PHOTOS_FOLDER } from "../shared/photosLibrary";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const ALBUM = { id: "ALBUM-1/L0/040", title: "Birds: Spring / 2026" };
const egret = { id: "AAAA-1/L0/001", name: "IMG_1.HEIC", media: "photo", width: 4000, height: 3000, bytes: 1200, createdUnixMs: 1_700_000_000_000, favorite: true, capturedAt: "2023-11-15T06:13:20.000+08:00", latitude: 1.3, longitude: 103.8 };
const heron = { id: "BBBB-2/L0/001", name: "IMG_2.JPG", media: "photo", width: 6000, height: 4000, bytes: 3400, createdUnixMs: 1_700_000_100_000, favorite: false };
const clip = { id: "CCCC-3/L0/001", name: "clip.MOV", media: "video", width: 1920, height: 1080, bytes: 9000, createdUnixMs: 1_700_000_200_000, favorite: false, duration: 12.5 };

type Calls = Array<[string, Record<string, unknown>]>;

/** A library on a throwaway folder, with a helper and an engine that record what they are asked. */
function setup(options: { listed?: unknown[]; helper?: (cmd: string, args: Record<string, unknown>) => unknown; cacheBytes?: number } = {}) {
  const root = join(mkdtempSync(join(tmpdir(), "still-photos-library-")), PHOTOS_FOLDER);
  roots.push(dirname(root));
  const helperCalls: Calls = [];
  const engineCalls: Calls = [];
  const listed = options.listed ?? [egret, heron, clip];
  const helper = vi.fn(async (cmd: string, args: Record<string, unknown> = {}, onEvent?: (event: string, data: unknown) => void) => {
    helperCalls.push([cmd, args]);
    const custom = options.helper?.(cmd, args);
    if (custom !== undefined) return custom;
    if (cmd === "status") return { authorization: "authorized" };
    if (cmd === "albums") return { albums: [{ ...ALBUM, kind: "album", count: 3 }, { id: "../escape", title: "bad", kind: "album", count: 1 }] };
    if (cmd === "assets") {
      onEvent?.("progress", { done: 0, total: listed.length });
      return { title: ALBUM.title, assets: listed };
    }
    if (cmd === "export") {
      mkdirSync(dirname(String(args.destination)), { recursive: true });
      writeFileSync(String(args.destination), "original bytes");
      return { bytes: 14 };
    }
    if (cmd === "picture") return { jpegBase64: "QUFB", width: Number(args.edge), height: 2 };
    if (cmd === "delete") return { deleted: args.ids, cancelled: false };
    return null;
  }) as unknown as PhotosHelper;
  const engine: EngineCall = vi.fn(async (command: string, args: Record<string, unknown>) => {
    engineCalls.push([command, args]);
    if (command === "scan_listed") {
      const photos = (args.photos as Array<{ relativePath: string; favorite: boolean }>).map((photo) => ({
        path: join(String(args.root), photo.relativePath),
        mark: photo.favorite ? "keep" : "none",
      }));
      return { photos, reviewWarning: null, birds: [] };
    }
    if (command === "inspect_folder") return { canonicalPath: args.path, isFirstOpen: true, qualityReady: true };
    if (command === "export_edit") {
      writeFileSync(String(args.destination), "edited");
      return args.destination;
    }
    return { command };
  });
  const library = new PhotosLibrary(root, helper, options.cacheBytes);
  return { root, library, helper, engine, helperCalls, engineCalls };
}

async function opened(options: Parameters<typeof setup>[0] = {}) {
  const context = setup(options);
  const folder = context.library.folderFor(ALBUM);
  const scan = (await context.library.handle("scan_folder", { path: folder }, context.engine)) as { photos: Array<{ path: string; mark: string }>; library: string };
  const [egretPath, heronPath, clipPath] = scan.photos.map((photo) => photo.path);
  context.helperCalls.length = 0;
  context.engineCalls.length = 0;
  return { ...context, folder, scan, egretPath, heronPath, clipPath };
}

describe("albums", () => {
  it("asks macOS for access once, then lists albums whose identifiers can name a folder", async () => {
    let asked = false;
    const { library, helperCalls } = setup({
      helper: (cmd) => {
        if (cmd === "status") return { authorization: asked ? "authorized" : "notDetermined" };
        if (cmd === "authorize") { asked = true; return { authorization: "authorized" }; }
        return undefined;
      },
    });
    expect(await library.albums()).toEqual([{ ...ALBUM, kind: "album", count: 3 }]);
    expect(helperCalls.map(([cmd]) => cmd)).toEqual(["status", "authorize", "albums"]);
  });

  it.each(["notDetermined", "authorized", "limited", "denied", "restricted"])("reads that access is %s without asking macOS", async (authorization) => {
    const { library, helperCalls } = setup({ helper: (cmd) => (cmd === "status" ? { authorization } : undefined) });
    expect(await library.access()).toBe(authorization);
    expect(helperCalls).toEqual([["status", {}]]);
  });

  it("takes an answer it doesn't know as no access", async () => {
    const { library } = setup({ helper: (cmd) => (cmd === "status" ? { authorization: "somethingNew" } : undefined) });
    expect(await library.access()).toBe("denied");
  });

  it.each(["denied", "restricted"])("explains how to allow access when it is %s", async (authorization) => {
    const { library, helperCalls } = setup({ helper: (cmd) => (cmd === "status" ? { authorization } : undefined) });
    await expect(library.albums()).rejects.toThrow(PHOTOS_ACCESS_NEEDED);
    expect(helperCalls.map(([cmd]) => cmd)).toEqual(["status"]);
  });

  it("gives each album a folder named for it that only it answers for", () => {
    const { library, root } = setup();
    const folder = library.folderFor(ALBUM);
    expect(basename(folder)).toBe("Birds- Spring - 2026");
    expect(statSync(folder).isDirectory()).toBe(true);
    expect(isPhotosAlbumFolder(folder)).toBe(true);
    expect(library.isAlbumFolder(folder)).toBe(true);
    expect(library.isAlbumFolder(join(dirname(root), "Field day"))).toBe(false);
    expect(library.isAsset(folder)).toBe(false);
    expect(() => library.folderFor({ id: "../../etc", title: "x" })).toThrow("Choose an album");
    expect(basename(library.folderFor({ id: "ALBUM-2", title: " ../ " }))).toBe("-");
    expect(basename(library.folderFor({ id: "ALBUM-3", title: "" }))).toBe("Album");
  });
});

describe("opening an album", () => {
  it("lists it through the helper and hands the engine paths under one shared root", async () => {
    const context = setup({ listed: [egret, heron, clip, { ...heron }, { ...egret, id: "../x", name: "a.jpg" }, { ...egret, id: "DDDD", name: "../b.jpg" }] });
    const folder = context.library.folderFor(ALBUM);
    const progress = vi.fn();
    const scan = (await context.library.handle("scan_folder", { path: folder }, context.engine, progress)) as { library: string; photos: unknown[] };
    expect(scan.library).toBe("photos");
    expect(context.helperCalls).toEqual([["assets", { album: ALBUM.id }]]);
    expect(progress).toHaveBeenCalledWith({ phase: "reading", done: 0, total: 6 });
    const [command, args] = context.engineCalls[0];
    expect(command).toBe("scan_listed");
    expect(args.folder).toBe(folder);
    expect(args.root).toBe(join(realpathSync(context.root), "Originals"));
    expect(args.photos).toEqual([
      { relativePath: "AAAA-1/L0/001/IMG_1.HEIC", name: "IMG_1.HEIC", bytes: 1200, modifiedUnixMs: 1_700_000_000_000, width: 4000, height: 3000,
        capturedAt: egret.capturedAt, latitude: 1.3, longitude: 103.8, favorite: true, duration: null },
      { relativePath: "BBBB-2/L0/001/IMG_2.JPG", name: "IMG_2.JPG", bytes: 3400, modifiedUnixMs: 1_700_000_100_000, width: 6000, height: 4000,
        capturedAt: null, latitude: null, longitude: null, favorite: false, duration: null },
      { relativePath: "CCCC-3/L0/001/clip.MOV", name: "clip.MOV", bytes: 9000, modifiedUnixMs: 1_700_000_200_000, width: 1920, height: 1080,
        capturedAt: null, latitude: null, longitude: null, favorite: false, duration: 12.5 },
    ]);
    expect(context.library.originals).toBe(args.root);
  });

  it("asks Photos for only the items between a time filter's dates", async () => {
    const context = setup({ listed: [{ ...heron, modifiedUnixMs: 1_800_000_000_000 }] });
    const folder = context.library.folderFor(ALBUM);
    const captured = { field: "captured", from: "2023-11-15", to: "2023-11-15", fromUnixMs: 1_699_977_600_000, toExclusiveUnixMs: 1_700_064_000_000 };
    const scan = (await context.library.handle("scan_folder", { path: folder, timeFilter: captured }, context.engine)) as { library: string; photos: Array<{ path: string }> };
    // Photos compares instants, so the helper is sent those and not the calendar dates.
    expect(context.helperCalls).toEqual([["assets", { album: ALBUM.id, filter: { field: "captured", fromUnixMs: 1_699_977_600_000, toExclusiveUnixMs: 1_700_064_000_000 } }]]);
    expect(scan.photos).toHaveLength(1);
    expect(scan.photos[0]).toMatchObject({ photosModifiedUnixMs: 1_800_000_000_000 });
    // The window then knows the album as the listed items alone.
    const unlisted = join(realpathSync(context.root), "Originals", ...egret.id.split("/"), egret.name);
    await expect(context.library.handle("photo_thumbnail", { path: unlisted }, context.engine)).rejects.toThrow("no longer in the open Photos album");
    expect(await context.library.handle("photo_thumbnail", { path: scan.photos[0].path }, context.engine)).toMatchObject({ jpegBase64: "QUFB" });
    // An item is still stamped by its capture time, so a favorite or an edit of its details doesn't make it a new file.
    expect((context.engineCalls[0][1].photos as Array<{ modifiedUnixMs: number }>)[0].modifiedUnixMs).toBe(heron.createdUnixMs);

    context.helperCalls.length = 0;
    await context.library.handle("scan_folder", { path: folder, timeFilter: { field: "modified", from: "2023-11-15", fromUnixMs: 1_699_977_600_000 } }, context.engine);
    await context.library.handle("scan_folder", { path: folder, timeFilter: { field: "modified", to: "2023-11-15", toExclusiveUnixMs: 1_700_064_000_000 } }, context.engine);
    expect(context.helperCalls).toEqual([
      ["assets", { album: ALBUM.id, filter: { field: "modified", fromUnixMs: 1_699_977_600_000 } }],
      ["assets", { album: ALBUM.id, filter: { field: "modified", toExclusiveUnixMs: 1_700_064_000_000 } }],
    ]);
  });

  it("refuses a filter Photos can't apply, and lists everything when the filter names no day", async () => {
    const context = setup();
    const folder = context.library.folderFor(ALBUM);
    const scan = (timeFilter: unknown) => context.library.handle("scan_folder", { path: folder, timeFilter }, context.engine);
    // Photos has no date for when a file was created on disk.
    await expect(scan({ field: "created", from: "2023-11-15", fromUnixMs: 1_699_977_600_000 })).rejects.toThrow("Photos keeps no separate file creation date");
    await expect(scan({ field: "captured", from: "2023-11-15" })).rejects.toThrow("time filter is not valid");
    await expect(scan({ field: "sometime", fromUnixMs: 1 })).rejects.toThrow("time filter is not valid");
    expect(context.helperCalls).toEqual([]);
    expect(context.engineCalls).toEqual([]);

    for (const none of [null, undefined, { field: "captured" }, { field: "created" }]) await scan(none);
    expect(context.helperCalls).toEqual(Array.from({ length: 4 }, () => ["assets", { album: ALBUM.id }]));
  });

  it("keeps a fetched original when only the date the item changed in Photos moved", async () => {
    const context = await opened({ listed: [{ ...egret, modifiedUnixMs: 1_700_000_000_500 }, heron, clip] });
    await context.library.handle("measure_photo", { path: context.egretPath }, context.engine);
    expect(context.helperCalls.map(([cmd]) => cmd)).toEqual(["export"]);
    // Marked a favorite in Photos: the modification date moves, the picture is the same.
    const later = setupAgain(context, [{ ...egret, modifiedUnixMs: 1_800_000_000_000 }, heron, clip]);
    await later.library.handle("scan_folder", { path: context.folder, timeFilter: { field: "modified", from: "2026-01-01", fromUnixMs: 1_767_225_600_000 } }, later.engine);
    later.helperCalls.length = 0;
    await later.library.handle("measure_photo", { path: context.egretPath }, later.engine);
    expect(later.helperCalls).toEqual([]);
  });

  it("opens with the plain scan, and leaves folders on disk to the engine", async () => {
    const { library, engine, root } = setup();
    const folder = library.folderFor(ALBUM);
    expect(await library.handle("inspect_folder", { path: folder }, engine)).toMatchObject({ isFirstOpen: false, qualityReady: true });
    const disk = join(dirname(root), "Field day");
    for (const command of ["inspect_folder", "scan_folder", "photo_thumbnail", "save_review", "photo_details"]) {
      expect(library.handle(command, { path: disk }, engine)).toBeUndefined();
    }
    expect(library.handle("plan_trash", { files: [{ path: join(disk, "a.jpg") }] }, engine)).toBeUndefined();
    expect(library.handle("restore_organize", { moved: [], createdFolders: [] }, engine)).toBeUndefined();
  });

  it("drops a listing that another scan or a cancellation overtook", async () => {
    let finish: (value: unknown) => void = () => {};
    const { library, engine, engineCalls, helperCalls, root } = setup({
      helper: (cmd) => (cmd === "assets" ? new Promise((resolve) => { finish = resolve; }) : undefined),
    });
    const folder = library.folderFor(ALBUM);
    const first = library.handle("scan_folder", { path: folder }, engine);
    await vi.waitFor(() => expect(helperCalls.map(([cmd]) => cmd)).toContain("assets"));
    expect(library.handle("cancel_scan", {}, engine)).toBeUndefined();
    expect(helperCalls.map(([cmd]) => cmd)).toContain("cancel");
    finish({ assets: [egret] });
    await expect(first).rejects.toThrow("cancelled");

    const second = library.handle("scan_folder", { path: folder }, engine);
    await vi.waitFor(() => expect(helperCalls.filter(([cmd]) => cmd === "assets")).toHaveLength(2));
    expect(library.handle("scan_folder", { path: join(dirname(root), "Field day") }, engine)).toBeUndefined();
    finish({ assets: [egret] });
    await expect(second).rejects.toThrow("cancelled");
    expect(engineCalls).toEqual([]);
  });
});

describe("an open album", () => {
  it("shows pictures from Photos without fetching originals", async () => {
    const { library, engine, egretPath, clipPath, helperCalls, engineCalls } = await opened();
    expect(await library.handle("photo_thumbnail", { path: egretPath }, engine)).toEqual({ jpegBase64: "QUFB", width: 600, height: 2 });
    expect(await library.handle("photo_preview", { path: clipPath }, engine)).toMatchObject({ width: 2048 });
    expect(helperCalls).toEqual([["picture", { id: egret.id, edge: 600 }], ["picture", { id: clip.id, edge: 2048 }]]);
    expect(engineCalls).toEqual([]);
    expect(existsSync(egretPath)).toBe(false);
  });

  it("fetches an original once for the commands that read it, and again when Photos holds a new version", async () => {
    const context = await opened();
    const { library, engine, egretPath, helperCalls, engineCalls } = context;
    const both = await Promise.all([
      library.handle("identify_photo", { path: egretPath, mode: "best" }, engine),
      library.handle("photo_region_preview", { path: egretPath, region: [0, 0, 1, 1] }, engine),
    ]);
    expect(both).toEqual([{ command: "identify_photo" }, { command: "photo_region_preview" }]);
    await library.handle("measure_photo", { path: egretPath }, engine);
    expect(helperCalls).toEqual([["export", { id: egret.id, destination: egretPath, network: true }]]);
    expect(engineCalls.map(([command]) => command)).toEqual(["identify_photo", "photo_region_preview", "measure_photo"]);
    expect(existsSync(egretPath)).toBe(true);

    // Edited in Photos: the same item now has another size, so the copy on disk is stale.
    const edited = setupAgain(context, [{ ...egret, bytes: 999 }, heron, clip]);
    await edited.library.handle("scan_folder", { path: context.folder }, edited.engine);
    edited.helperCalls.length = 0;
    await edited.library.handle("measure_photo", { path: egretPath }, edited.engine);
    expect(edited.helperCalls).toEqual([["export", { id: egret.id, destination: egretPath, network: true }]]);
    edited.helperCalls.length = 0;
    await edited.library.handle("measure_photo", { path: egretPath }, edited.engine);
    expect(edited.helperCalls).toEqual([]);
  });

  it("reads camera details from an original on this Mac, and never downloads one just to look", async () => {
    const local = await opened();
    expect(await local.library.handle("photo_details", { path: local.egretPath }, local.engine)).toEqual({ command: "photo_details" });
    expect(local.helperCalls).toEqual([["export", { id: egret.id, destination: local.egretPath, network: false }]]);

    const cloud = await opened({ helper: (cmd) => { if (cmd === "export") throw new Error("not on this Mac"); return undefined; } });
    expect(await cloud.library.handle("photo_details", { path: cloud.egretPath }, cloud.engine)).toMatchObject({
      metadataStatus: "unavailable", width: 4000, height: 3000, camera: null, capturedAt: egret.capturedAt, latitude: 1.3, longitude: 103.8,
    });
    expect(cloud.engineCalls).toEqual([]);
    // Identification does need the original, and says why it couldn't have it.
    await expect(cloud.library.handle("identify_photo", { path: cloud.egretPath }, cloud.engine)).rejects.toThrow("not on this Mac");
  });

  it("writes favorites to Photos first and keeps ratings and Trash marks in Still Bird", async () => {
    const { library, engine, egretPath, heronPath, helperCalls, engineCalls } = await opened();
    // A rating alone doesn't touch Photos.
    expect(await library.handle("save_review", { path: heronPath, rating: 4, mark: "none" }, engine)).toEqual({ mark: "none" });
    expect(helperCalls).toEqual([]);
    await library.handle("save_review", { path: heronPath, rating: 4, mark: "keep" }, engine);
    expect(helperCalls).toEqual([["favorite", { id: heron.id, value: true }]]);
    // A Trash mark leaves Photos' favorite alone; taking it off shows the favorite again.
    await library.handle("save_review", { path: egretPath, rating: 0, mark: "trash" }, engine);
    expect(await library.handle("save_review", { path: egretPath, rating: 0, mark: "none" }, engine)).toEqual({ mark: "keep" });
    expect(helperCalls).toHaveLength(1);
    // Clearing the favorite itself is written to Photos.
    await library.handle("save_review", { path: egretPath, rating: 0, mark: "none" }, engine);
    expect(helperCalls[1]).toEqual(["favorite", { id: egret.id, value: false }]);
    expect(engineCalls.map(([, args]) => args.mark)).toEqual(["none", "keep", "trash", "keep", "none"]);
  });

  it("does not save a favorite Photos refused", async () => {
    const { library, engine, heronPath, engineCalls } = await opened({ helper: (cmd) => { if (cmd === "favorite") throw new Error("Photos refused"); return undefined; } });
    await expect(library.handle("save_review", { path: heronPath, rating: 0, mark: "keep" }, engine)).rejects.toThrow("Photos refused");
    expect(engineCalls).toEqual([]);
  });

  it("deletes through Photos, clears the marks, and forgets what is gone", async () => {
    const { library, engine, egretPath, heronPath, helperCalls, engineCalls } = await opened({
      helper: (cmd, args) => (cmd === "delete" ? { deleted: (args.ids as string[]).slice(0, 1), cancelled: false } : undefined),
    });
    await library.handle("measure_photo", { path: egretPath }, engine);
    helperCalls.length = 0;
    engineCalls.length = 0;
    const files = [{ path: egretPath, bytes: 1200, modifiedUnixMs: 1 }, { path: heronPath, bytes: 3400, modifiedUnixMs: 2 }];
    expect(await library.handle("plan_trash", { files }, engine)).toEqual({ trashLabel: "Recently Deleted", local: files, permanent: [], library: "photos" });
    expect(await library.handle("commit_trash", { files }, engine)).toEqual({
      moved: [], deleted: [egretPath], missing: [heronPath], failures: [], library: "photos", cancelled: false,
    });
    expect(helperCalls).toEqual([["delete", { ids: [egret.id, heron.id] }]]);
    expect(engineCalls).toEqual([["clear_removed_marks", { paths: [egretPath, heronPath] }]]);
    expect(existsSync(egretPath)).toBe(false);
    await expect(library.handle("photo_thumbnail", { path: egretPath }, engine)).rejects.toThrow("no longer in the open Photos album");
  });

  it("changes nothing when the person declines macOS's confirmation", async () => {
    const { library, engine, egretPath, engineCalls } = await opened({ helper: (cmd) => (cmd === "delete" ? { deleted: [], cancelled: true } : undefined) });
    const result = await library.handle("commit_trash", { files: [{ path: egretPath }] }, engine);
    expect(result).toMatchObject({ cancelled: true, deleted: [], missing: [] });
    expect(engineCalls).toEqual([]);
    expect(await library.handle("photo_thumbnail", { path: egretPath }, engine)).toBeTruthy();
  });

  it("organizes by adding to date albums, and undoes exactly that", async () => {
    const record = {
      folder: { id: "FOLDER", title: "Still Bird", created: true },
      albums: [
        { id: "DAY-1", title: "2023-11-14", created: true, added: [egret.id] },
        { id: "DAY-2", title: "2023-11-15", created: false, added: [] },
      ],
    };
    const { library, engine, egretPath, heronPath, helperCalls, engineCalls } = await opened({ helper: (cmd) => (cmd === "organize" ? record : undefined) });
    const files = [{ path: heronPath, day: "2023-11-15" }, { path: egretPath, day: "2023-11-14" }];
    const result = (await library.handle("organize_by_date", { files }, engine)) as { record: unknown };
    expect(helperCalls).toEqual([["organize", { folder: "Still Bird", albums: [{ title: "2023-11-14", ids: [egret.id] }, { title: "2023-11-15", ids: [heron.id] }] }]]);
    expect(result).toEqual({
      moved: [{ from: egretPath, to: egretPath, bytes: 1200, modifiedUnixMs: egret.createdUnixMs }],
      failures: [], createdFolders: ["2023-11-14"], library: "photos", record,
    });
    await library.handle("restore_organize", { moved: [], createdFolders: [], record }, engine);
    expect(helperCalls[1]).toEqual(["undoOrganize", record]);
    expect(engineCalls).toEqual([]);
    await expect(library.handle("organize_by_date", { files: [{ path: egretPath, day: "../x" }] }, engine)).rejects.toThrow("not a date");
  });

  it("organizes into albums inside folders, in the order given, and undoes exactly that", async () => {
    const record = {
      folder: { id: "FOLDER", title: "Still Bird", created: false },
      folders: [{ id: "ORDER", title: "Pelecaniformes", depth: 1 }, { id: "FAMILY", title: "Herons", depth: 2 }],
      albums: [
        { id: "ALBUM-EGRET", title: "Little Egret", created: true, added: [egret.id, clip.id] },
        { id: "ALBUM-ORDER", title: "Pelecaniformes", created: false, added: [] },
      ],
    };
    const { library, engine, egretPath, heronPath, clipPath, helperCalls, engineCalls } = await opened({ helper: (cmd) => (cmd === "organize" ? record : undefined) });
    const species = ["Pelecaniformes", "Herons", "Little Egret"];
    const files = [{ path: egretPath, folder: species }, { path: heronPath, folder: ["Pelecaniformes"] }, { path: clipPath, folder: species }];
    const result = await library.handle("organize_into_folders", { files }, engine);
    // The last name is the album; the names before it are folders inside Still Bird's own.
    expect(helperCalls).toEqual([["organize", {
      folder: "Still Bird",
      albums: [
        { title: "Little Egret", path: ["Pelecaniformes", "Herons"], ids: [egret.id, clip.id] },
        { title: "Pelecaniformes", path: [], ids: [heron.id] },
      ],
    }]]);
    // Only what Photos added counts: the heron was in its album already.
    expect(result).toEqual({
      moved: [
        { from: egretPath, to: egretPath, bytes: 1200, modifiedUnixMs: egret.createdUnixMs },
        { from: clipPath, to: clipPath, bytes: 9000, modifiedUnixMs: clip.createdUnixMs },
      ],
      failures: [], createdFolders: ["Little Egret"], library: "photos", record,
    });
    await library.handle("restore_organize", { moved: [], createdFolders: [], record }, engine);
    expect(helperCalls[1]).toEqual(["undoOrganize", record]);
    expect(engineCalls).toEqual([]);
  });

  it("refuses album names Photos can't show, and leaves files on disk to the engine", async () => {
    const { library, engine, egretPath, helperCalls } = await opened();
    for (const folder of [[], [""], ["Herons", " "], ["a\nb"], "Herons", Array(9).fill("x")]) {
      await expect(library.handle("organize_into_folders", { files: [{ path: egretPath, folder }] }, engine)).rejects.toThrow("can't be used in Photos");
    }
    await expect(library.handle("organize_into_folders", { files: [{ path: egretPath, folder: ["Herons"] }, { path: "/pics/a.jpg", folder: ["Herons"] }] }, engine))
      .rejects.toThrow("no longer in the open Photos album");
    expect(helperCalls).toEqual([]);
    expect(library.handle("organize_into_folders", { files: [{ path: "/pics/a.jpg", folder: ["Herons"] }] }, engine)).toBeUndefined();
  });

  it("saves an edited copy as a new item in the open album", async () => {
    const { library, engine, root, egretPath, helperCalls, engineCalls } = await opened({ helper: (cmd) => (cmd === "import" ? { id: "NEW-9/L0/001", inAlbum: true } : undefined) });
    const saved = await library.handle("export_edit", { path: egretPath, edit: {}, format: "jpeg", destination: join(dirname(egretPath), "IMG_1 edited.jpg") }, engine);
    expect(saved).toBe(join(library.originals!, "NEW-9", "L0", "001", "IMG_1 edited.jpg"));
    expect(helperCalls.map(([cmd]) => cmd)).toEqual(["export", "import"]);
    const [, imported] = helperCalls[1];
    expect(imported.album).toBe(ALBUM.id);
    expect(basename(String(imported.file))).toBe("IMG_1 edited.jpg");
    // The engine wrote the copy to a scratch folder, which is gone once Photos has it.
    expect(engineCalls[0][1].destination).toBe(imported.file);
    expect(String(imported.file).startsWith(join(root, "Edit-"))).toBe(true);
    expect(existsSync(dirname(String(imported.file)))).toBe(false);
  });

  it("exports an edited Photos item directly to disk without importing when toDisk is set", async () => {
    const { library, engine, root, egretPath, helperCalls, engineCalls } = await opened();
    const target = join(root, "IMG_1 edited.jpg");
    const saved = await library.handle("export_edit", {
      path: egretPath,
      edit: {},
      format: "jpeg",
      destination: target,
      overwrite: true,
      toDisk: true,
    }, engine);
    expect(saved).toBe(target);
    expect(helperCalls.map(([cmd]) => cmd)).toEqual(["export"]);
    expect(engineCalls[0][1].destination).toBe(target);
    expect(engineCalls[0][1].overwrite).toBe(true);
    expect(engineCalls[0][1].toDisk).toBeUndefined();
  });

  it("fetches a video when it is played, and refuses what needs a file of the person's own", async () => {
    const { library, clipPath, helperCalls, root } = await opened();
    await library.prepare(join(dirname(root), "Field day", "clip.mov"));
    expect(helperCalls).toEqual([]);
    await library.prepare(clipPath);
    expect(helperCalls).toEqual([["export", { id: clip.id, destination: clipPath, network: true }]]);
    expect(() => library.refuse(clipPath)).toThrow("isn't available");
    expect(() => library.refuse(join(dirname(root), "Field day", "clip.mov"))).not.toThrow();
  });

  it("keeps fetched originals within a limit, oldest first, sparing the ones in use", async () => {
    const context = await opened({ cacheBytes: 40 });
    const { library, engine, egretPath, heronPath, clipPath, folder } = context;
    for (const path of [egretPath, heronPath]) await library.handle("measure_photo", { path }, engine);
    utimesSync(egretPath, new Date(1_000_000), new Date(1_000_000));
    // The next run of the app opens the album again: 28 bytes fit the limit of 40, a third original doesn't.
    const next = setupAgain(context);
    await next.library.handle("scan_folder", { path: folder }, next.engine);
    expect([existsSync(egretPath), existsSync(heronPath)]).toEqual([true, true]);
    await next.library.handle("measure_photo", { path: clipPath }, next.engine);
    await next.library.handle("scan_folder", { path: folder }, next.engine);
    expect([existsSync(egretPath), existsSync(heronPath), existsSync(clipPath)]).toEqual([false, true, true]);
  });
});

describe("saving a Live Photo into Photos", () => {
  const photo = Uint8Array.from([0xff, 0xd8, 1]);
  const movie = Uint8Array.from([0, 0, 0, 2]);

  /** A helper that decides access to add, and reads the pair it is handed while the files are still there. */
  function adding(access: string, added: unknown = { id: "LIVE-1/L0/001" }) {
    const seen: Array<{ names: string[]; photo: number[]; video: number[] }> = [];
    let status = access;
    const context = setup({
      helper: (cmd, args) => {
        if (cmd === "status" && args.access === "add") return { authorization: status };
        if (cmd === "authorize" && args.access === "add") return { authorization: (status = status === "notDetermined" ? "authorized" : status) };
        if (cmd === "importLivePhoto") {
          const files = [String(args.photo), String(args.video)];
          expect(dirname(files[0])).toBe(dirname(files[1]));
          seen.push({ names: files.map((file) => basename(file)), photo: [...readFileSync(files[0])], video: [...readFileSync(files[1])] });
          if (added instanceof Error) throw added;
          return added;
        }
        return undefined;
      },
    });
    /** What is left in the app's Photos folder: nothing of the pair once Photos has it. */
    const left = () => (existsSync(context.root) ? readdirSync(context.root) : []);
    return { ...context, seen, left };
  }

  it("asks macOS for leave to add, once, and hands Photos the pair under one name", async () => {
    const { library, helperCalls, seen, left, root } = adding("notDetermined");
    // The app's Photos folder doesn't exist until something needs it.
    expect(existsSync(root)).toBe(false);
    await library.allowAdding();
    await library.addLivePhoto("DSC_4203_Still Bird.jpg", photo, movie);
    expect(helperCalls.map(([cmd, args]) => [cmd, args.access])).toEqual([
      ["status", "add"], ["authorize", "add"],
      ["status", "add"], ["importLivePhoto", undefined],
    ]);
    expect(seen).toEqual([{ names: ["DSC_4203_Still Bird.jpg", "DSC_4203_Still Bird.mov"], photo: [...photo], video: [...movie] }]);
    const handed = helperCalls.at(-1)?.[1] as { photo: string };
    expect(handed.photo.startsWith(join(root, "Live-"))).toBe(true);
    expect(left()).toEqual([]);
    // Only leave to add was asked for: the library itself stays closed.
    expect(helperCalls.some(([cmd, args]) => (cmd === "status" || cmd === "authorize") && args.access !== "add")).toBe(false);
  });

  it("adds nothing when macOS says no, and says where to allow it", async () => {
    for (const access of ["denied", "restricted"]) {
      const { library, helperCalls, seen, left } = adding(access);
      await expect(library.allowAdding()).rejects.toThrow(PHOTOS_ACCESS_NEEDED);
      await expect(library.addLivePhoto("a.jpg", photo, movie)).rejects.toThrow(PHOTOS_ACCESS_NEEDED);
      expect(helperCalls.map(([cmd]) => cmd)).toEqual(["status", "status"]);
      expect(seen).toEqual([]);
      expect(left()).toEqual([]);
    }
  });

  it("reports what Photos refused and leaves no files behind", async () => {
    const refused = adding("authorized", new Error("The operation couldn’t be completed. (PHPhotosErrorDomain error 3302.)"));
    await expect(refused.library.addLivePhoto("a.jpg", photo, movie)).rejects.toThrow("3302");
    expect(refused.seen).toHaveLength(1);
    expect(refused.left()).toEqual([]);
    // An answer without the new item's identifier is not a save.
    const silent = adding("authorized", {});
    await expect(silent.library.addLivePhoto("a.jpg", photo, movie)).rejects.toThrow("could not be added to Photos");
    expect(silent.left()).toEqual([]);
  });

  it("takes only bytes, and a name that stays inside its own folder", async () => {
    const { library, seen, helperCalls } = adding("authorized");
    for (const [first, second] of [[photo, "movie"], [null, movie], [new Uint8Array(), movie], [photo, new Uint8Array()]]) {
      await expect(library.addLivePhoto("a.jpg", first, second)).rejects.toThrow("could not be added to Photos");
    }
    expect(helperCalls).toEqual([]);
    await library.addLivePhoto("../../outside/IMG 1.JPEG", photo, movie);
    await library.addLivePhoto("C:\\Users\\me\\..hidden.jpg", photo, movie);
    await library.addLivePhoto(".jpg", photo, movie);
    await library.addLivePhoto(undefined, photo, movie);
    expect(seen.map((pair) => pair.names)).toEqual([
      ["IMG 1.jpg", "IMG 1.mov"],
      ["hidden.jpg", "hidden.mov"],
      ["Live Photo.jpg", "Live Photo.mov"],
      ["Live Photo.jpg", "Live Photo.mov"],
    ]);
  });
});

/** A new run of the app on the same data folder. */
function setupAgain(previous: { root: string }, listed?: unknown[]) {
  const helperCalls: Calls = [];
  const helper = (async (cmd: string, args: Record<string, unknown> = {}) => {
    helperCalls.push([cmd, args]);
    if (cmd === "assets") return { assets: listed ?? [egret, heron, clip] };
    if (cmd === "export") {
      mkdirSync(dirname(String(args.destination)), { recursive: true });
      writeFileSync(String(args.destination), "original bytes");
    }
    return null;
  }) as unknown as PhotosHelper;
  const engine: EngineCall = async (command, args) =>
    command === "scan_listed"
      ? { photos: (args.photos as Array<{ relativePath: string }>).map((photo) => ({ path: join(String(args.root), photo.relativePath), mark: "none" })) }
      : null;
  return { library: new PhotosLibrary(previous.root, helper, 40), helper, engine, helperCalls };
}
