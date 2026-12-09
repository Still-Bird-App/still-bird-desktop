import { openImageExtensionStore } from "./imageExtensions";
import { autoUpdater } from "electron-updater";
import { installRegion } from "./regionPacks";
import { installModels, modelsStatus, removeOtherVersions } from "./birdModels";
import birdModels from "../shared/bird-models.json";
import { Updates } from "./updates";
import { MobileSharing } from "./mobileSharing";
import { PHONE_SHARING_AVAILABLE, type MobileStart } from "../shared/mobile";
import { release } from "node:os";
import { PhotosImporter } from "./photos";
import { PHOTOS_HELPER_TEXTS, PhotosLibrary } from "./photosLibrary";
import { PHOTOS_FOLDER } from "../shared/photosLibrary";
import { execFile, spawn } from "node:child_process";
import { existsSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import {
  app,
  BrowserWindow,
  clipboard,
  ClipboardItem,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  net,
  shell,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
} from "electron";
import {
  CHROME_ARGUMENT,
  Channel,
  isAppearance,
  isEngineCommand,
  type AppInfo,
  type Chrome,
  type EditAction,
  type Envelope,
  type ExternalEditor,
  type Language,
  type MenuCommand,
  type SaveDialogRequest,
  type WindowAction,
  type WindowState,
} from "../shared/ipc";
import { analyticsConfig, DEFAULT_NAMESPACE, UsageAnalytics } from "./analytics";
import { Engine, type EngineEventListener } from "./engine";
import { lookupAddress } from "./geocode";
import { helperDrawsMaps, helperMap, MapSnapshots, parseMapRequest } from "./mapSnapshot";
import { allowMediaRoot, handleMediaRequests, registerMediaScheme, servePicturesFrom } from "./media";
import { FieldGuideStore } from "./fieldGuide";
import type { FieldGuideRequest } from "../shared/fieldGuide";
import { revealFile } from "./reveal";
import { connectToShare, parseSmbAddress } from "./smb";
import { loadBounds, saveBounds } from "./windowBounds";
import { loadAppearance, saveAppearance } from "./appearance";
import { livePhotoPaths } from "../shared/livePhoto";

const isMac = process.platform === "darwin";
/**
 * Native traffic lights on macOS, drawn controls elsewhere. STILL_CHROME=windows
 * previews the Windows titlebar on a Mac (QA screenshots); it hides the traffic lights.
 */
const chrome: Chrome =
  process.env.STILL_CHROME === "windows" || process.env.STILL_CHROME === "mac"
    ? process.env.STILL_CHROME
    : isMac
      ? "mac"
      : "windows";
const nativeTrafficLights = isMac && chrome === "mac";
/** Height of the custom titlebar. The renderer uses the same value. */
const TITLEBAR_HEIGHT = 40;
const BACKGROUND = { light: "#f7f6f0", dark: "#141b17" } as const;

if (process.env.STILL_USER_DATA) app.setPath("userData", process.env.STILL_USER_DATA);

const photosImporter = new PhotosImporter();
app.on("before-quit", () => { photosImporter.stop(); photosProcess?.stop(); });
let mapSnapshots: MapSnapshots | null | undefined;

/** An executable in one of the Mac helper apps under the app's resources. */
function photosExecutable(bundle: string, name: string): string {
  const resources = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), "resources");
  return join(resources, "photos", bundle, "Contents", "MacOS", name);
}

/** The Mac helper that imports from Photos and draws Apple Maps. */
function photosHelper(): string {
  return photosExecutable("Still Bird Photos.app", "photos-picker");
}

/**
 * The Photos library helper, in its own bundle beside the picker's: macOS grants Photos access
 * to that bundle. A script path in STILL_PHOTOS_HELPER stands in for it in tests.
 */
