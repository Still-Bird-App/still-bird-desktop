import { contextBridge, ipcRenderer, webUtils } from "electron";
import {
  CHROME_ARGUMENT,
  Channel,
  type Chrome,
  type PhotosImport,
  type EditAction,
  type AppInfo,
  type Appearance,
  type EngineCommand,
  type Envelope,
  type ExternalEditor,
  type Language,
  type MapSnapshotRequest,
  type SaveDialogRequest,
  type ScanPhotos,
  type ScanProgress,
  type UsageEvent,
  type MenuCommand,
  type Platform,
  type StillBridge,
  type WindowAction,
  type WindowState,
} from "../shared/ipc";
import type { LivePhotoPaths } from "../shared/livePhoto";
import type { PhotosAccess, PhotosAlbum } from "../shared/photosLibrary";

async function unwrap<T>(pending: Promise<Envelope<T>>): Promise<T> {
  const reply = await pending;
  if (reply.ok) return reply.value;
  throw new Error(reply.error);
}

const chromeArgument = process.argv.find((value) => value.startsWith(CHROME_ARGUMENT));
const chrome: Chrome = chromeArgument?.slice(CHROME_ARGUMENT.length) === "mac" ? "mac" : "windows";

const bridge: StillBridge = {
  installRegion(region) { return unwrap<void>(ipcRenderer.invoke(Channel.installRegion, region)); },
  birdModels(action) { return unwrap(ipcRenderer.invoke(Channel.birdModels, action)); },
  onBirdModelsProgress(listener) {
    const handler = (_event: Electron.IpcRendererEvent, progress: Parameters<typeof listener>[0]) => listener(progress);
    ipcRenderer.on(Channel.birdModelsProgress, handler);
    return () => ipcRenderer.removeListener(Channel.birdModelsProgress, handler);
  },
  update(action) { return unwrap(ipcRenderer.invoke(Channel.update, action)); },
  onUpdate(listener) {
    const handler = (_event: Electron.IpcRendererEvent, state: Parameters<typeof listener>[0]) => listener(state);
    ipcRenderer.on(Channel.updateChanged, handler);
    return () => ipcRenderer.removeListener(Channel.updateChanged, handler);
  },
  onReviewChanged(listener) {
    const handler = (_event: Electron.IpcRendererEvent, review: Parameters<typeof listener>[0]) => listener(review);
    ipcRenderer.on(Channel.reviewChanged, handler);
    return () => ipcRenderer.removeListener(Channel.reviewChanged, handler);
  },
  onScanProgress(listener) {
    const handler = (_event: Electron.IpcRendererEvent, progress: ScanProgress) => listener(progress);
    ipcRenderer.on(Channel.scanProgress, handler);
    return () => ipcRenderer.removeListener(Channel.scanProgress, handler);
  },
  onScanPhotos(listener) {
    const handler = (_event: Electron.IpcRendererEvent, ready: ScanPhotos) => listener(ready);
    ipcRenderer.on(Channel.scanPhotos, handler);
    return () => ipcRenderer.removeListener(Channel.scanPhotos, handler);
  },
  mobile(action, options) {
    return unwrap(ipcRenderer.invoke(Channel.mobile, action, options));
  },
  platform: process.platform as Platform,
  chrome,
  invoke<T>(command: EngineCommand, args: Record<string, unknown> = {}) {
    return unwrap<T>(ipcRenderer.invoke(Channel.invoke, command, args));
  },
  pickFolder() {
    return unwrap<string | null>(ipcRenderer.invoke(Channel.pickFolder));
  },
  importPhotos() {
    return unwrap<PhotosImport | null>(ipcRenderer.invoke(Channel.importPhotos));
  },
  // Only a Mac has a Photos library.
  ...(process.platform === "darwin"
    ? {
        photosLibrary: {
          access: () => unwrap<PhotosAccess>(ipcRenderer.invoke(Channel.photosLibrary, "access")),
          albums: () => unwrap<PhotosAlbum[]>(ipcRenderer.invoke(Channel.photosLibrary, "albums")),
          open: (album: { id: string; title: string }) => unwrap<string>(ipcRenderer.invoke(Channel.photosLibrary, "open", album)),
        },
      }
    : {}),
  pathForFile(file: File) {
    return webUtils.getPathForFile(file);
  },
  windowAction(action: WindowAction) {
    ipcRenderer.send(Channel.windowAction, action);
  },
  windowState() {
    return ipcRenderer.invoke(Channel.windowState) as Promise<WindowState>;
  },
  onWindowState(listener) {
    const handler = (_event: Electron.IpcRendererEvent, state: WindowState) => listener(state);
    ipcRenderer.on(Channel.windowStateChanged, handler);
    return () => ipcRenderer.removeListener(Channel.windowStateChanged, handler);
  },
  onMenuCommand(listener) {
    const handler = (_event: Electron.IpcRendererEvent, command: MenuCommand) => listener(command);
    ipcRenderer.on(Channel.menuCommand, handler);
    return () => ipcRenderer.removeListener(Channel.menuCommand, handler);
  },
  edit(action: EditAction) {
    ipcRenderer.send(Channel.editAction, action);
  },
  reveal(path: string) {
    return unwrap<void>(ipcRenderer.invoke(Channel.reveal, path));
  },
  openImageExtensionStore(extension) {
    return unwrap<void>(ipcRenderer.invoke(Channel.openImageExtensionStore, extension));
  },
  openExternal(url: string) {
    return unwrap<void>(ipcRenderer.invoke(Channel.openExternal, url));
  },
  copyText(text: string) {
    return unwrap<void>(ipcRenderer.invoke(Channel.copyText, text));
  },
  saveDialog(request: SaveDialogRequest) {
    return unwrap<string | null>(ipcRenderer.invoke(Channel.saveDialog, request));
  },
  saveFile(path: string, bytes: Uint8Array) {
    return unwrap<void>(ipcRenderer.invoke(Channel.saveFile, path, bytes));
  },
  livePhotoDialog(request: SaveDialogRequest) {
    return unwrap<LivePhotoPaths | null>(ipcRenderer.invoke(Channel.livePhotoDialog, request));
  },
  // Only a Mac has a Photos library to save into.
  ...(process.platform === "darwin"
    ? {
        livePhotoToPhotos: {
          allow: () => unwrap<void>(ipcRenderer.invoke(Channel.livePhotoToPhotos, "allow")),
          add: (name: string, files: { photo: Uint8Array; movie: Uint8Array }) =>
            unwrap<void>(ipcRenderer.invoke(Channel.livePhotoToPhotos, "add", name, files.photo, files.movie)),
        },
      }
    : {}),
  copyImage(bytes: Uint8Array) {
    return unwrap<void>(ipcRenderer.invoke(Channel.copyImage, bytes));
  },
  openWith(path: string, editor: string | null) {
    return unwrap<void>(ipcRenderer.invoke(Channel.openWith, path, editor));
  },
  chooseEditor() {
    return unwrap<ExternalEditor>(ipcRenderer.invoke(Channel.chooseEditor));
  },
  connectServer(address: string) {
    return unwrap<string | null>(ipcRenderer.invoke(Channel.connectServer, address));
  },
  lookupAddress(latitude: number, longitude: number, language: Language) {
    return unwrap<string | null>(ipcRenderer.invoke(Channel.lookupAddress, latitude, longitude, language));
  },
  mapSnapshot(request: MapSnapshotRequest) {
    return unwrap<string | null>(ipcRenderer.invoke(Channel.mapSnapshot, request));
  },
  fieldGuide(request) {
    return unwrap(ipcRenderer.invoke(Channel.fieldGuide, request));
  },
  track(event: UsageEvent) {
    ipcRenderer.send(Channel.track, event);
  },
  analyticsPreference(enabled) {
    return unwrap<boolean>(ipcRenderer.invoke(Channel.analyticsPreference, enabled));
  },
  appInfo() {
    return ipcRenderer.invoke(Channel.appInfo) as Promise<AppInfo>;
  },
  setLanguage(language: Language) {
    ipcRenderer.send(Channel.setLanguage, language);
  },
  appearance(next?: Appearance) {
    return unwrap<Appearance>(ipcRenderer.invoke(Channel.appearance, next));
  },
};

contextBridge.exposeInMainWorld("still", bridge);
