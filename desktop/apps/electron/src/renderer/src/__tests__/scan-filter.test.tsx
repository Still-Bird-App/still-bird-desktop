import { act, fireEvent, render, screen, waitFor, within } from "@/test-utils";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import { setLanguage } from "@/lib/i18n";
import type { FolderBrowser, FolderScan, ScannedPhoto } from "@/model/browse";
import { scanFilterLabel } from "@/model/scanFilter";
import type { MenuCommand, ScanTimeFilter } from "../../../shared/ipc";
import { recentDays, scanTimeFilter } from "../../../shared/scanFilter";

// jsdom has no layout, so render every row the virtual grid would.
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    scrollToIndex() {},
    getTotalSize: () => count * 268,
    getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, key: index, start: index * 268 })),
  }),
}));

function photo(folder: string, name: string): ScannedPhoto {
  return { name, relativePath: name, path: `${folder}/${name}`, bytes: 10, modifiedUnixMs: Date.UTC(2024, 4, 1), extension: "jpg", rating: 0, mark: "none" };
}
const all = (folder: string): FolderScan => ({ photos: ["a.jpg", "b.jpg", "c.jpg"].map((name) => photo(folder, name)), reviewWarning: null });
const some = (folder: string): FolderScan => ({ photos: [photo(folder, "b.jpg")], reviewWarning: null });
const none: FolderScan = { photos: [], reviewWarning: null };

const gridCount = () => Number(screen.getByRole("grid").getAttribute("data-photo-count"));
const banner = () => screen.queryByRole("group", { name: "Scan filter" });
const may = scanTimeFilter("created", "2024-05-01", "2024-05-01")!;

/**
 * A window on `/birds` whose scans answer with one photo when narrowed and three when not.
 * With the Electron bridge present the folder button is a menu, so `startup` opens the folder instead.
 */
async function openBirds(overrides: Partial<FolderBrowser> = {}, startup = false) {
  const pickFolder = vi.fn(async () => "/birds" as string | null);
  const scanFolder = vi.fn<FolderBrowser["scanFolder"]>(async (path, _progress, _analysis, timeFilter) => (timeFilter ? some(path) : all(path)));
  const browser: FolderBrowser = {
    startupFolder: async () => (startup ? "/birds" : null),
    pickFolder,
    scanFolder,
    thumbnail: async () => ({ jpegBase64: "QUFB", width: 4, height: 2 }),
    ...overrides,
  };
  render(<App browser={browser} />);
  if (!startup) fireEvent.click(screen.getByRole("button", { name: "Choose folder" }));
  await waitFor(() => expect(gridCount()).toBe(3));
  return { pickFolder, scanFolder };
}

async function openDialog() {
  fireEvent.click(screen.getByRole("button", { name: "Scan by time…" }));
  return screen.findByRole("dialog", { name: "Scan by time" });
}

function setDays(dialog: HTMLElement, from: string, to: string) {
  fireEvent.change(within(dialog).getByLabelText("From"), { target: { value: from } });
  fireEvent.change(within(dialog).getByLabelText("To"), { target: { value: to } });
}

/** Scan `/birds` by the dates `filter` names, through the dialog. */
async function scanBy(filter: ScanTimeFilter) {
  const dialog = await openDialog();
  if (filter.field !== "captured") {
    const user = userEvent.setup();
    await user.click(within(dialog).getByRole("combobox", { name: "Filter by" }));
    await user.click(await screen.findByRole("option", { name: filter.field === "created" ? "File creation date" : "File modification date" }));
  }
  setDays(dialog, filter.from ?? "", filter.to ?? "");
  fireEvent.click(within(dialog).getByRole("button", { name: "Scan" }));
}

afterEach(() => {
  setLanguage("en");
  delete (window as { still?: unknown }).still;
});

