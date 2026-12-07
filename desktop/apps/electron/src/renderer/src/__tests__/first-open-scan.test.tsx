import { afterEach, expect, it, vi } from "vitest";
import { App } from "@/App";
import { FirstOpenScanDialog } from "@/components/FirstOpenScanDialog";
import { settings, updateSettings } from "@/lib/settings";
import type { FolderBrowser, FolderInspection, SpeciesList } from "@/model/browse";
import { act, chooseOption, fireEvent, render, screen, waitFor, within } from "@/test-utils";
import userEvent from "@testing-library/user-event";
import { recentDays, scanTimeFilter } from "../../../shared/scanFilter";

const info: FolderInspection = {
  canonicalPath: "/birds", isFirstOpen: true, isNetworkFolder: false,
  confirmedRegion: null, speciesReady: true, qualityReady: true,
};
const species: SpeciesList = {
  region: "Singapore", regionId: "singapore", regions: [{ id: "singapore", name: "Singapore" }], species: [],
};
const original = window.still;
afterEach(() => { window.still = original; });

function setup(inspection = info) {
  const inspectFolder = vi.fn(async () => inspection);
  const scanFolder = vi.fn<FolderBrowser["scanFolder"]>().mockResolvedValue({ photos: [], birds: [], reviewWarning: null });
  const browser: FolderBrowser = {
    startupFolder: async () => null, pickFolder: async () => "/birds", scanFolder, inspectFolder,
    thumbnail: async () => ({ jpegBase64: "", width: 1, height: 1 }), speciesList: async () => species,
  };
  render(<App browser={browser} />);
  const open = () => fireEvent.click(screen.getByRole("button", { name: "Choose folder" }));
  return { open, inspectFolder, scanFolder };
}

