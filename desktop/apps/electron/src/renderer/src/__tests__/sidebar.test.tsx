import userEvent from "@testing-library/user-event";
import { render, screen, within } from "@/test-utils";
import { expect, it, vi } from "vitest";
import { Sidebar } from "@/components/Sidebar";
import type { LibraryCounts } from "@/model/libraryView";
import { updateSettings } from "@/lib/settings";

const counts: LibraryCounts = {
  all: 3,
  favorites: 1,
  birdsDetected: 0,
  noBird: 0,
  trash: 0,
  videos: 0,
  best: 1,
  recommendedDelete: 0,
  bursts: 1,
  ratings: [0, 0, 0, 0, 0, 0],
  codes: {},
  // Enough species to push the old bottom-of-list button out of view.
  species: Array.from({ length: 30 }, (_, index) => ({ label: `Bird ${index}`, count: 1 })),
};

function sidebar(overrides: Partial<Parameters<typeof Sidebar>[0]> = {}) {
  const actions = {
    onChooseFolder: vi.fn(),
    onHome: vi.fn(),
    onImportPhotos: vi.fn(),
    onReload: vi.fn(),
    onFindBestShots: vi.fn(),
    onIdentifyBirds: vi.fn(),
    onAnalyzeBoth: vi.fn(),
    onStopIdentifying: vi.fn(),
    onConnectServer: vi.fn(),
    onConnectMobile: vi.fn(),
    onStopPickingFrames: vi.fn(),
  };
  render(
    <Sidebar
      libraryKey="/qa"
      hasLibrary
      busy={false}
      identifying={false}
      identifyProgress={null}
      canChooseFolder
      canReload
      canFindBestShots
      counts={counts}
      view={{ kind: "all" }}
      onView={() => {}}
      {...actions}
      {...overrides}
    />,
  );
  return actions;
}

it("keeps the folder, reload and Smart recognition above the scrolling albums", async () => {
  const user = userEvent.setup();
  const actions = sidebar();
  const albums = screen.getByRole("button", { name: "All photos" }).closest(".overflow-y-auto");
  expect(albums).not.toBeNull();
  const phone = screen.getByRole("button", { name: "Connect phone (Coming soon)" });
  expect(albums).not.toContainElement(phone);
  expect(phone).toBeDisabled();
  await user.click(phone);
  expect(actions.onConnectMobile).not.toHaveBeenCalled();

  for (const name of ["Change folder", "Reload", "Smart recognition"]) {
    const button = screen.getByRole("button", { name });
    expect(albums).not.toContainElement(button);
    await user.click(button);
    if (name === "Change folder") await user.click(await screen.findByRole("menuitem", { name: "Choose another folder…" }));
  }
  expect(actions.onChooseFolder).toHaveBeenCalledOnce();
  expect(actions.onReload).toHaveBeenCalledOnce();
  // Opening the menu starts nothing; each choice starts its own pass.
  expect(actions.onFindBestShots).not.toHaveBeenCalled();
  const menu = await screen.findByRole("menu");
  expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Find best shots", "Bird identification", "Both"]);
  await user.click(within(menu).getByRole("menuitem", { name: "Bird identification" }));
  expect(actions.onIdentifyBirds).toHaveBeenCalledOnce();
  expect(actions.onFindBestShots).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Smart recognition" }));
  await user.click(await screen.findByRole("menuitem", { name: "Find best shots" }));
  expect(actions.onFindBestShots).toHaveBeenCalledOnce();
  await user.click(screen.getByRole("button", { name: "Smart recognition" }));
  await user.keyboard("{End}{Enter}");
  expect(actions.onAnalyzeBoth).toHaveBeenCalledOnce();
  // Comparing burst frames starts from the Bursts view only.
  expect(screen.queryByRole("button", { name: "Pick best frames" })).toBeNull();
});