describe("scanning the open folder by time", () => {
  it("offers a folder's three dates, needs a day before it scans, and then says what was scanned", async () => {
    const { scanFolder } = await openBirds();
    // A plain open is not narrowed, and says nothing about a filter.
    expect(scanFolder.mock.calls).toEqual([["/birds", expect.any(Function)]]);
    expect(banner()).toBeNull();

    const dialog = await openDialog();
    const user = userEvent.setup();
    await user.click(within(dialog).getByRole("combobox", { name: "Filter by" }));
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Capture date", "File creation date", "File modification date"]);
    await user.click(screen.getByRole("option", { name: "File creation date" }));
    expect(dialog).toHaveTextContent("Files created outside these dates are not opened.");
    // Nothing to clear yet, and nothing to scan by until a day is chosen.
    expect(within(dialog).queryByRole("button", { name: "Clear and scan all" })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Scan" })).toBeDisabled();
    expect(dialog).toHaveTextContent("Choose a start date, an end date, or both.");
    setDays(dialog, "2024-05-01", "2024-05-01");
    expect(dialog).not.toHaveTextContent("Choose a start date, an end date, or both.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Scan" }));

    await waitFor(() => expect(gridCount()).toBe(1));
    expect(scanFolder).toHaveBeenLastCalledWith("/birds", expect.any(Function), undefined, may);
    expect(screen.queryByRole("dialog", { name: "Scan by time" })).toBeNull();
    expect(banner()).toHaveTextContent("Scan filter: File creation date, 2024-05-01");
    expect(banner()).toHaveTextContent("Photos outside these dates were not scanned.");
  });

  it("keeps the dates through a reload, changes them from the status line, and clears them in one step", async () => {
    const { scanFolder } = await openBirds();
    await scanBy(may);
    await waitFor(() => expect(gridCount()).toBe(1));

    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(scanFolder).toHaveBeenCalledTimes(3));
    expect(scanFolder).toHaveBeenLastCalledWith("/birds", expect.any(Function), undefined, may);
    await waitFor(() => expect(banner()).toHaveTextContent("File creation date, 2024-05-01"));

    // Changing starts from the filter in use.
    fireEvent.click(within(banner()!).getByRole("button", { name: "Change" }));
    const dialog = await screen.findByRole("dialog", { name: "Scan by time" });
    expect(within(dialog).getByRole("combobox", { name: "Filter by" })).toHaveTextContent("File creation date");
    expect(within(dialog).getByLabelText("From")).toHaveValue("2024-05-01");
    expect(within(dialog).getByRole("button", { name: "Clear and scan all" })).toBeEnabled();
    // Days entered backwards are put in order; an open end is allowed.
    setDays(dialog, "2024-06-30", "2024-06-01");
    fireEvent.click(within(dialog).getByRole("button", { name: "Scan" }));
    const june = scanTimeFilter("created", "2024-06-01", "2024-06-30")!;
    await waitFor(() => expect(scanFolder).toHaveBeenLastCalledWith("/birds", expect.any(Function), undefined, june));
    await waitFor(() => expect(banner()).toHaveTextContent("File creation date, 2024-06-01 to 2024-06-30"));

    fireEvent.click(within(banner()!).getByRole("button", { name: "Clear and scan all" }));
    await waitFor(() => expect(gridCount()).toBe(3));
    expect(scanFolder.mock.calls.at(-1)).toEqual(["/birds", expect.any(Function)]);
    expect(banner()).toBeNull();
    // And a reload after that is the whole folder again.
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(scanFolder).toHaveBeenCalledTimes(6));
    expect(scanFolder.mock.calls.at(-1)).toEqual(["/birds", expect.any(Function)]);
  });

  it("clears the dates from the dialog too, and offers the last week or month", async () => {
    const { scanFolder } = await openBirds();
    let dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole("button", { name: "Last 7 days" }));
    const week = recentDays(7);
    expect(within(dialog).getByLabelText("From")).toHaveValue(week.from);
    expect(within(dialog).getByLabelText("To")).toHaveValue(week.to);
    fireEvent.click(within(dialog).getByRole("button", { name: "Last 30 days" }));
    const month = recentDays(30);
    expect(within(dialog).getByLabelText("From")).toHaveValue(month.from);
    fireEvent.click(within(dialog).getByRole("button", { name: "Scan" }));
    const filter = scanTimeFilter("captured", month.from, month.to)!;
    await waitFor(() => expect(scanFolder).toHaveBeenLastCalledWith("/birds", expect.any(Function), undefined, filter));
    await waitFor(() => expect(banner()).toHaveTextContent(scanFilterLabel(filter)));

    dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole("button", { name: "Clear and scan all" }));
    await waitFor(() => expect(gridCount()).toBe(3));
    expect(banner()).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Scan by time" })).toBeNull();
  });

  it("treats no photo between the dates as a finished scan that can be changed or cleared", async () => {
    const { scanFolder } = await openBirds();
    scanFolder.mockImplementation(async (path, _progress, _analysis, timeFilter) => (timeFilter ? none : all(path)));
    await scanBy(scanTimeFilter("captured", "1999-01-01", "1999-12-31")!);
    expect(await screen.findByText("No photos match the scan filter. Change its dates, or clear it to scan everything.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("No photos in this folder.")).toBeNull();
    expect(banner()).toHaveTextContent("Capture date, 1999-01-01 to 1999-12-31");
    expect(within(banner()!).getByRole("button", { name: "Change" })).toBeEnabled();
    fireEvent.click(within(banner()!).getByRole("button", { name: "Clear and scan all" }));
    await waitFor(() => expect(gridCount()).toBe(3));
    expect(screen.queryByText(/No photos match the scan filter/)).toBeNull();
  });

  it("stays on the dates it was showing when a narrowed scan is stopped or fails", async () => {
    const { scanFolder } = await openBirds({ cancelScan: vi.fn(async () => {}) });
    await scanBy(may);
    await waitFor(() => expect(gridCount()).toBe(1));

    // A scan by other dates that never finishes, then is stopped.
    let finish: (scan: FolderScan) => void = () => {};
    scanFolder.mockImplementationOnce(() => new Promise<FolderScan>((resolve) => { finish = resolve; }));
    await scanBy(scanTimeFilter("modified", "2020-01-01", "2020-01-31")!);
    fireEvent.click(await screen.findByRole("button", { name: "Stop scanning" }));
    await waitFor(() => expect(screen.queryByTestId("scan-status")).toBeNull());
    expect(banner()).toHaveTextContent("File creation date, 2024-05-01");
    expect(gridCount()).toBe(1);
    // Its answer arriving late changes nothing.
    await act(async () => finish(all("/birds")));
    expect(banner()).toHaveTextContent("File creation date, 2024-05-01");
    expect(gridCount()).toBe(1);

    // A scan that fails also leaves the window on what it had.
    scanFolder.mockRejectedValueOnce(new Error("The folder went away."));
    await scanBy(scanTimeFilter("modified", "2021-01-01", "2021-01-31")!);
    expect(await screen.findByRole("alert")).toHaveTextContent("The folder went away.");
    expect(banner()).toHaveTextContent("File creation date, 2024-05-01");
    // So a reload still scans by the dates on screen.
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(scanFolder).toHaveBeenLastCalledWith("/birds", expect.any(Function), undefined, may));
  });

  it("starts another folder with no filter", async () => {
    const { pickFolder, scanFolder } = await openBirds();
    await scanBy(may);
    await waitFor(() => expect(gridCount()).toBe(1));
    // The folder button lists recent folders now; the shortcut asks for a folder directly.
    const chooseFolder = () => fireEvent.keyDown(window, { key: "o", ctrlKey: true });
    pickFolder.mockResolvedValue("/other");
    chooseFolder();
    await waitFor(() => expect(gridCount()).toBe(3));
    expect(scanFolder.mock.calls.at(-1)).toEqual(["/other", expect.any(Function)]);
    expect(banner()).toBeNull();
    // Coming back to the first folder does not bring its old dates back either.
    pickFolder.mockResolvedValue("/birds");
    chooseFolder();
    await waitFor(() => expect(scanFolder.mock.calls.at(-1)).toEqual(["/birds", expect.any(Function)]));
    expect(banner()).toBeNull();
  });

  it("opens from the menu bar and reads in Chinese", async () => {
    let listener: ((command: MenuCommand) => void) | undefined;
    window.still = {
      platform: "darwin", chrome: "mac", track: vi.fn(), setLanguage: vi.fn(),
      windowState: async () => ({ maximized: false, fullscreen: false, focused: true }),
      onWindowState: () => () => {},
      onMenuCommand: (next: (command: MenuCommand) => void) => { listener = next; return () => {}; },
    } as unknown as NonNullable<typeof window.still>;
    await openBirds({}, true);
    act(() => setLanguage("zh-Hans"));
    await act(async () => listener?.("scan-by-time"));
    const dialog = await screen.findByRole("dialog", { name: "按时间过滤扫描" });
    const user = userEvent.setup();
    await user.click(within(dialog).getByRole("combobox", { name: "过滤依据" }));
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["拍摄时间", "文件创建时间", "文件修改时间"]);
    await user.click(screen.getByRole("option", { name: "拍摄时间" }));
    fireEvent.change(within(dialog).getByLabelText("从"), { target: { value: "2026-11-01" } });
    fireEvent.change(within(dialog).getByLabelText("到"), { target: { value: "2026-11-29" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "扫描" }));
    const status = await screen.findByRole("group", { name: "扫描过滤" });
    expect(status).toHaveTextContent("扫描过滤：拍摄时间 2026-11-01 至 2026-11-29");
    expect(within(status).getByRole("button", { name: "修改" })).toBeEnabled();
    expect(within(status).getByRole("button", { name: "清除并扫描全部" })).toBeEnabled();
  });
});
