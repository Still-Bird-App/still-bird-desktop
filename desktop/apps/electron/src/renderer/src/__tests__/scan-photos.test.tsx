import { act, fireEvent, render, screen, waitFor, within } from "@/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import { setLanguage } from "@/lib/i18n";
import type { BirdInsight, FolderBrowser, FolderScan, ReadyPhotos, ScannedPhoto } from "@/model/browse";

// jsdom has no layout, so render every row the virtual grid would.
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    scrollToIndex() {},
    getTotalSize: () => count * 268,
    getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, key: index, start: index * 268 })),
  }),
}));

function photo(name: string, review: Partial<ScannedPhoto> = {}): ScannedPhoto {
  return { name, relativePath: name, path: `/nas/${name}`, bytes: 10, modifiedUnixMs: Date.UTC(2024, 4, 1), extension: "jpg", rating: 0, mark: "none", ...review };
}

function bird(name: string, label: string): BirdInsight {
  return {
    path: `/nas/${name}`, label, level: "species", confidence: 0.9, detectorScore: 0.9, qualityScore: 80, focusScore: 80,
    exposureScore: 80, subjectSizeScore: 80, recommended: false, speciesCode: label.toLowerCase(),
  };
}

const gridCount = () => Number(screen.getByRole("grid").getAttribute("data-photo-count"));

/** A window whose scan of `/nas` runs until the test finishes it, handing photos over when told to. */
async function slowScan(overrides: Partial<FolderBrowser> = {}) {
  let hand: (ready: ReadyPhotos) => void = () => {};
  let finish: (scan: FolderScan) => void = () => {};
  let fail: (error: Error) => void = () => {};
  const saved: Array<{ path: string; rating: number; mark: string }> = [];
  const unwatch = vi.fn();
  const scanFolder = vi.fn<FolderBrowser["scanFolder"]>(
    () => new Promise<FolderScan>((resolve, reject) => {
      finish = resolve;
      fail = reject;
    }),
  );
  const browser: FolderBrowser = {
    startupFolder: async () => null,
    pickFolder: async () => "/nas",
    scanFolder,
    onScanPhotos: (listener) => {
      hand = listener;
      return unwatch;
    },
    cancelScan: vi.fn(async () => fail(new Error("the scan was cancelled"))),
    thumbnail: async () => ({ jpegBase64: "QUFB", width: 4, height: 2 }),
    saveReview: async (path, rating, mark) => {
      saved.push({ path, rating, mark });
    },
    ...overrides,
  };
  render(<App browser={browser} />);
  fireEvent.click(screen.getByRole("button", { name: "Choose folder" }));
  await waitFor(() => expect(scanFolder).toHaveBeenCalledTimes(1));
  return {
    browser,
    scanFolder,
    saved,
    unwatch,
    hand: (photos: ScannedPhoto[], birds: BirdInsight[] = []) => act(async () => hand({ photos, birds })),
    finish: (scan: FolderScan) => act(async () => finish(scan)),
    fail: (error: Error) => act(async () => fail(error)),
  };
}

afterEach(() => {
  setLanguage("en");
});

