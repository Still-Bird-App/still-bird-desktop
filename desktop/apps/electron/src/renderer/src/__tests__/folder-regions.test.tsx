import { act, chooseOption, chooseSmartRecognition, fireEvent, render, screen, waitFor } from "@/test-utils";
import { expect, it, vi } from "vitest";
import { setLanguage } from "@/lib/i18n";
import { settings, updateSettings } from "@/lib/settings";
import { App } from "@/App";
import type { BirdInsight, FolderBrowser } from "@/model/browse";

// The Southeast Asia pack, installed: each country is a region that uses the pack's species.
const southeastAsia = [{ id: "southeast-asia", name: "Southeast Asia" },
  { id: "singapore", name: "Singapore", pack: "southeast-asia" }, { id: "malaysia", name: "Malaysia", pack: "southeast-asia" }];

function setup(installed: Array<{ id: string; name: string; pack?: string }> = southeastAsia) {
  let folder = "/A";
  const regions: Record<string, string> = {};
  const identifyPhoto = vi.fn(async (path: string): Promise<BirdInsight> => ({
    path, label: "Bird detected", level: "unknown", confidence: 0, detectorScore: 0.9,
    qualityScore: null, focusScore: null, exposureScore: null, subjectSizeScore: null, recommended: false,
  }));
  const setRegion = vi.fn(async (region: string, path: string) => { regions[path] = region; });
  const browser: FolderBrowser = {
    startupFolder: async () => folder, pickFolder: async () => "/B",
    scanFolder: async (path) => {
      folder = path;
      return { photos: [{ name: "bird.jpg", relativePath: "bird.jpg", path: `${path}/bird.jpg`, bytes: 10, modifiedUnixMs: 1, extension: "jpg" }], reviewWarning: null };
    },
    thumbnail: async () => ({ jpegBase64: "QUFB", width: 4, height: 2 }),
    speciesList: async () => ({ folder, confirmed: Boolean(regions[folder]), regionId: regions[folder] ?? "singapore",
      region: regions[folder] === "malaysia" ? "Malaysia" : "Singapore", species: [],
      regions: installed }),
    birdStatus: async () => ({ ready: true, detail: "ready" }), setRegion, identifyPhoto,
  };
  return { browser, setRegion, identifyPhoto, regions };
}

it("browses without prompting, cancels without saving, then confirms even the legacy preselection", async () => {
  const { browser, setRegion, identifyPhoto } = setup();
  render(<App browser={browser} />);
  await screen.findByRole("grid");
  expect(screen.queryByRole("dialog", { name: "Folder bird region" })).not.toBeInTheDocument();
  await chooseSmartRecognition("Bird identification");
  await screen.findByRole("dialog", { name: "Folder bird region" });
  await chooseOption("Country", "Malaysia");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(setRegion).not.toHaveBeenCalled();
  expect(identifyPhoto).not.toHaveBeenCalled();
  await chooseSmartRecognition("Bird identification");
  expect(await screen.findByRole("combobox", { name: "Region" })).toHaveTextContent("Southeast Asia");
  expect(screen.getByRole("combobox", { name: "Country" })).toHaveTextContent("Singapore");
  fireEvent.click(screen.getByRole("button", { name: "Confirm and identify" }));
  await waitFor(() => expect(identifyPhoto).toHaveBeenCalledWith("/A/bird.jpg", "identify", { folder: "/A", region: "singapore" }));
  expect(setRegion).toHaveBeenCalledWith("singapore", "/A");
  expect(screen.getByRole("button", { name: "Folder bird region" })).toHaveTextContent("Singapore");
});

it("changes only this folder and sends the new region on subsequent identification", async () => {
  const { browser, regions, setRegion, identifyPhoto } = setup();
  regions["/A"] = "singapore";
  regions["/B"] = "singapore";
  render(<App browser={browser} />);
  const button = await screen.findByRole("button", { name: "Folder bird region" });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  await chooseOption("Country", "Malaysia");
  fireEvent.click(screen.getByRole("button", { name: "Save region" }));
  await waitFor(() => expect(button).toHaveTextContent("Malaysia"));
  expect(setRegion).toHaveBeenCalledWith("malaysia", "/A");
  expect(regions["/B"]).toBe("singapore");
  await chooseSmartRecognition("Bird identification");
  await waitFor(() => expect(identifyPhoto).toHaveBeenCalledWith("/A/bird.jpg", "identify", { folder: "/A", region: "malaysia" }));
});