let photosProcess: Engine | null = null;
function photosProcessCall<T>(cmd: string, args: Record<string, unknown> = {}, onEvent?: EngineEventListener): Promise<T> {
  if (!photosProcess) {
    const log = (line: string) => console.log(`[photos] ${line}`);
    const script = process.env.STILL_PHOTOS_HELPER;
    photosProcess = script
      ? new Engine(process.execPath, { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, log, [script], PHOTOS_HELPER_TEXTS)
      : new Engine(photosExecutable("Still Bird Photos Library.app", "photos-library"), process.env, log, [], PHOTOS_HELPER_TEXTS);
  }
  return photosProcess.call<T>(cmd, args, onEvent);
}
/** The Mac's Photos library, browsed in place. */
const photosLibrary = isMac ? new PhotosLibrary(join(app.getPath("userData"), PHOTOS_FOLDER), photosProcessCall) : null;

/** Apple Maps pictures, when this build's helper can draw them. */
function systemMaps(): MapSnapshots | null {
  if (mapSnapshots === undefined) {
    const binary = photosHelper();
    mapSnapshots = helperDrawsMaps(binary) ? new MapSnapshots(helperMap(binary)) : null;
  }
  return mapSnapshots;
}

let mainWindow: BrowserWindow | null = null;
let engine: Engine | null = null;
let language: Language = "en";
let analytics: UsageAnalytics | null = null;
// Serialize review commands across HTTP and desktop IPC so a delayed read or
// notification cannot replace a newer committed review in either UI.
let reviewQueue: Promise<unknown> = Promise.resolve();
async function callEngine<T = unknown>(command: string, args: Record<string, unknown>, onEvent?: EngineEventListener): Promise<T> {
  if (updates?.snapshot().status === "installing") throw new Error("Still Bird is restarting to install an update.");
  activeEngineCalls++;
  try { return await dispatchEngine<T>(command, args, onEvent); }
  finally { activeEngineCalls--; }
}
function dispatchEngine<T = unknown>(command: string, args: Record<string, unknown>, onEvent?: EngineEventListener): Promise<T> {
  if (!["save_review", "patch_mobile_review", "mobile_reviews"].includes(command)) return getEngine().call<T>(command, args, onEvent);
  const result = reviewQueue.then(() => getEngine().call<T>(command, args));
  reviewQueue = result.catch(() => {});
  return result;
}
const mobileSharing = PHONE_SHARING_AVAILABLE ? new MobileSharing(
  (command, args) => callEngine(command, args),
  Date.now,
  undefined,
  async (path) => {
    const reader = new Engine(engineBinary(), engineEnv());
    try {
      const result = await reader.call("scan_folder", { path });
      return { result, call: <T>(command: string, args: Record<string, unknown>) => reader.call<T>(command, args), close: () => reader.stop() };
    } catch (error) { reader.stop(); throw error; }
  },
  (review) => mainWindow?.webContents.send(Channel.reviewChanged, review),
  undefined,
  // A paired phone reads the field guide; only this window changes it.
  () => fieldGuideStore,
) : null;
let fieldGuideStore: FieldGuideStore | null = null;
let changingLibrary = 0;
let scanGeneration = 0;
let activeEngineCalls = 0;
let importingPhotos = 0;
let updates: Updates | null = null;

registerMediaScheme();

/** Videos can't be edited, and the engine refuses them; the external editor does too. */
const VIDEO_EXTENSIONS = new Set([".mov", ".mp4", ".m4v", ".avi", ".mpg", ".mpeg", ".3gp", ".3g2", ".mts", ".m2ts"]);

function createAnalytics(): UsageAnalytics {
  // A development run marks its events as test mode; the saved choice applies to all builds.
  const config = analyticsConfig(
    process.env.TELEMETRYDECK_APP_ID,
    process.env.TELEMETRYDECK_NAMESPACE ?? DEFAULT_NAMESPACE,
    !app.isPackaged,
  );
  // Automated tests queue events without sending them.
  const send = process.env.STILL_ANALYTICS_DRY_RUN === "1" ? null : (url: string, init: RequestInit) => net.fetch(url, init);
  const platform = process.platform === "darwin" ? "macOS" : process.platform === "win32" ? "Windows" : process.platform;
  return new UsageAnalytics(config, join(app.getPath("userData"), "analytics-installation-id"), app.getVersion(), platform, send);
}

function appearanceFile(): string {
  return join(app.getPath("userData"), "appearance.json");
}

function engineBinary(): string {
  if (process.env.STILL_ENGINE) return process.env.STILL_ENGINE;
  const name = process.platform === "win32" ? "still-engine.exe" : "still-engine";
  const root = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), "resources");
  return join(root, "engine", name);
}

/** Where the installed app keeps the bird models it downloads, one folder per model version. */
function downloadedBirdModels(): string {
  return join(app.getPath("userData"), "bird-models", birdModels.version);
}

/** The one folder the engine reads the bird models from. A development checkout uses its own copy. */
function birdModelsDirectory(): string {
  return process.env.STILL_BIRD_MODELS
    ?? (app.isPackaged ? downloadedBirdModels() : join(app.getAppPath(), "../../Resources/BirdID"));
}

function engineEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  env.STILL_BIRD_MODELS = birdModelsDirectory();
  env.STILL_REGION_CACHE = join(app.getPath("userData"), "bird-regions");
  return env;
}

function getEngine(): Engine {
  engine ??= new Engine(engineBinary(), engineEnv(), (line) => console.log(`[engine] ${line}`));
  return engine;
}

function windowState(window: BrowserWindow): WindowState {
  return {
    maximized: window.isMaximized(),
    fullscreen: window.isFullScreen(),
    focused: window.isFocused(),
  };
}

function senderWindow(event: IpcMainInvokeEvent | Electron.IpcMainEvent): BrowserWindow | null {
  return BrowserWindow.fromWebContents(event.sender);
}

async function envelope<T>(work: () => Promise<T>): Promise<Envelope<T>> {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: message };
  }
}