it("gathers folder selection, Photos and server connection in the same menu", async () => {
  const user = userEvent.setup();
  const actions = sidebar();
  expect(screen.queryByText("Connect to server…")).toBeNull();
  expect(screen.queryByRole("button", { name: "More photo sources" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Change folder" }));
  const menu = await screen.findByRole("menu");
  expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    "Choose another folder…",
    "Import copies from Photos…",
    "Connect to server…",
  ]);
  await user.click(within(menu).getByRole("menuitem", { name: "Connect to server…" }));
  expect(actions.onConnectServer).toHaveBeenCalledOnce();
  expect(actions.onImportPhotos).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Change folder" }));
  await user.click(await screen.findByRole("menuitem", { name: "Import copies from Photos…" }));
  expect(actions.onImportPhotos).toHaveBeenCalledOnce();
});

it("offers recent folders in order, excludes the current folder and keeps the picker available", async () => {
  const user = userEvent.setup();
  const onOpenRecent = vi.fn();
  updateSettings({ recentFolders: ["/qa", "/trips/Birds", "C:\\Photos\\Birds"] });
  const actions = sidebar({ onOpenRecent });
  await user.click(screen.getByRole("button", { name: "Change folder" }));
  const menu = await screen.findByRole("menu");
  const items = within(menu).getAllByRole("menuitem");
  expect(items.slice(0, 2).map((item) => item.title)).toEqual(["/trips/Birds", "C:\\Photos\\Birds"]);
  expect(actions.onChooseFolder).not.toHaveBeenCalled();
  await user.click(items[1]);
  expect(onOpenRecent).toHaveBeenCalledWith("C:\\Photos\\Birds");
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();

  screen.getByRole("button", { name: "Change folder" }).focus();
  await user.keyboard("{Enter}");
  await user.click(await screen.findByRole("menuitem", { name: "Choose another folder…" }));
  expect(actions.onChooseFolder).toHaveBeenCalledOnce();
});

it("offers the picker with no other history and dismisses without switching", async () => {
  const user = userEvent.setup();
  updateSettings({ recentFolders: ["/qa"] });
  const onOpenRecent = vi.fn();
  sidebar({ onOpenRecent });
  await user.click(screen.getByRole("button", { name: "Change folder" }));
  expect(screen.getByText("No other recent folders.")).toBeInTheDocument();
  expect(screen.getAllByRole("menuitem")).toHaveLength(3);
  await user.keyboard("{Escape}");
  expect(onOpenRecent).not.toHaveBeenCalled();
});

it("offers all sources before a library is opened", async () => {
  const user = userEvent.setup();
  const onOpenRecent = vi.fn();
  const actions = sidebar({ hasLibrary: false, libraryKey: null, onOpenRecent });
  await user.click(screen.getByRole("button", { name: "Choose folder" }));
  expect(actions.onChooseFolder).not.toHaveBeenCalled();
  expect(screen.getByRole("menuitem", { name: "Import copies from Photos…" })).toBeInTheDocument();
  expect(screen.getByRole("menuitem", { name: "Connect to server…" })).toBeInTheDocument();
  await user.click(screen.getByRole("menuitem", { name: "Choose folder" }));
  expect(actions.onChooseFolder).toHaveBeenCalledOnce();
});

it("disables the sources while a folder is busy and can stop a burst comparison", async () => {
  const user = userEvent.setup();
  const onOpenRecent = vi.fn();
  const actions = sidebar({ canChooseFolder: false, onOpenRecent, pickingFrames: true, pickProgress: { done: 2, total: 9 } });
  const changeFolder = screen.getByRole("button", { name: "Change folder" });
  expect(changeFolder).toBeDisabled();
  await user.click(changeFolder);
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  expect(onOpenRecent).not.toHaveBeenCalled();
  expect(screen.getByText("Compared 2 of 9 frames…")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Stop comparing frames" }));
  expect(actions.onStopPickingFrames).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: "Back to home" })).toBeDisabled();
});

it("turns Smart recognition into a stop button while a pass runs", async () => {
  const user = userEvent.setup();
  const actions = sidebar({ identifying: true, identifyProgress: { done: 1, total: 4 } });
  expect(screen.queryByRole("button", { name: "Smart recognition" })).toBeNull();
  expect(screen.getByText("Checked 1 of 4 photos…")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Stop" }));
  expect(actions.onStopIdentifying).toHaveBeenCalledOnce();
  expect(actions.onFindBestShots).not.toHaveBeenCalled();
  expect(actions.onIdentifyBirds).not.toHaveBeenCalled();
});
