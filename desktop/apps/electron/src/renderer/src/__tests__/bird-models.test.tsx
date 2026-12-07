import { afterEach, expect, it, vi } from "vitest";
import { App } from "@/App";
import { SettingsDialog } from "@/components/SettingsDialog";
import { setLanguage } from "@/lib/i18n";
import type { BirdInsight, FolderBrowser } from "@/model/browse";
import { act, chooseSmartRecognition, fireEvent, render, screen, waitFor } from "@/test-utils";
import type { BirdModelsProgress, BirdModelsStatus } from "../../../shared/birdModels";

const sizes = { downloadBytes: 672 * 1024 * 1024, installedBytes: 1.29 * 1024 ** 3 };
const original = window.still;
afterEach(() => { window.still = original; });

/** A bridge whose models are missing until a download succeeds. */
function bridge() {
  let installed = false;
  let report: (progress: BirdModelsProgress) => void = () => {};
  let settle: { resolve: () => void; reject: (error: Error) => void } | null = null;
  const birdModels = vi.fn(async (action: "status" | "download" | "cancel"): Promise<BirdModelsStatus> => {
    if (action === "download") {
      await new Promise<void>((resolve, reject) => { settle = { resolve, reject }; });
      installed = true;
    }
    if (action === "cancel") settle?.reject(new Error("The download was cancelled."));
    return { installed, ...sizes };
  });
  window.still = {
    platform: "darwin", chrome: "mac", track: vi.fn(), setLanguage: vi.fn(), birdModels,
    onBirdModelsProgress: (listener: typeof report) => { report = listener; return () => { report = () => {}; }; },
    windowState: async () => ({ maximized: false, fullscreen: false, focused: true }),
    onWindowState: () => () => {}, onMenuCommand: () => () => {},
  } as unknown as NonNullable<typeof window.still>;
  return {
    birdModels,
    progress: (step: BirdModelsProgress) => act(() => report(step)),
    finish: () => act(async () => settle?.resolve()),
    fail: (message: string) => act(async () => settle?.reject(new Error(message))),
  };
}

function setup() {
  const identifyPhoto = vi.fn(async (path: string): Promise<BirdInsight> => ({
    path, label: "Bird detected", level: "unknown", confidence: 0, detectorScore: 0.9,
    qualityScore: 80, focusScore: 80, exposureScore: 80, subjectSizeScore: 80, recommended: false,
  }));
  const browser: FolderBrowser = {
    startupFolder: async () => "/A", pickFolder: async () => null,
    scanFolder: async (path) => ({
      photos: [{ name: "bird.jpg", relativePath: "bird.jpg", path: `${path}/bird.jpg`, bytes: 10, modifiedUnixMs: 1, extension: "jpg" }], reviewWarning: null,
    }),
    thumbnail: async () => ({ jpegBase64: "QUFB", width: 4, height: 2 }),
    birdStatus: async () => ({ ready: true, detail: "ready" }), identifyPhoto,
  };
  render(<App browser={browser} />);
  return { identifyPhoto };
}

it("offers the models before recognition, shows progress, then carries on with what was asked", async () => {
  const still = bridge();
  const { identifyPhoto } = setup();
  await screen.findByRole("grid");
  await chooseSmartRecognition("Find best shots");
  const dialog = await screen.findByRole("dialog", { name: "Download bird recognition" });
  await waitFor(() => expect(dialog).toHaveTextContent("Download: 672 MB · Space needed: 1.3 GB"));
  expect(identifyPhoto).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Download" }));
  await screen.findByRole("button", { name: "Downloading…" });
  still.progress({ phase: "downloading", receivedBytes: 168 * 1024 * 1024, totalBytes: sizes.downloadBytes });
  expect(screen.getByRole("status")).toHaveTextContent("168 MB of 672 MB");
  expect(screen.getByRole("progressbar", { name: "Download progress" })).toBeInTheDocument();
  still.progress({ phase: "installing", receivedBytes: sizes.downloadBytes, totalBytes: sizes.downloadBytes });
  expect(screen.getByRole("status")).toHaveTextContent("Checking and installing…");
  await still.finish();
  await waitFor(() => expect(identifyPhoto).toHaveBeenCalledWith("/A/bird.jpg", "best", { folder: "/A", region: undefined }));
  expect(screen.queryByRole("dialog", { name: "Download bird recognition" })).toBeNull();
});

it("shows a failed download in the interface language and lets it be tried again", async () => {
  const still = bridge();
  const { identifyPhoto } = setup();
  await screen.findByRole("grid");
  await chooseSmartRecognition("Find best shots");
  fireEvent.click(await screen.findByRole("button", { name: "Download" }));
  await screen.findByRole("button", { name: "Downloading…" });
  act(() => setLanguage("zh-Hans"));
  await still.fail("The bird recognition models could not be downloaded. Check your connection and try again.");
  expect(await screen.findByRole("alert")).toHaveTextContent("无法下载鸟类识别模型，请检查网络连接后重试。");
  expect(identifyPhoto).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "下载" }));
  await screen.findByRole("button", { name: "正在下载…" });
  expect(screen.queryByRole("alert")).toBeNull();
  await still.finish();
  await waitFor(() => expect(identifyPhoto).toHaveBeenCalled());
});

it("stops a download without reporting an error or starting recognition", async () => {
  const still = bridge();
  const { identifyPhoto } = setup();
  await screen.findByRole("grid");
  await chooseSmartRecognition("Find best shots");
  fireEvent.click(await screen.findByRole("button", { name: "Download" }));
  fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Download bird recognition" })).toBeNull());
  expect(still.birdModels).toHaveBeenCalledWith("cancel");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(identifyPhoto).not.toHaveBeenCalled();
});

it("shows in Settings whether the models are installed and offers the download when they are not", async () => {
  const still = bridge();
  const onDownloadModels = vi.fn();
  const { rerender } = render(<SettingsDialog open species={null} onDownloadModels={onDownloadModels} onClose={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "Download…" }));
  expect(onDownloadModels).toHaveBeenCalledOnce();
  void window.still!.birdModels("download");
  await still.finish();
  rerender(<SettingsDialog open species={null} modelsInstalled={1} onDownloadModels={onDownloadModels} onClose={() => {}} />);
  expect(await screen.findByText("Installed · 1.3 GB")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Download…" })).toBeNull();
});