/** App icon for unpackaged runs. Packaged apps use resources/icon/icon.icns and icon.ico. */
function appIconImage() {
  if (app.isPackaged) return undefined;
  const image = nativeImage.createFromPath(join(app.getAppPath(), "resources", "icon", "icon.png"));
  return image.isEmpty() ? undefined : image;
}

function createWindow(): BrowserWindow {
  const backgroundColor = () => nativeTheme.shouldUseDarkColors ? BACKGROUND.dark : BACKGROUND.light;
  const bounds = loadBounds();
  const window = new BrowserWindow({
    width: bounds?.width ?? 1280,
    height: bounds?.height ?? 840,
    x: bounds?.x,
    y: bounds?.y,
    minWidth: 960,
    minHeight: 620,
    show: false,
    title: "Still Bird",
    icon: appIconImage(),
    // Frameless on every platform. macOS keeps its native traffic lights inside
    // the custom titlebar; Windows and Linux draw their controls in the window.
    frame: nativeTrafficLights,
    titleBarStyle: nativeTrafficLights ? "hidden" : undefined,
    trafficLightPosition: nativeTrafficLights ? { x: 16, y: Math.round((TITLEBAR_HEIGHT - 14) / 2) } : undefined,
    backgroundColor: backgroundColor(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
      additionalArguments: [`${CHROME_ARGUMENT}${chrome}`],
    },
  });
  const updateBackground = () => window.setBackgroundColor(backgroundColor());
  nativeTheme.on("updated", updateBackground);
  window.once("closed", () => nativeTheme.off("updated", updateBackground));
  if (bounds?.maximized) window.maximize();

  window.once("ready-to-show", () => window.show());

  const sendState = () => {
    if (!window.isDestroyed()) window.webContents.send(Channel.windowStateChanged, windowState(window));
  };
  for (const name of ["maximize", "unmaximize", "enter-full-screen", "leave-full-screen", "focus", "blur"] as const) {
    window.on(name as "maximize", sendState);
  }
  window.on("close", () => saveBounds(window));

  // Identical rendering on every platform: no pinch zoom. Neither menu has zoom items.
  window.webContents.setVisualZoomLevelLimits(1, 1).catch(() => {});

  // The window never navigates away from the app. Links open in the browser.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    if (url !== window.webContents.getURL()) event.preventDefault();
  });

  if (!app.isPackaged) {
    // Surface renderer warnings in the terminal during development.
    window.webContents.on("console-message", (details) => {
      if (details.level === "warning" || details.level === "error") console.log(`[renderer:${details.level}] ${details.message}`);
    });
  }

  if (process.env.ELECTRON_RENDERER_URL) void window.loadURL(process.env.ELECTRON_RENDERER_URL);
  else void window.loadFile(join(__dirname, "../renderer/index.html"));
  return window;
}

/** Secure web links, and on a Mac, maps: links that open the Maps app. */
function isSafeExternalUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === "https:" || (isMac && protocol === "maps:");
  } catch {
    return false;
  }
}

function sendMenuCommand(command: MenuCommand) {
  const window = BrowserWindow.getFocusedWindow() ?? mainWindow;
  window?.webContents.send(Channel.menuCommand, command);
}

/**
 * macOS needs a menu bar for Quit, Hide, and text editing keys. Undo goes to
 * the window, which undoes a text edit or the last review change. Windows and
 * Linux have no menu bar; the titlebar is the only chrome.
 */
const MENU_TEXT: Record<Language, Record<string, string>> = {
  en: {
    mobile: "Connect Phone…",
    mobileComingSoon: "Connect Phone (Coming soon)",
    file: "File", open: "Open Folder…", photos: "Open Photos Library…", reload: "Reload Folder", scanByTime: "Scan by Time…", connect: "Connect to Server…",
    edit: "Edit", undo: "Undo", redo: "Redo", photo: "Photo", identify: "Identify Birds", editPhoto: "Edit Photo…",
    external: "Open in External Editor", compare: "Compare Selected", share: "Share…", reveal: "Show in Finder",
    trash: "Move Marked to Trash",
    settings: "Settings…", help: "Help", guide: "Getting Started",
  },
  "zh-Hans": {
    mobile: "连接手机…",
    mobileComingSoon: "连接手机（尽请期待）",
    file: "文件", open: "打开文件夹…", photos: "打开系统相册…", reload: "重新扫描文件夹", scanByTime: "按时间过滤扫描…", connect: "连接服务器…",
    edit: "编辑", undo: "撤销", redo: "重做", photo: "照片", identify: "识别鸟类", editPhoto: "编辑照片…",
    external: "在外部编辑器中打开", compare: "比较所选照片", share: "分享…", reveal: "在访达中显示",
    trash: "将标记的照片移到废纸篓",
    settings: "设置…", help: "帮助", guide: "快速入门",
  },
};