it("does not start stale work if the folder changes while readiness is pending", async () => {
  const { browser, regions, identifyPhoto } = setup();
  regions["/A"] = "singapore";
  let ready!: (value: { ready: boolean; detail: string }) => void;
  browser.birdStatus = () => new Promise((resolve) => { ready = resolve; });
  render(<App browser={browser} />);
  await screen.findByRole("grid");
  await chooseSmartRecognition("Bird identification");
  fireEvent.click(screen.getByRole("button", { name: "Reload" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Reload" })).toBeEnabled());
  await act(async () => ready({ ready: true, detail: "ready" }));
  expect(identifyPhoto).not.toHaveBeenCalled();
});

it("keeps first identification pending if saving the region fails", async () => {
  const { browser, identifyPhoto } = setup();
  browser.setRegion = async () => { throw new Error("Cannot save region"); };
  render(<App browser={browser} />);
  await screen.findByRole("grid");
  await chooseSmartRecognition("Both");
  fireEvent.click(await screen.findByRole("button", { name: "Confirm and identify" }));
  await screen.findByRole("alert");
  expect(identifyPhoto).not.toHaveBeenCalled();
  expect(screen.getByRole("dialog", { name: "Folder bird region" })).toBeInTheDocument();
});

it("saves a default without changing this folder, then preselects it for an unconfigured folder", async () => {
  const { browser, regions, setRegion, identifyPhoto } = setup();
  regions["/A"] = "singapore";
  render(<App browser={browser} />);
  const folderButton = await screen.findByRole("button", { name: "Folder bird region" });
  await waitFor(() => expect(folderButton).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  await chooseOption("Default folder region", "Southeast Asia");
  expect(settings().defaultFolderRegion).toBe("southeast-asia");
  expect(JSON.parse(localStorage.getItem("still.settings")!).defaultFolderRegion).toBe("southeast-asia");
  expect(setRegion).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(folderButton).toHaveTextContent("Singapore");
  fireEvent.click(folderButton);
  expect(screen.getByRole("combobox", { name: "Country" })).toHaveTextContent("Singapore");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await chooseSmartRecognition("Bird identification");
  await waitFor(() => expect(identifyPhoto).toHaveBeenCalledWith("/A/bird.jpg", "identify", { folder: "/A", region: "singapore" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Change folder" })).toBeEnabled());
  const user = (await import("@testing-library/user-event")).default.setup();
  await user.click(screen.getByRole("button", { name: "Change folder" }));
  await user.click(screen.getByRole("menuitem", { name: "Choose another folder…" }));
  await waitFor(() => expect(screen.getByTestId("focus-summary")).toHaveTextContent("bird.jpg"));
  await waitFor(() => expect(folderButton).toHaveTextContent("Choose…"));
  await chooseSmartRecognition("Bird identification");
  expect(await screen.findByRole("combobox", { name: "Region" })).toHaveTextContent("Southeast Asia");
  expect(screen.getByRole("combobox", { name: "Country" })).toHaveTextContent("Any country");
  expect(setRegion).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirm and identify" }));
  await waitFor(() => expect(identifyPhoto).toHaveBeenCalledWith("/B/bird.jpg", "identify", { folder: "/B", region: "southeast-asia" }));
  expect(regions["/A"]).toBe("singapore");
  expect(regions["/B"]).toBe("southeast-asia");
});

it("falls back to the legacy preselection when the saved default is no longer installed", async () => {
  updateSettings({ defaultFolderRegion: "sichuan" });
  const { browser, setRegion } = setup();
  render(<App browser={browser} />);
  await screen.findByRole("grid");
  await chooseSmartRecognition("Bird identification");
  expect(await screen.findByRole("combobox", { name: "Country" })).toHaveTextContent("Singapore");
  expect(setRegion).not.toHaveBeenCalled();
});

it("ranks by the whole pack when no country is chosen", async () => {
  const { browser, regions, setRegion } = setup();
  regions["/A"] = "singapore";
  render(<App browser={browser} />);
  const button = await screen.findByRole("button", { name: "Folder bird region" });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  await chooseOption("Country", "Any country");
  expect(screen.getByRole("combobox", { name: "Region" })).toHaveTextContent("Southeast Asia");
  fireEvent.click(screen.getByRole("button", { name: "Save region" }));
  await waitFor(() => expect(setRegion).toHaveBeenCalledWith("southeast-asia", "/A"));
});

/** Region downloads exist only in Electron, through the preload bridge. */
async function withDownloads(installRegion: (region: string) => Promise<void>, run: () => Promise<void>) {
  const previousStill = window.still;
  window.still = {
    platform: "darwin", chrome: "mac", track: vi.fn(), setLanguage: vi.fn(), installRegion,
    windowState: async () => ({ maximized: false, fullscreen: false, focused: true }),
    onWindowState: () => () => {}, onMenuCommand: () => () => {},
  } as unknown as NonNullable<typeof window.still>;
  try {
    await run();
  } finally {
    window.still = previousStill;
  }
}

it("shows a failed region download in the interface language and retries it", async () => {
  const installRegion = vi.fn(async (_region: string): Promise<void> => { throw new Error("The bird region could not be downloaded. Check your connection and try again."); });
  await withDownloads(installRegion, async () => {
    const { browser, regions, setRegion } = setup();
    regions["/A"] = "singapore";
    render(<App browser={browser} />);
    const button = await screen.findByRole("button", { name: "Folder bird region" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await chooseOption("Region", "China (pilot) · Download");
    expect(screen.queryByRole("combobox", { name: "Country" })).toBeNull();
    act(() => setLanguage("zh-Hans"));
    fireEvent.click(screen.getByRole("button", { name: "下载并使用" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("无法下载鸟种地区包，请检查网络连接后重试。");
    expect(setRegion).not.toHaveBeenCalled();
    installRegion.mockResolvedValueOnce(undefined);
    fireEvent.click(screen.getByRole("button", { name: "下载并使用" }));
    await waitFor(() => expect(setRegion).toHaveBeenCalledWith("china", "/A"));
    expect(installRegion).toHaveBeenCalledTimes(2);
  });
});

it("downloads the shared pack once for a country and saves the country", async () => {
  const installRegion = vi.fn(async (_region: string): Promise<void> => {});
  await withDownloads(installRegion, async () => {
    const { browser, setRegion } = setup([]);
    render(<App browser={browser} />);
    await screen.findByRole("grid");
    await chooseSmartRecognition("Bird identification");
    // The engine's fallback region, Singapore, is now a country of the pack.
    expect(await screen.findByRole("combobox", { name: "Region" })).toHaveTextContent("Southeast Asia · Download");
    expect(screen.getByRole("combobox", { name: "Country" })).toHaveTextContent("Singapore");
    await chooseOption("Country", "Thailand");
    fireEvent.click(screen.getByRole("button", { name: "Download and apply" }));
    await waitFor(() => expect(setRegion).toHaveBeenCalledWith("thailand", "/A"));
    expect(installRegion).toHaveBeenCalledExactlyOnceWith("southeast-asia");
  });
});

it("keeps identifying with a country pack from an earlier version and offers the shared pack in its place", async () => {
  const installRegion = vi.fn(async (_region: string): Promise<void> => {});
  await withDownloads(installRegion, async () => {
    const { browser, setRegion, identifyPhoto } = setup();
    browser.speciesList = async () => ({ folder: "/A", confirmed: true, regionId: "thailand", region: "Thailand", species: [],
      regions: [{ id: "thailand", name: "Thailand" }] });
    render(<App browser={browser} />);
    const button = await screen.findByRole("button", { name: "Folder bird region" });
    await waitFor(() => expect(button).toHaveTextContent("Thailand"));
    await chooseSmartRecognition("Bird identification");
    await waitFor(() => expect(identifyPhoto).toHaveBeenCalledWith("/A/bird.jpg", "identify", { folder: "/A", region: "thailand" }));
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(await screen.findByRole("combobox", { name: "Region" })).toHaveTextContent("Southeast Asia · Download");
    expect(screen.getByRole("combobox", { name: "Country" })).toHaveTextContent("Thailand");
    fireEvent.click(screen.getByRole("button", { name: "Download and apply" }));
    await waitFor(() => expect(setRegion).toHaveBeenCalledWith("thailand", "/A"));
    expect(installRegion).toHaveBeenCalledExactlyOnceWith("southeast-asia");
  });
});