describe("photos a scan has finished with", () => {
  it("are shown and can be reviewed while the scan reads the rest, and keep that review when it ends", async () => {
    const scan = await slowScan();
    await screen.findByTestId("scan-status");
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();

    // The first photos open the folder; the scan keeps running above them.
    await scan.hand([photo("a.jpg", { rating: 4 }), photo("b.jpg")], [bird("a.jpg", "Heron")]);
    await waitFor(() => expect(gridCount()).toBe(2));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("nas");
    expect(screen.getByTestId("scan-status")).toBeInTheDocument();
    expect(screen.getByTestId("focus-summary").textContent).toContain("rating 4");
    expect(screen.getByRole("button", { name: /Heron/ })).toBeInTheDocument();
    // Nothing else can be opened until the scan ends or is stopped.
    expect(screen.getByRole("button", { name: "Scanning…" })).toBeDisabled();

    // Later photos join the grid without moving the focus.
    await scan.hand([photo("c.jpg")], [bird("c.jpg", "Egret")]);
    await waitFor(() => expect(gridCount()).toBe(3));
    expect(screen.getByTestId("focus-summary").textContent).toContain("a.jpg");

    // A review made meanwhile is saved at once.
    const grid = screen.getByRole("grid");
    fireEvent.keyDown(grid, { key: "ArrowRight" });
    fireEvent.keyDown(grid, { key: "5" });
    await waitFor(() => expect(scan.saved).toEqual([{ path: "/nas/b.jpg", rating: 5, mark: "none" }]));

    // The scan's answer was read before that review; the window keeps what the person did.
    await scan.finish({
      photos: [photo("a.jpg", { rating: 4 }), photo("b.jpg"), photo("c.jpg"), photo("d.jpg")],
      birds: [bird("a.jpg", "Heron"), bird("c.jpg", "Egret"), bird("d.jpg", "Kingfisher")],
      reviewWarning: null,
    });
    await waitFor(() => expect(gridCount()).toBe(4));
    expect(screen.queryByTestId("scan-status")).not.toBeInTheDocument();
    expect(screen.getByTestId("focus-summary").textContent).toContain("b.jpg");
    expect(screen.getByTestId("focus-summary").textContent).toContain("rating 5");
    expect(screen.queryByTestId("scan-stopped-status")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Change folder" })).toBeEnabled();
    expect(scan.unwatch).toHaveBeenCalledTimes(1);
    // Undo still reaches the review made during the scan.
    fireEvent.keyDown(screen.getByRole("grid"), { key: "z", ctrlKey: true });
    await waitFor(() => expect(scan.saved.at(-1)).toEqual({ path: "/nas/b.jpg", rating: 0, mark: "none" }));
  });

  it("stay open when the scan is stopped, with a way to scan the rest", async () => {
    let finish: (scan: FolderScan) => void = () => {};
    const stopScan = vi.fn(async () => finish({ photos: [photo("a.jpg"), photo("b.jpg")], reviewWarning: null, unscanned: 7 }));
    const scan = await slowScan({ stopScan });
    finish = (answer) => void scan.finish(answer);
    await scan.hand([photo("a.jpg"), photo("b.jpg")]);
    await waitFor(() => expect(gridCount()).toBe(2));

    fireEvent.click(await screen.findByRole("button", { name: "Stop scanning" }));
    expect(stopScan).toHaveBeenCalledTimes(1);
    expect(scan.browser.cancelScan).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByTestId("scan-status")).not.toBeInTheDocument());
    expect(gridCount()).toBe(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    const stopped = screen.getByRole("group", { name: "Scan stopped" });
    expect(stopped).toHaveTextContent("7 photos in this folder have not been scanned yet.");

    // Scanning the rest is another scan of the same folder; the strip leaves once it is whole.
    fireEvent.click(within(stopped).getByRole("button", { name: "Scan the rest" }));
    await waitFor(() => expect(scan.scanFolder).toHaveBeenCalledTimes(2));
    expect(scan.scanFolder.mock.calls[1]).toEqual(["/nas", expect.any(Function)]);
    await scan.finish({ photos: ["a.jpg", "b.jpg", "c.jpg"].map((name) => photo(name)), reviewWarning: null });
    await waitFor(() => expect(gridCount()).toBe(3));
    expect(screen.queryByRole("group", { name: "Scan stopped" })).not.toBeInTheDocument();
  });

  it("wait a moment before showing, so a quick scan opens whole instead of flashing a few", async () => {
    const scan = await slowScan();
    await scan.hand([photo("a.jpg")]);
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
    await scan.finish({ photos: ["a.jpg", "b.jpg", "c.jpg"].map((name) => photo(name)), reviewWarning: null });
    await waitFor(() => expect(gridCount()).toBe(3));
    // The photos that were waiting are not put back after the scan has ended.
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
    expect(gridCount()).toBe(3);
  });

  it("are untouched by Stop before any is shown: the window stays where it was", async () => {
    const stopScan = vi.fn(async () => {});
    const scan = await slowScan({ stopScan });
    fireEvent.click(await screen.findByRole("button", { name: "Stop scanning" }));
    expect(scan.browser.cancelScan).toHaveBeenCalledTimes(1);
    expect(stopScan).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByTestId("scan-status")).not.toBeInTheDocument());
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("leave the window when the scan fails, since no folder was opened for them", async () => {
    const scan = await slowScan();
    await scan.hand([photo("a.jpg")]);
    await waitFor(() => expect(gridCount()).toBe(1));
    await scan.fail(new Error("The folder went away."));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("The folder went away."));
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
    expect(screen.queryByTestId("scan-status")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Choose folder" })).toBeEnabled();
  });

  it("are not needed: a scan that hands none over opens the folder when it ends", async () => {
    const scan = await slowScan({ onScanPhotos: undefined });
    await screen.findByTestId("scan-status");
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
    await scan.finish({ photos: [photo("a.jpg"), photo("b.jpg")], reviewWarning: null });
    await waitFor(() => expect(gridCount()).toBe(2));
    expect(screen.queryByTestId("scan-status")).not.toBeInTheDocument();
  });
});