it("asks before opening, cancels without history, and scans without analysis when requested", async () => {
  const { open, scanFolder } = setup();
  open();
  await screen.findByRole("dialog", { name: "Scan this folder" });
  expect(screen.queryByText(/Network folder detected/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(settings().recentFolders).not.toContain("/birds");
  expect(scanFolder).not.toHaveBeenCalled();
  open();
  fireEvent.click(await screen.findByRole("button", { name: "Scan only" }));
  await waitFor(() => expect(settings().recentFolders).toContain("/birds"));
  expect(scanFolder.mock.calls).toEqual([["/birds", expect.any(Function)]]);
});

it("leaves the time filter off, and with it on scans only the files between the chosen days", async () => {
  const { open, scanFolder } = setup();
  open();
  const dialog = await screen.findByRole("dialog", { name: "Scan this folder" });
  // Off until asked for: opening a folder the usual way is unchanged.
  const toggle = within(dialog).getByRole("checkbox", { name: /Filter by time/ });
  expect(toggle).not.toBeChecked();
  expect(dialog).toHaveTextContent("Off: everything is scanned");
  expect(within(dialog).queryByLabelText("From")).toBeNull();
  fireEvent.click(toggle);
  // Switched on with no day chosen, neither kind of scan can start.
  expect(screen.getByRole("button", { name: "Scan only" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Scan with smart recognition" })).toBeDisabled();
  expect(dialog).toHaveTextContent("Choose a start date, an end date, or both.");

  const user = userEvent.setup();
  await user.click(within(dialog).getByRole("combobox", { name: "Filter by" }));
  expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Capture date", "File creation date", "File modification date"]);
  await user.click(screen.getByRole("option", { name: "File modification date" }));
  expect(dialog).toHaveTextContent("Files modified outside these dates are not opened.");
  fireEvent.change(within(dialog).getByLabelText("From"), { target: { value: "2024-05-01" } });
  expect(screen.getByRole("button", { name: "Scan only" })).toBeEnabled();
  fireEvent.change(within(dialog).getByLabelText("To"), { target: { value: "2024-05-02" } });
  fireEvent.click(screen.getByRole("button", { name: "Scan only" }));
  await waitFor(() => expect(scanFolder).toHaveBeenCalledTimes(1));
  const filter = scanTimeFilter("modified", "2024-05-01", "2024-05-02");
  expect(scanFolder.mock.calls[0]).toEqual(["/birds", expect.any(Function), undefined, filter]);
  // The window then says what it is showing.
  expect(await screen.findByRole("group", { name: "Scan filter" })).toHaveTextContent("Scan filter: File modification date, 2024-05-01 to 2024-05-02");
});

it("combines the time filter with smart recognition, and ignores it once switched off again", async () => {
  const { open, scanFolder } = setup({ ...info, speciesReady: false });
  open();
  let dialog = await screen.findByRole("dialog", { name: "Scan this folder" });
  fireEvent.click(within(dialog).getByRole("checkbox", { name: /Filter by time/ }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Last 7 days" }));
  const week = recentDays(7);
  expect(within(dialog).getByLabelText("From")).toHaveValue(week.from);
  expect(within(dialog).getByLabelText("To")).toHaveValue(week.to);
  expect(dialog).toHaveTextContent("Each photo's header is read to find when it was taken.");
  fireEvent.click(screen.getByRole("button", { name: "Scan with smart recognition" }));
  await waitFor(() => expect(scanFolder).toHaveBeenCalledTimes(1));
  expect(scanFolder.mock.calls[0]).toEqual(["/birds", expect.any(Function), { analysisMode: "best" }, scanTimeFilter("captured", week.from, week.to)]);
  await screen.findByRole("group", { name: "Scan filter" });

  // Days typed and then switched off are not a filter. The folder is new again in this test double.
  fireEvent.keyDown(window, { key: "o", ctrlKey: true });
  dialog = await screen.findByRole("dialog", { name: "Scan this folder" });
  const toggle = within(dialog).getByRole("checkbox", { name: /Filter by time/ });
  expect(toggle).not.toBeChecked();
  fireEvent.click(toggle);
  fireEvent.change(within(dialog).getByLabelText("From"), { target: { value: "2024-05-01" } });
  fireEvent.click(toggle);
  fireEvent.click(screen.getByRole("button", { name: "Scan with smart recognition" }));
  await waitFor(() => expect(scanFolder).toHaveBeenCalledTimes(2));
  expect(scanFolder.mock.calls[1]).toEqual(["/birds", expect.any(Function), { analysisMode: "best" }]);
  await waitFor(() => expect(screen.queryByRole("group", { name: "Scan filter" })).toBeNull());
});

it.each([{ ...info, isFirstOpen: false }, { ...info, qualityReady: false, speciesReady: false }])(
  "opens directly for a known folder or unavailable models", async inspection => {
    const { open, scanFolder } = setup(inspection);
    open();
    await waitFor(() => expect(scanFolder).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog", { name: "Scan this folder" })).toBeNull();
  }
);

it("recommends analysis on network shares and runs quality-only with just a detector", async () => {
  const { open, scanFolder } = setup({ ...info, isNetworkFolder: true, speciesReady: false });
  scanFolder.mockResolvedValue({ photos: [], reviewWarning: null, analysisSummary: { mode: "best", analyzed: 1, skipped: 2, failed: 3 } });
  open();
  await screen.findByText(/Network folder detected/);
  expect(screen.getByRole("combobox", { name: "Analysis mode" })).toBeDisabled();
  expect(screen.queryByRole("combobox", { name: "Region" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Scan with smart recognition" }));
  expect(scanFolder).toHaveBeenCalledWith("/birds", expect.any(Function), { analysisMode: "best" });
  await screen.findByText(/Analyzed 1 photo\. Skipped 2\. Failed 3\. Recommended shots: 0/);
});

it("preselects the default region, switches modes and retries a failed download before scanning", async () => {
  updateSettings({ defaultFolderRegion: "thailand" });
  const installRegion = vi.fn<(region: string) => Promise<void>>().mockRejectedValueOnce(new Error("Download failed"));
  window.still = { installRegion } as unknown as NonNullable<typeof window.still>;
  const onScan = vi.fn();
  render(<FirstOpenScanDialog info={info} species={species} onScan={onScan} onClose={vi.fn()} />);
  expect(screen.getByRole("combobox", { name: "Region" })).toHaveTextContent("Southeast Asia · Download");
  expect(screen.getByRole("combobox", { name: "Country" })).toHaveTextContent("Thailand");
  expect(screen.getByRole("combobox", { name: "Analysis mode" })).toHaveTextContent("Identify bird species and find best shots");
  await chooseOption("Analysis mode", "Find best shots");
  expect(screen.queryByRole("combobox", { name: "Region" })).toBeNull();
  await chooseOption("Analysis mode", "Identify birds");
  await chooseOption("Country", "Vietnam");
  fireEvent.click(screen.getByRole("button", { name: "Scan with smart recognition" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Download failed");
  expect(onScan).not.toHaveBeenCalled();
  let finish!: () => void;
  installRegion.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  fireEvent.click(screen.getByRole("button", { name: "Scan with smart recognition" }));
  expect(screen.getByRole("button", { name: "Downloading…" })).toBeDisabled();
  await act(async () => finish());
  expect(onScan).toHaveBeenCalledWith({ analysisMode: "identify", region: "vietnam" });
  // The country is saved; the download is the pack that lists it.
  expect(installRegion.mock.calls).toEqual([["southeast-asia"], ["southeast-asia"]]);
});

it("ignores an inspection that finishes after a later open", async () => {
  const { open, inspectFolder, scanFolder } = setup({ ...info, isFirstOpen: false });
  let finish!: (result: FolderInspection) => void;
  inspectFolder.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  open();
  await waitFor(() => expect(inspectFolder).toHaveBeenCalledTimes(1));
  open();
  await waitFor(() => expect(scanFolder).toHaveBeenCalledOnce());
  await act(async () => finish(info));
  expect(screen.queryByRole("dialog", { name: "Scan this folder" })).toBeNull();
});