function installMenu() {
  if (!isMac) {
    Menu.setApplicationMenu(null);
    return;
  }
  const text = MENU_TEXT[language];
  const item = (label: string, command: MenuCommand, accelerator?: string): MenuItemConstructorOptions => ({
    label,
    accelerator,
    click: () => sendMenuCommand(command),
  });
  const template: MenuItemConstructorOptions[] = [
    {
      role: "appMenu",
      submenu: [
        { role: "about" },
        { type: "separator" },
        item(text.settings, "settings", "CmdOrCtrl+,"),
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: text.file,
      submenu: [
        item(text.open, "open-folder", "CmdOrCtrl+O"),
        item(text.photos, "open-photos", "Shift+CmdOrCtrl+O"),
        item(text.connect, "connect-server", "CmdOrCtrl+K"),
        PHONE_SHARING_AVAILABLE
          ? item(text.mobile, "connect-mobile")
          : { label: text.mobileComingSoon, enabled: false },
        item(text.reload, "reload-folder", "CmdOrCtrl+R"),
        item(text.scanByTime, "scan-by-time"),
        { type: "separator" },
        { role: "close" },
      ],
    },
    {
      label: text.edit,
      submenu: [
        item(text.undo, "undo", "CmdOrCtrl+Z"),
        item(text.redo, "redo", "Shift+CmdOrCtrl+Z"),
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: text.photo,
      submenu: [
        item(text.identify, "identify-birds", "Shift+CmdOrCtrl+I"),
        { type: "separator" },
        item(text.editPhoto, "edit-photo", "CmdOrCtrl+E"),
        item(text.external, "external-editor", "Alt+CmdOrCtrl+E"),
        item(text.compare, "compare"),
        item(text.share, "share"),
        item(text.reveal, "reveal", "Alt+CmdOrCtrl+R"),
        { type: "separator" },
        item(text.trash, "move-to-trash", "CmdOrCtrl+Backspace"),
      ],
    },
    { role: "windowMenu" },
    { role: "help", label: text.help, submenu: [item(text.guide, "getting-started")] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function isVideo(path: string): boolean {
  return VIDEO_EXTENSIONS.has(extname(path).toLowerCase());
}

function existingFile(path: unknown): string {
  if (typeof path !== "string" || !existsSync(path) || !statSync(path).isFile()) {
    throw new Error("The original photo is unavailable. Reconnect its drive or scan the folder again.");
  }
  return path;
}

function launch(file: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    if (process.platform === "darwin") {
      execFile(file, args, (error) => (error ? reject(error) : resolve()));
      return;
    }
    const child = spawn(file, args, { detached: true, stdio: "ignore" });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

function registerIpc() {
  ipcMain.handle(Channel.installRegion, (_event, region: unknown) => envelope(async () => {
    const base = process.env.STILL_REGION_PACK_URL ?? "https://stillbird.app/bird-regions/";
    await installRegion(join(app.getPath("userData"), "bird-regions"), base, region);
  }));
  let modelDownload: AbortController | null = null;
  ipcMain.handle(Channel.birdModels, (event, action: unknown) => envelope(async () => {
    const directory = birdModelsDirectory();
    if (action === "cancel") modelDownload?.abort();
    if (action === "download") {
      modelDownload ??= new AbortController();
      const { signal } = modelDownload;
      try {
        await installModels({
          directory, signal,
          baseURL: process.env.STILL_BIRD_MODEL_URL ?? "https://stillbird.app/bird-models/",
          onProgress: (progress) => { if (!event.sender.isDestroyed()) event.sender.send(Channel.birdModelsProgress, progress); },
        });
        if (directory === downloadedBirdModels()) await removeOtherVersions(directory);
      } finally {
        if (modelDownload?.signal === signal) modelDownload = null;
      }
    }
    return modelsStatus(directory);
  }));
  ipcMain.handle(Channel.update, (event, action: unknown) => envelope(async () => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame || !updates) {
      throw new Error("This action is not available.");
    }
    if (action === "status") return updates.snapshot();
    if (action === "check") return updates.check();
    if (action === "enableAutomatic" || action === "disableAutomatic") return updates.setAutomatic(action === "enableAutomatic");
    if (action === "install") return updates.install();
    throw new Error("This action is not available.");
  }));
  ipcMain.handle(Channel.mobile, (_event, action: unknown, options: MobileStart) => envelope(async () => {
    if (!mobileSharing) throw new Error("Phone connection is coming soon.");
    if (action === "stop") return mobileSharing.stop();
    if (action === "status") return mobileSharing.snapshot();
    if (action === "duration") return mobileSharing.setSessionLength(options?.sessionMs);
    if (changingLibrary && !(changingLibrary === 1 && mobileSharing.snapshot().scanning)) throw new Error("Wait for the photo library to finish updating.");
    if (action === "renew") return mobileSharing.renew();
    if (action === "disconnect") return mobileSharing.disconnect();
    if (action === "start") return mobileSharing.start(options);
    throw new Error("This action is not available.");
  }));
  ipcMain.handle(Channel.importPhotos, (event) => envelope(async () => {
    senderWindow(event);
    if (!isMac || Number(release().split(".")[0]) < 22) throw new Error("Import from Photos requires macOS 13 or later.");
    if (updates?.snapshot().status === "installing") throw new Error("Still Bird is restarting to install an update.");
    importingPhotos++;
    try {
      const result = await photosImporter.open(photosHelper(), join(app.getPath("userData"), "Photos Imports"), language);
      mainWindow?.focus();
      return result;
    } finally { importingPhotos--; }
  }));
  ipcMain.handle(Channel.photosLibrary, (_event, action: unknown, album: unknown) => envelope(async () => {
    if (!photosLibrary || Number(release().split(".")[0]) < 22) throw new Error("The Photos library requires macOS 13 or later.");
    if (action === "access") return photosLibrary.access();
    if (action === "albums") {
      // macOS may have shown its permission prompt over the window.
      try { return await photosLibrary.albums(); } finally { mainWindow?.focus(); }
    }
    if (action === "open") return photosLibrary.folderFor(album as { id: string; title: string });
    throw new Error("This action is not available.");
  }));
  ipcMain.handle(Channel.invoke, (event, command: unknown, args: unknown) =>
    envelope(async () => {
      if (!isEngineCommand(command)) throw new Error("This action is not available.");
      const payload = args && typeof args === "object" ? (args as Record<string, unknown>) : {};
      // A phone grant never follows the user into a different or changing library.
      const changesFiles = ["scan_folder", "commit_trash", "restore_trash", "organize_by_date", "organize_into_folders", "restore_organize", "export_edit"].includes(command);
      if (command === "scan_folder" || command === "cancel_scan") scanGeneration++;
      const generation = scanGeneration;
      // An album of the Photos library has no files for a phone to fetch.
      const album = photosLibrary?.isAlbumFolder(payload.path) ?? false;
      const scan = command === "scan_folder" && typeof payload.path === "string" && !album ? mobileSharing?.beginScan(payload.path) : undefined;
      if (changesFiles) { changingLibrary++; if (!scan) mobileSharing?.setLibrary(null); }
      try {
        // A slow or network folder reports how far the scan is while the window waits.
        const progress = (data: unknown) => { if (generation === scanGeneration && !event.sender.isDestroyed()) event.sender.send(Channel.scanProgress, data); };
        // The photos it has finished with are shown while it reads the rest, videos included.
        const photos = (data: unknown) => {
          if (generation !== scanGeneration || event.sender.isDestroyed()) return;
          if (typeof payload.path === "string") allowMediaRoot(payload.path);
          event.sender.send(Channel.scanPhotos, data);
        };
        const onEvent: EngineEventListener | undefined = command === "scan_folder"
          ? (name, data) => { if (name === "scan_progress") progress(data); else if (name === "scan_photos") photos(data); }
          : undefined;
        // The Photos library answers for its own albums and items; everything else is the engine's.
        const routed = photosLibrary?.handle(command, payload, (name, input) => callEngine(name, input), progress);
        const value = routed === undefined ? await callEngine(command, payload, onEvent) : await routed;
        if (command === "save_review") {
          // Photos may keep a favorite that the window asked to clear along with a Trash mark.
          const saved = routed !== undefined && value && typeof value === "object" ? value : {};
          mainWindow?.webContents.send(Channel.reviewChanged, { ...payload, ...saved, source: "desktop" });
        }
        if (command === "scan_folder" && typeof payload.path === "string") {
          allowMediaRoot(album ? photosLibrary?.originals ?? payload.path : payload.path);
          if (scan) mobileSharing?.finishScan(scan, value);
        }
        return value;
      } catch (error) {
        if (scan) mobileSharing?.finishScan(scan, null);
        throw error;
      } finally { if (changesFiles) changingLibrary--; }
    }),
  );

  /** Show the save panel. Null when cancelled. */
  async function chooseSavePath(window: BrowserWindow | null, request: SaveDialogRequest, startAt?: string): Promise<string | null> {
    const name = basename(String(request?.defaultName ?? "Photo"));
    const extensions = Array.isArray(request?.extensions) ? request.extensions.filter((ext) => /^[a-z0-9]{1,5}$/i.test(ext)) : [];
    const folder = typeof request?.folder === "string" && existsSync(request.folder) ? request.folder : app.getPath("pictures");
    const options: Electron.SaveDialogOptions = {
      title: String(request?.title ?? ""),
      defaultPath: startAt ?? join(folder, name),
      filters: extensions.length > 0 ? [{ name: extensions.join(", ").toUpperCase(), extensions }] : undefined,
      properties: ["createDirectory", "showOverwriteConfirmation"],
    };
    const result = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
    return result.canceled || !result.filePath ? null : result.filePath;
  }

  ipcMain.handle(Channel.saveDialog, (event, request: SaveDialogRequest) =>
    envelope(() => chooseSavePath(senderWindow(event), request)),
  );

  ipcMain.handle(Channel.livePhotoDialog, (event, request: SaveDialogRequest) =>
    envelope(async () => {
      const window = senderWindow(event);
      let startAt: string | undefined;
      for (;;) {
        const chosen = await chooseSavePath(window, { ...request, extensions: ["jpg"] }, startAt);
        if (!chosen) return null;
        const paths = livePhotoPaths(chosen);
        // The save panel asked about the chosen file only. The movie beside it, or a photo
        // whose name gained ".jpg", may be someone's own file.
        const unasked = [paths.photo, paths.movie].filter((path) => path !== chosen && existsSync(path)).map((path) => basename(path));
        if (unasked.length === 0) return paths;
        const chinese = language === "zh-Hans";
        const names = unasked.map((name) => `“${name}”`).join(chinese ? "和" : " and ");
        const options: Electron.MessageBoxOptions = {
          type: "warning",
          message: chinese ? `${names}已存在。要替换吗？` : `${names} already ${unasked.length > 1 ? "exist" : "exists"}. Replace ${unasked.length > 1 ? "them" : "it"}?`,
          detail: chinese
            ? "实况照片会把照片和视频以相同的名称存放在一起。替换后无法恢复原来的文件。"
            : "A Live Photo keeps its photo and video side by side under one name. Replacing can't be undone.",
          buttons: chinese ? ["取消", "替换"] : ["Cancel", "Replace"],
          defaultId: 0,
          cancelId: 0,
        };
        const answer = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
        if (answer.response === 1) return paths;
        // Back to the save panel, at the same name, to choose another.
        startAt = chosen;
      }
    }),
  );

  ipcMain.handle(Channel.livePhotoToPhotos, (_event, action: unknown, name: unknown, photo: unknown, movie: unknown) =>
    envelope(async () => {
      if (!photosLibrary || Number(release().split(".")[0]) < 22) throw new Error("Saving to Photos requires macOS 13 or later.");
      if (action === "allow") {
        // macOS may have shown its permission prompt over the window.
        try { return await photosLibrary.allowAdding(); } finally { mainWindow?.focus(); }
      }
      if (action === "add") return photosLibrary.addLivePhoto(name, photo, movie);
      throw new Error("This action is not available.");
    }),
  );

  ipcMain.handle(Channel.saveFile, (_event, path: unknown, bytes: unknown) =>
    envelope(async () => {
      if (typeof path !== "string" || !(bytes instanceof Uint8Array) || !existsSync(dirname(path))) {
        throw new Error("The file could not be saved.");
      }
      writeFileSync(path, bytes);
    }),
  );

  ipcMain.handle(Channel.copyImage, (_event, bytes: unknown) =>
    envelope(async () => {
      if (!(bytes instanceof Uint8Array)) throw new Error("The image could not be copied.");
      // The window sends a PNG; anything that doesn't decode is refused.
      if (nativeImage.createFromBuffer(Buffer.from(bytes)).isEmpty()) throw new Error("The image could not be copied.");
      await clipboard.write([new ClipboardItem({ "image/png": new Blob([Buffer.from(bytes)], { type: "image/png" }) })]);
    }),
  );

  ipcMain.handle(Channel.openWith, (_event, path: unknown, editor: unknown) =>
    envelope(async () => {
      photosLibrary?.refuse(path);
      const file = existingFile(path);
      if (isVideo(file)) throw new Error("Videos open in the preview, not a photo editor.");
      if (typeof editor === "string" && editor) {
        if (!existsSync(editor)) throw new Error("Choose an installed photo editor in Settings, then try again.");
        if (process.platform === "darwin") await launch("open", ["-a", editor, file]);
        else await launch(editor, [file]);
        return;
      }
      const failure = await shell.openPath(file);
      if (failure) throw new Error(failure);
    }),
  );

  ipcMain.handle(Channel.chooseEditor, (event) =>
    envelope(async (): Promise<ExternalEditor> => {
      const window = senderWindow(event);
      const mac = process.platform === "darwin";
      const options: Electron.OpenDialogOptions = {
        title: language === "zh-Hans" ? "选择照片编辑器" : "Choose photo editor",
        defaultPath: mac ? "/Applications" : process.env.ProgramFiles,
        properties: ["openFile"],
        filters: [{ name: mac ? "Applications" : "Programs", extensions: [mac ? "app" : "exe"] }],
      };
      const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
      const chosen = result.canceled ? undefined : result.filePaths[0];
      if (!chosen) return null;
      return { path: chosen, name: basename(chosen).replace(/\.(app|exe)$/i, "") };
    }),
  );

  ipcMain.handle(Channel.connectServer, (event, address: unknown) =>
    envelope(async () => {
      const parsed = typeof address === "string" ? parseSmbAddress(address) : null;
      if (!parsed) throw new Error("Enter an SMB server and shared folder, such as smb://nas.local/photos.");
      const start = await connectToShare(parsed, process.platform);
      const window = senderWindow(event);
      const options: Electron.OpenDialogOptions = {
        title: language === "zh-Hans" ? "选择照片文件夹" : "Choose the photo folder",
        defaultPath: start,
        buttonLabel: language === "zh-Hans" ? "打开" : "Open",
        properties: ["openDirectory"],
      };
      const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
      return result.canceled ? null : (result.filePaths[0] ?? null);
    }),
  );

  ipcMain.handle(Channel.lookupAddress, (_event, latitude: unknown, longitude: unknown, lang: unknown) =>
    envelope(async () => {
      if (typeof latitude !== "number" || typeof longitude !== "number") return null;
      if (process.env.STILL_OFFLINE === "1") return null;
      const userAgent = `StillBird/${app.getVersion()} (+https://stillbird.app/)`;
      return lookupAddress(latitude, longitude, lang === "zh-Hans" ? "zh-Hans" : "en", (url, init) => net.fetch(url, init), userAgent);
    }),
  );

  // macOS draws its own map with MapKit. Without it (Windows, offline tests, a
  // build without the helper) the window shows OpenStreetMap.
  ipcMain.handle(Channel.mapSnapshot, (_event, request: unknown) =>
    envelope(async () => {
      const parsed = parseMapRequest(request);
      if (!parsed || !isMac || process.env.STILL_OFFLINE === "1") return null;
      return systemMaps()?.get(parsed) ?? null;
    }),
  );

  ipcMain.on(Channel.track, (_event, usage: unknown) => {
    analytics?.track(usage);
  });

  ipcMain.handle(Channel.analyticsPreference, (_event, enabled: unknown) => envelope(async () => {
    if (!analytics) throw new Error("Usage statistics are unavailable");
    if (enabled !== undefined) {
      if (typeof enabled !== "boolean") throw new Error("Invalid usage statistics preference");
      analytics.setEnabled(enabled);
    }
    return analytics.enabled;
  }));

  ipcMain.handle(Channel.appInfo, (): AppInfo => ({
    version: app.getVersion(),
    analyticsConfigured: analytics?.configured ?? false,
  }));

  ipcMain.on(Channel.setLanguage, (_event, next: unknown) => {
    const chosen: Language = next === "zh-Hans" ? "zh-Hans" : "en";
    if (chosen === language) return;
    language = chosen;
    installMenu();
  });

  // The window, its background, the traffic lights, and system dialogs all follow nativeTheme.
  ipcMain.handle(Channel.appearance, (_event, next: unknown) => envelope(async () => {
    if (next !== undefined) {
      if (!isAppearance(next)) throw new Error("This action is not available.");
      nativeTheme.themeSource = next;
      saveAppearance(appearanceFile(), next);
    }
    return nativeTheme.themeSource;
  }));

  ipcMain.handle(Channel.pickFolder, (event) =>
    envelope(async () => {
      const window = senderWindow(event);
      const options: Electron.OpenDialogOptions = {
        title: "Open photo folder",
        buttonLabel: "Open",
        properties: ["openDirectory"],
      };
      const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
      return result.canceled ? null : (result.filePaths[0] ?? null);
    }),
  );

  ipcMain.on(Channel.windowAction, (event, action: WindowAction) => {
    const window = senderWindow(event);
    if (!window) return;
    if (action === "minimize") window.minimize();
    else if (action === "close") window.close();
    else if (action === "toggle-maximize") {
      if (window.isFullScreen()) window.setFullScreen(false);
      else if (window.isMaximized()) window.unmaximize();
      else window.maximize();
    }
  });

  ipcMain.handle(Channel.windowState, (event) => {
    const window = senderWindow(event);
    return window ? windowState(window) : { maximized: false, fullscreen: false, focused: true };
  });

  ipcMain.on(Channel.editAction, (event, action: EditAction) => {
    const contents = event.sender;
    if (action === "undo") contents.undo();
    else if (action === "redo") contents.redo();
    else if (action === "cut") contents.cut();
    else if (action === "copy") contents.copy();
    else if (action === "paste") contents.paste();
    else if (action === "selectAll") contents.selectAll();
  });

  ipcMain.handle(Channel.reveal, (_event, path: unknown) =>
    envelope(async () => {
      photosLibrary?.refuse(path);
      await revealFile(path, { show: (file) => shell.showItemInFolder(file) });
    }),
  );

  ipcMain.handle(Channel.openImageExtensionStore, (_event, extension: unknown) =>
    envelope(() => openImageExtensionStore(process.platform, extension, (url) => shell.openExternal(url))),
  );

  ipcMain.handle(Channel.openExternal, (_event, url: unknown) =>
    envelope(async () => {
      if (typeof url !== "string" || !isSafeExternalUrl(url)) throw new Error("Only secure web links can be opened.");
      await shell.openExternal(url);
    }),
  );

  // The field guide keeps its copies in the Pictures folder until another folder is chosen.
  const fieldGuide = new FieldGuideStore({
    settingsFile: join(app.getPath("userData"), "field-guide.json"),
    defaultFolder: process.env.STILL_FIELD_GUIDE ?? join(app.getPath("pictures"), "Still Bird Field Guide"),
    trash: (path) => shell.trashItem(path),
  });
  fieldGuideStore = fieldGuide;
  servePicturesFrom(() => fieldGuide.previewFolder());
  ipcMain.handle(Channel.fieldGuide, (event, request: FieldGuideRequest) =>
    envelope(async () => {
      switch (request?.action) {
        case "load":
          return fieldGuide.load();
        case "add":
          if (!Array.isArray(request.photos)) throw new Error("This photo could not be added to the field guide.");
          return fieldGuide.add(request.photos);
        case "remove":
          return fieldGuide.remove(String(request.key), String(request.photo));
        case "cover":
          return fieldGuide.cover(String(request.key), String(request.photo));
        case "reveal": {
          const path = fieldGuide.revealPath(request.key, request.photo);
          if (existsSync(path) && statSync(path).isDirectory()) await shell.openPath(path);
          else await revealFile(path, { show: (file) => shell.showItemInFolder(file) });
          return fieldGuide.load();
        }
        case "chooseFolder": {
          const window = senderWindow(event);
          const chinese = language === "zh-Hans";
          const options: Electron.OpenDialogOptions = {
            title: chinese ? "选择观鸟图鉴文件夹" : "Choose the field guide folder",
            defaultPath: fieldGuide.folder(),
            properties: ["openDirectory", "createDirectory"],
          };
          const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
          if (result.canceled || !result.filePaths[0]) return null;
          return fieldGuide.moveTo(result.filePaths[0]);
        }
        default:
          throw new Error("This action is not available.");
      }
    }),
  );

  ipcMain.handle(Channel.copyText, (_event, text: unknown) =>
    envelope(async () => {
      if (typeof text === "string") await clipboard.writeText(text);
    }),
  );
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    handleMediaRequests(photosLibrary ? (path) => photosLibrary.prepare(path) : undefined);
    analytics = createAnalytics();
    analytics.start();
    // One range per request: static hosts and CDNs often refuse multipart ranges, which would turn every update into a full download.
    if (process.env.STILL_UPDATE_FEED) autoUpdater.setFeedURL({ provider: "generic", url: process.env.STILL_UPDATE_FEED, useMultipleRangeRequest: false });
    updates = new Updates(autoUpdater, app.getVersion(), app.isPackaged && Boolean(process.env.STILL_UPDATE_FEED) && ["darwin", "win32"].includes(process.platform),
      join(app.getPath("userData"), "automatic-updates-disabled"),
      (state) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(Channel.updateChanged, state); },
      async () => {
        const options: Electron.MessageBoxOptions = {
          type: "question",
          message: language === "zh-Hans" ? "重启并安装更新？" : "Restart and install the update?",
          detail: language === "zh-Hans" ? "请先保存未完成的照片编辑。Still Bird 将关闭并重新打开。" : "Save any unfinished photo edits first. Still Bird will close and reopen.",
          buttons: language === "zh-Hans" ? ["稍后", "重启并安装"] : ["Later", "Restart and install"],
          defaultId: 0, cancelId: 0,
        };
        const result = mainWindow ? await dialog.showMessageBox(mainWindow, options) : await dialog.showMessageBox(options);
        return result.response === 1;
      },
      () => activeEngineCalls > 0 || importingPhotos > 0 || changingLibrary > 0,
    );
    installMenu();
    registerIpc();
    // Before the window exists, so it opens in the chosen colors.
    nativeTheme.themeSource = loadAppearance(appearanceFile());
    if (isMac) {
      const icon = appIconImage();
      if (icon) app.dock?.setIcon(icon);
    }
    mainWindow = createWindow();
    updates.start();
    mainWindow.on("closed", () => {
      mainWindow = null;
    });
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        mainWindow = createWindow();
        mainWindow.on("closed", () => {
          mainWindow = null;
        });
      }
    });
  });

  app.on("window-all-closed", () => {
    mobileSharing?.setLibrary(null);
    engine?.stop();
    engine = null;
    if (!isMac) app.quit();
  });

  app.on("before-quit", () => {
    updates?.stop();
    mobileSharing?.stop();
    // One last best-effort send, without holding up quitting.
    void analytics?.flush();
    engine?.stop();
  });
}
