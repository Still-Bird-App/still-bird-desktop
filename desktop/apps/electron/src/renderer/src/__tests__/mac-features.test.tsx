import { act, chooseSmartRecognition, fireEvent, render, screen, waitFor, within } from "@/test-utils";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import { MobileSharingDialog } from "@/components/MobileSharingDialog";
import { SettingsDialog } from "@/components/SettingsDialog";
import { speciesOptions } from "@/components/SpeciesPicker";
import { ZoomableImage, offsetAfterZoom, zoomAfterWheel } from "@/components/ZoomableImage";
import { settings, updateSettings } from "@/lib/settings";
import { setLanguage, t } from "@/lib/i18n";
import { electronText } from "@/lib/zh-Hans.electron";
import type { BirdInsight, FolderBrowser, PhotoDetails, ScannedPhoto, SpeciesList } from "@/model/browse";
import { fittedCrop, outputSize, resizeCrop, rotateCropClockwise, moveCrop } from "@/model/crop";
import { detailLines, SHARE_STYLES, shareLayout, websiteQr } from "@/model/shareCard";

// jsdom has no layout, so render every row the virtual grid would.
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    scrollToIndex() {},
    getTotalSize: () => count * 268,
    getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, key: index, start: index * 268 })),
  }),
}));

function photo(name: string, extra: Partial<ScannedPhoto> = {}): ScannedPhoto {
  return {
    name,
    relativePath: name,
    path: `/pics/${name}`,
    bytes: 1000,
    modifiedUnixMs: Date.UTC(2024, 4, 1),
    extension: name.split(".").pop() ?? "jpg",
    width: 6000,
    height: 4000,
    capturedAt: null,
    rating: 0,
    mark: "none",
    camera: "Canon EOS R5",
    lens: "RF100-500mm",
    media: "photo",
    ...extra,
  };
}

const burstPhotos = [
  photo("IMG_1.JPG", { capturedAt: "2024-05-01T07:00:00.10" }),
  photo("IMG_2.JPG", { capturedAt: "2024-05-01T07:00:00.40" }),
  photo("IMG_3.JPG", { capturedAt: "2024-05-01T07:00:00.80" }),
  photo("solo.JPG", { capturedAt: "2024-06-02T09:00:00" }),
];

const heron: BirdInsight = {
  path: "/pics/solo.JPG",
  label: "Little Egret",
  level: "species",
  confidence: 0.7,
  detectorScore: 0.9,
  qualityScore: null,
  focusScore: null,
  exposureScore: null,
  subjectSizeScore: null,
  recommended: false,
  speciesCode: "litegr",
  scientificName: "Egretta garzetta",
  candidates: [
    { code: "litegr", label: "Little Egret", scientificName: "Egretta garzetta", probability: 0.7 },
    { code: "greegr", label: "Great Egret", scientificName: "Ardea alba", probability: 0.2 },
  ],
  birdBox: [0.25, 0.25, 0.5, 0.5],
};

const speciesList: SpeciesList = {
  regionId: "singapore",
  region: "Singapore",
  regions: [
    { id: "southeast-asia", name: "Southeast Asia" },
    { id: "malaysia", name: "Malaysia", pack: "southeast-asia" },
    { id: "singapore", name: "Singapore", pack: "southeast-asia" },
  ],
  species: [
    { code: "litegr", commonName: "Little Egret", scientificName: "Egretta garzetta", chineseName: "小白鹭" },
    { code: "greegr", commonName: "Great Egret", scientificName: "Ardea alba", chineseName: "大白鹭" },
    { code: "grehe1", commonName: "Grey Heron", scientificName: "Ardea cinerea", chineseName: "苍鹭" },
  ],
};

function browserWith(overrides: Partial<FolderBrowser> = {}, photos = burstPhotos, birds: BirdInsight[] = []): FolderBrowser {
  return {
    startupFolder: async () => "/pics",
    pickFolder: async () => null,
    scanFolder: async () => ({ photos, reviewWarning: null, birds }),
    thumbnail: async () => ({ jpegBase64: "QUFB", width: 4, height: 2 }),
    preview: async () => ({ jpegBase64: "QUJD", width: 1600, height: 900 }),
    saveReview: async () => {},
    speciesList: async () => speciesList,
    ...overrides,
  };
}

const gridCount = () => Number(screen.getByRole("grid").getAttribute("data-photo-count"));

describe("bird regions", () => {
  it("offers installed regions and translates their names", async () => {
    render(<SettingsDialog open species={speciesList}
      onClose={() => {}} />);
    await userEvent.click(screen.getByRole("combobox", { name: "Default folder region" }));
    expect(screen.getAllByRole("option").map((option) => option.textContent))
      .toEqual(["System default", "Southeast Asia"]);
    expect(screen.queryByRole("option", { name: "Sichuan, China" })).toBeNull();
    await userEvent.click(screen.getByRole("option", { name: "Southeast Asia" }));
    expect(settings().defaultFolderRegion).toBe("southeast-asia");
    act(() => setLanguage("zh-Hans"));
    await userEvent.click(screen.getByRole("combobox", { name: "默认文件夹地区" }));
    expect(screen.getByRole("option", { name: "东南亚" })).toBeInTheDocument();
  });

  it("shows a country saved as the default by an earlier version as its pack", async () => {
    updateSettings({ defaultFolderRegion: "malaysia" });
    render(<SettingsDialog open species={speciesList} onClose={() => {}} />);
    expect(screen.getByRole("combobox", { name: "Default folder region" })).toHaveTextContent("Southeast Asia");
    expect(settings().defaultFolderRegion).toBe("malaysia");
  });
});

describe("bursts", () => {
  it("opens a matching non-cover frame and restores collapsed browsing after clearing search", async () => {
    const target = photo("DSC01093.JPG", { capturedAt: burstPhotos[1].capturedAt });
    const preview = vi.fn(async (_path: string) => ({ jpegBase64: "QUJD", width: 1600, height: 900 }));
    render(<App browser={browserWith({ preview }, [burstPhotos[0], target, burstPhotos[3]])} />);
    await waitFor(() => expect(gridCount()).toBe(3));
    const collapse = screen.getByRole("button", { name: "Collapse bursts" });
    fireEvent.click(collapse);
    expect(gridCount()).toBe(2);
    const grid = () => within(screen.getByRole("grid"));
    expect(grid().queryByText(target.name)).toBeNull();
    const search = screen.getByLabelText("Search photos");
    fireEvent.change(search, { target: { value: "DSC01093" } });
    expect(gridCount()).toBe(1);
    fireEvent.doubleClick(grid().getByText(target.name));
    await screen.findByRole("dialog", { name: "Photo preview" });
    expect(preview.mock.calls[0]?.[0]).toBe(target.path);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    fireEvent.change(search, { target: { value: "missing" } });
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(search).toHaveValue("");
    expect(collapse).toHaveAttribute("aria-pressed", "true");
    expect(gridCount()).toBe(2);
    expect(grid().queryByText(target.name)).toBeNull();
  });

  it("keeps mixed-species frames together and restores gallery grouping after opening a burst", async () => {
    render(<App browser={browserWith({}, burstPhotos, [{ ...heron, path: burstPhotos[1].path }])} />);
    await waitFor(() => expect(gridCount()).toBe(4));
    await userEvent.click(screen.getByRole("combobox", { name: "Group photos" }));
    await userEvent.click(screen.getByRole("option", { name: "Group by species" }));
    const speciesHeading = () => screen.getByRole("heading", { name: "Little Egret · 1 photo" });
    expect(speciesHeading()).toBeInTheDocument();
    const sidebar = within(screen.getByTestId("sidebar"));
    fireEvent.click(sidebar.getByRole("button", { name: "Bursts" }));
    expect(screen.getByRole("heading", { name: "IMG_1.JPG · 3 photos" })).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "Show the 3 frames of this burst" })[0]);
    expect(gridCount()).toBe(3);
    expect(screen.queryByRole("button", { name: "Show the 3 frames of this burst" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Collapse bursts" })).toBeNull();
    fireEvent.click(sidebar.getByRole("button", { name: "All photos" }));
    expect(speciesHeading()).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Group photos" })).toHaveTextContent("Group by species");
  });

  it("updates burst counts and covers after deleting frames, and restores them on Undo", async () => {
    const scanFolder = vi.fn(async () => ({ photos: burstPhotos, reviewWarning: null }));
    render(<App browser={browserWith({
      scanFolder,
      planTrash: async (files) => ({ trashLabel: "Trash", local: files, permanent: [] }),
      commitTrash: async (files) => ({
        moved: files.map((file) => ({ path: file.path, trashPath: `/.Trash/${file.path}` })),
        deleted: [], missing: [], failures: [],
      }),
      restoreTrash: async (entries) => ({ restored: entries.map((entry) => entry.path), failures: [] }),
    })} />);
    await waitFor(() => expect(gridCount()).toBe(4));
    fireEvent.click(screen.getByRole("button", { name: "Collapse bursts" }));
    fireEvent.click(screen.getByRole("button", { name: "Show the 3 frames of this burst" }));
    await waitFor(() => expect(gridCount()).toBe(3));

    for (const [index, remaining] of [[1, 2], [2, 1], [3, 0]]) {
      fireEvent.click(screen.getByRole("button", { name: `Mark IMG_${index}.JPG for Trash` }));
      // Marking alone must not change the count.
      expect(gridCount()).toBe(remaining + 1);
      fireEvent.click(screen.getByRole("button", { name: "Move marked to Trash" }));
      await screen.findByRole("alertdialog", { name: "Move 1 photo to Trash?" });
      fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
      if (remaining > 0) {
        await waitFor(() => expect(gridCount()).toBe(remaining));
        // The original cover/id was deleted; both the open group and collapsed card stay usable.
        fireEvent.click(within(screen.getByTestId("sidebar")).getByRole("button", { name: "All photos" }));
        expect(gridCount()).toBe(2);
        const badge = screen.getByRole("button", { name: new RegExp(`Show the ${remaining} frames? of this burst`) });
        expect(badge).toHaveTextContent(`Burst · ${remaining}`);
        fireEvent.click(badge);
      } else {
        expect(screen.queryByRole("grid")).not.toBeInTheDocument();
        expect(screen.getByText("No photos in this view.")).toBeInTheDocument();
      }
    }
    expect(within(screen.getByTestId("sidebar")).getByRole("button", { name: "Bursts" })).toHaveTextContent("0");
    for (const remaining of [1, 2, 3]) {
      // Each move has a separate preceding Trash-mark edit in the undo stack.
      if (remaining > 1) fireEvent.click(screen.getByRole("button", { name: "Undo" }));
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
      await waitFor(() => expect(gridCount()).toBe(remaining));
    }
    expect(scanFolder).toHaveBeenCalledTimes(1);
  });

  it.each(["deleted", "missing"] as const)("excludes %s frames but keeps failed deletions in the burst count", async (outcome) => {
    render(<App browser={browserWith({
      planTrash: async (files) => ({ trashLabel: "Trash", local: files, permanent: [] }),
      commitTrash: async () => ({ moved: [], deleted: [], missing: [], [outcome]: ["/pics/IMG_2.JPG"], failures: ["IMG_3.JPG could not be removed"] }),
    })} />);
    await waitFor(() => expect(gridCount()).toBe(4));
    for (const index of [2, 3]) fireEvent.click(screen.getByRole("button", { name: `Mark IMG_${index}.JPG for Trash` }));
    fireEvent.click(screen.getByRole("button", { name: "Move marked to Trash" }));
    await screen.findByRole("alertdialog", { name: "Move 2 photos to Trash?" });
    fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
    await waitFor(() => expect(gridCount()).toBe(3));
    expect(screen.getAllByRole("button", { name: "Show the 2 frames of this burst" })).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Unmark IMG_3.JPG for Trash" })).toBeInTheDocument();
  });

  it("groups frames, collapses them to one card, and picks the best frame", async () => {
    const measured: Record<string, { score: number; focusScore: number; exposureScore: number }> = {
      "/pics/IMG_1.JPG": { score: 50, focusScore: 40, exposureScore: 80 },
      "/pics/IMG_2.JPG": { score: 90, focusScore: 95, exposureScore: 80 },
      "/pics/IMG_3.JPG": { score: 60, focusScore: 55, exposureScore: 80 },
    };
    const measurePhoto = vi.fn(async (path: string) => measured[path]);
    const saved: Array<{ path: string; mark: string }> = [];
    render(
      <App
        browser={browserWith({
          measurePhoto,
          saveReview: async (path, _rating, mark) => {
            saved.push({ path, mark });
          },
        })}
      />,
    );
    await waitFor(() => expect(gridCount()).toBe(4));
    const sidebar = screen.getByTestId("sidebar");
    expect(within(sidebar).getByRole("button", { name: "Bursts" })).toHaveTextContent("1");

    fireEvent.click(screen.getByRole("button", { name: "Collapse bursts" }));
    await waitFor(() => expect(gridCount()).toBe(2));
    expect(screen.getByRole("button", { name: "Show the 3 frames of this burst" })).toHaveTextContent("Burst · 3");
    fireEvent.click(screen.getByRole("button", { name: "Collapse bursts" }));
    await waitFor(() => expect(gridCount()).toBe(4));

    fireEvent.click(within(sidebar).getByRole("button", { name: "Bursts" }));
    await waitFor(() => expect(gridCount()).toBe(3));
    fireEvent.click(screen.getAllByRole("button", { name: "Pick best frames" })[0]);
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Compared the frames of 1 burst."));
    expect(measurePhoto).toHaveBeenCalledTimes(3);
    expect(screen.getAllByText("Best in burst")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Mark others for Trash" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Marked 2 frames for Trash."));
    await waitFor(() =>
      expect(saved).toEqual([
        { path: "/pics/IMG_1.JPG", mark: "trash" },
        { path: "/pics/IMG_3.JPG", mark: "trash" },
      ]),
    );
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Cleared 2 Trash marks."));
    await waitFor(() => expect(saved.slice(2).map((item) => item.mark)).toEqual(["none", "none"]));
  });
});

describe("dates", () => {
  it("lists date albums and filters the grid to one day", async () => {
    render(<App browser={browserWith()} />);
    await waitFor(() => expect(gridCount()).toBe(4));
    const sidebar = screen.getByTestId("sidebar");
    fireEvent.click(within(sidebar).getByRole("button", { name: "Dates" }));
    const day = within(sidebar).getByRole("button", { name: /Jun 2, 2024/ });
    fireEvent.click(day);
    await waitFor(() => expect(gridCount()).toBe(1));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Jun 2, 2024");
  });
});

describe("species picker", () => {
  it("lists the model's matches first and saves a chosen species", async () => {
    const selectSpecies = vi.fn(async (path: string, code: string) => ({
      ...heron,
      path,
      label: "Grey Heron",
      speciesCode: code,
      scientificName: "Ardea cinerea",
      confidence: 0,
      manual: true,
    }));
    render(<App browser={browserWith({ selectSpecies, photoDetails: async () => { throw new Error("none"); } }, [photo("solo.JPG")], [heron])} />);
    await waitFor(() => expect(gridCount()).toBe(1));
    fireEvent.click(screen.getByRole("gridcell"));
    const inspector = await screen.findByRole("complementary", { name: "Bird details" });
    fireEvent.click(within(inspector).getByRole("button", { name: "Choose bird species…" }));
    const dialog = await screen.findByRole("dialog");
    const options = within(dialog).getAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual([
      expect.stringContaining("Little Egret"),
      expect.stringContaining("Great Egret"),
      expect.stringContaining("Grey Heron"),
    ]);
    fireEvent.change(within(dialog).getByRole("searchbox", { name: "Search species" }), { target: { value: "苍鹭" } });
    expect(within(dialog).getAllByRole("option")).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole("option", { name: /Grey Heron/ }));
    await waitFor(() => expect(selectSpecies).toHaveBeenCalledWith("/pics/solo.JPG", "grehe1"));
    await waitFor(() => expect(within(inspector).getByText("Chosen by you")).toBeInTheDocument());
    expect(within(inspector).getByRole("button", { name: "Change species…" })).toBeInTheDocument();
  });

  it("orders options and searches every name", () => {
    const options = speciesOptions(speciesList, heron, "");
    expect(options.recommended.map((entry) => entry.code)).toEqual(["litegr", "greegr"]);
    expect(options.others.map((entry) => entry.code)).toEqual(["grehe1"]);
    expect(speciesOptions(speciesList, heron, "cinerea").others.map((entry) => entry.code)).toEqual(["grehe1"]);
    expect(speciesOptions(speciesList, undefined, "白鹭").others.map((entry) => entry.code)).toEqual(["greegr", "litegr"]);
  });
});

describe("comparison", () => {
  it("shows the selected photos side by side", async () => {
    render(<App browser={browserWith()} />);
    await waitFor(() => expect(gridCount()).toBe(4));
    fireEvent.click(screen.getByRole("button", { name: "Select IMG_1.JPG" }));
    fireEvent.click(screen.getByRole("button", { name: "Select solo.JPG" }));
    fireEvent.click(screen.getByRole("button", { name: "Compare 2" }));
    const dialog = await screen.findByRole("dialog", { name: "Compare items" });
    expect(within(dialog).getByRole("article", { name: "IMG_1.JPG" })).toBeInTheDocument();
    expect(within(dialog).getByRole("article", { name: "solo.JPG" })).toBeInTheDocument();
    // Two is the minimum, so neither can be hidden.
    expect(within(dialog).queryByRole("button", { name: /Hide .* from comparison/ })).toBeNull();
  });
});

describe("organizing by date", () => {
  it("moves files into day folders after confirmation, and undo moves them back", async () => {
    let scans = 0;
    const organizeByDate = vi.fn(async (files: Array<{ path: string; day: string; bytes: number; modifiedUnixMs: number }>) => ({
      moved: files.map((file) => ({ from: file.path, to: `/pics/${file.day}/${file.path.split("/").pop()}`, bytes: file.bytes, modifiedUnixMs: file.modifiedUnixMs })),
      failures: [],
      createdFolders: ["/pics/2024-05-01", "/pics/2024-06-02"],
    }));
    const restoreOrganize = vi.fn(async (moved: Array<{ from: string; to: string; bytes: number; modifiedUnixMs: number }>) => ({ moved, failures: [], createdFolders: [] }));
    render(
      <App
        browser={browserWith({
          scanFolder: async () => {
            scans += 1;
            return { photos: burstPhotos, reviewWarning: null };
          },
          organizeByDate,
          restoreOrganize,
        })}
      />,
    );
    await waitFor(() => expect(gridCount()).toBe(4));
    fireEvent.click(within(screen.getByTestId("sidebar")).getByRole("button", { name: "Organize by date…" }));
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm).toHaveTextContent("Organize 4 files by date?");
    expect(confirm).toHaveTextContent("2 folders");
    fireEvent.click(within(confirm).getByRole("button", { name: "Organize" }));
    await waitFor(() => expect(organizeByDate).toHaveBeenCalled());
    expect(organizeByDate.mock.calls[0][0].map((file) => file.day)).toEqual(["2024-05-01", "2024-05-01", "2024-05-01", "2024-06-02"]);
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Moved 4 files into date folders."));
    expect(scans).toBe(2);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(restoreOrganize).toHaveBeenCalledWith(expect.any(Array), ["/pics/2024-05-01", "/pics/2024-06-02"]));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Moved 4 files back to their original folders."));
  });
});

describe("organizing by taxonomy", () => {
  it("moves identified birds into nested folders down to the chosen level, and undo moves them back", async () => {
    const organizeIntoFolders = vi.fn(async (files: Array<{ path: string; folder: string[]; bytes: number; modifiedUnixMs: number }>) => ({
      moved: files.map((file) => ({ from: file.path, to: `/pics/${file.folder.join("/")}/${file.path.split("/").pop()}`, bytes: file.bytes, modifiedUnixMs: file.modifiedUnixMs })),
      failures: [],
      createdFolders: ["/pics/Pelecaniformes", "/pics/Pelecaniformes/Herons, Egrets, and Bitterns"],
    }));
    const restoreOrganize = vi.fn(async (moved: Array<{ from: string; to: string; bytes: number; modifiedUnixMs: number }>) => ({ moved, failures: [], createdFolders: [] }));
    const egret = (path: string): BirdInsight => ({ ...heron, path, speciesCode: "litegr", scientificName: "Egretta garzetta" });
    render(<App browser={browserWith({ organizeIntoFolders, restoreOrganize }, burstPhotos, [egret("/pics/IMG_1.JPG"), egret("/pics/solo.JPG")])} />);
    await waitFor(() => expect(gridCount()).toBe(4));
    fireEvent.click(within(screen.getByTestId("sidebar")).getByRole("button", { name: "Organize by taxonomy…" }));
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm).toHaveTextContent("Organize 2 files by taxonomy?");
    expect(within(confirm).getByTestId("organize-taxonomy-example")).toHaveTextContent("PelecaniformesHerons, Egrets, and BitternsEgrettaLittle Egret");
    expect(confirm).toHaveTextContent("2 files without an identified bird stay where they are.");
    fireEvent.click(within(confirm).getByRole("radio", { name: "Family" }));
    expect(within(confirm).getByTestId("organize-taxonomy-example")).toHaveTextContent(/^For examplePelecaniformesHerons, Egrets, and Bitterns$/);
    fireEvent.click(within(confirm).getByRole("button", { name: "Organize" }));
    await waitFor(() => expect(organizeIntoFolders).toHaveBeenCalled());
    expect(organizeIntoFolders.mock.calls[0][0].map((file) => [file.path, file.folder])).toEqual([
      ["/pics/IMG_1.JPG", ["Pelecaniformes", "Herons, Egrets, and Bitterns"]],
      ["/pics/solo.JPG", ["Pelecaniformes", "Herons, Egrets, and Bitterns"]],
    ]);
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Moved 2 files into taxonomy folders."));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(restoreOrganize).toHaveBeenCalledWith(expect.any(Array), ["/pics/Pelecaniformes", "/pics/Pelecaniformes/Herons, Egrets, and Bitterns"]));
  });
});

describe("videos", () => {
  it("lists videos with a badge and a sidebar row, and never identifies them", async () => {
    const identifyPhoto = vi.fn(async (path: string) => ({ ...heron, path }));
    render(
      <App
        browser={browserWith({ identifyPhoto, birdStatus: async () => ({ ready: true, detail: "ready" }) }, [
          photo("clip.MOV", { media: "video", camera: null, width: 0, height: 0 }),
          photo("bird.JPG"),
        ])}
      />,
    );
    await waitFor(() => expect(gridCount()).toBe(2));
    expect(screen.getByTestId("video-badge")).toBeInTheDocument();
    expect(within(screen.getByTestId("sidebar")).getByRole("button", { name: "Videos" })).toHaveTextContent("1");
    await chooseSmartRecognition("Find best shots");
    await waitFor(() => expect(identifyPhoto).toHaveBeenCalledTimes(1));
    expect(identifyPhoto).toHaveBeenCalledWith("/pics/bird.JPG", "best", { folder: "/pics", region: undefined });
  });
});

describe("Chinese interface", () => {
  it("switches the window to Simplified Chinese with Chinese bird names", async () => {
    render(<App browser={browserWith({}, [photo("solo.JPG")], [heron])} />);
    await waitFor(() => expect(gridCount()).toBe(1));
    act(() => setLanguage("zh-Hans"));
    const sidebar = screen.getByTestId("sidebar");
    await waitFor(() => expect(within(sidebar).getByRole("button", { name: "所有照片" })).toBeInTheDocument());
    expect(within(sidebar).getByRole("button", { name: "小白鹭" })).toBeInTheDocument();
    expect(screen.getByTestId("bird-insight")).toHaveTextContent("建议：小白鹭");
    expect(screen.getByRole("button", { name: "撤销" })).toBeInTheDocument();
    act(() => setLanguage("en"));
  });

  it("keeps every placeholder in the Chinese text", () => {
    const names = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
    for (const [english, chinese] of Object.entries(electronText)) {
      expect(new Set(names(chinese)), english).toEqual(new Set(names(english)));
    }
    setLanguage("zh-Hans");
    expect(t("{count} photos", { count: 3 })).toBe("3 张照片");
    expect(t("Favorites")).toBe("收藏");
    setLanguage("en");
    expect(t("{count} photos", { count: 3 })).toBe("3 photos");
  });
});

describe("preview zoom", () => {
  it("zooms with the wheel and double-click, and outlines the bird", async () => {
    render(<ZoomableImage src="data:image/jpeg;base64,QUJD" alt="heron" birdBox={[0.1, 0.2, 0.3, 0.4]} />);
    const frame = screen.getByRole("img", { name: /heron/ });
    expect(frame).toHaveAttribute("data-zoom", "1.00");
    fireEvent.wheel(frame, { deltaY: -300 });
    expect(Number(frame.getAttribute("data-zoom"))).toBeGreaterThan(1);
    fireEvent.doubleClick(frame);
    expect(frame).toHaveAttribute("data-zoom", "1.00");
    fireEvent.doubleClick(frame);
    expect(frame).toHaveAttribute("data-zoom", "2.00");
  });

  it("keeps zoom inside fit to 300% and the point under the pointer still", () => {
    expect(zoomAfterWheel(1, 10_000)).toBe(1);
    expect(zoomAfterWheel(1, -10_000)).toBe(3);
    expect(zoomAfterWheel(1, -3, 1)).toBeGreaterThan(1);
    expect(offsetAfterZoom({ x: 0, y: 0 }, { x: 100, y: 0 }, 1, 2)).toEqual({ x: -100, y: 0 });
  });

  it("toggles outlines from the preview and remembers the choice", async () => {
    const user = userEvent.setup();
    render(<App browser={browserWith({}, [photo("solo.JPG")], [heron])} />);
    await waitFor(() => expect(gridCount()).toBe(1));
    fireEvent.keyDown(screen.getByRole("grid"), { key: " " });
    const preview = await screen.findByRole("dialog", { name: "Photo preview" });
    await waitFor(() => expect(within(preview).getByRole("img", { name: /zoom/ })).toBeInTheDocument());
    expect(within(preview).queryByTestId("bird-outline")).toBeNull();
    await user.click(within(preview).getByRole("button", { name: "Outline birds" }));
    // The outline appears once the image reports its size, which jsdom never does; the toggle state is what persists.
    expect(within(preview).getByRole("button", { name: "Hide bird outlines" })).toHaveAttribute("aria-pressed", "true");
  });
});

describe("crop geometry", () => {
  const image = { width: 6000, height: 4000 };
  it("fits a ratio, moves inside the photo, and keeps the ratio while resizing", () => {
    fittedCrop(1, image).forEach((value, index) => expect(value).toBeCloseTo([1 / 6, 0, 2 / 3, 1][index], 9));
    expect(moveCrop([0.5, 0.5, 0.4, 0.4], 0.5, -1)).toEqual([0.6, 0, 0.4, 0.4]);
    const square = resizeCrop([0.25, 0.25, 0.5 * (2 / 3), 0.5], "bottomRight", -0.1, 0, 1, image);
    expect((square[2] * image.width) / (square[3] * image.height)).toBeCloseTo(1, 6);
    expect(square[0]).toBeCloseTo(0.25);
    expect(square[1]).toBeCloseTo(0.25);
    const free = resizeCrop([0, 0, 1, 1], "left", 0.2, 0, null, image);
    expect(free).toEqual([0.2, 0, 0.8, 1]);
  });

  it("rotates the crop with the photo and rounds the exported size outward", () => {
    expect(rotateCropClockwise([0, 0, 0.5, 0.25])).toEqual([0.75, 0, 0.25, 0.5]);
    expect(outputSize({ width: 4, height: 2 }, 0, [0.1, 0, 0.3, 0.5])).toEqual({ width: 2, height: 1 });
    expect(outputSize({ width: 6000, height: 4000 }, 1, [0, 0, 1, 1])).toEqual({ width: 4000, height: 6000 });
  });
});

describe("share cards", () => {
  it("applies late EXIF to the current share only and keeps the user's selections", async () => {
    const previousStill = window.still;
    window.still = {
      platform: "darwin", chrome: "mac", track: vi.fn(), setLanguage: vi.fn(),
      windowState: async () => ({ maximized: false, fullscreen: false, focused: true }),
      onWindowState: () => () => {}, onMenuCommand: () => () => {},
    } as unknown as NonNullable<typeof window.still>;
    const pending = new Map<string, (value: PhotoDetails) => void>();
    const photoDetails = (path: string) => new Promise<PhotoDetails>((resolve) => pending.set(path, resolve));
    const details: PhotoDetails = {
      metadataStatus: "read", width: 100, height: 100, camera: "Sony", lens: null, iso: 400,
      shutter: null, aperture: null, focalLength: null, exposureBias: null, mode: null,
    };
    async function share(name: string) {
      fireEvent.contextMenu(await screen.findByText(name));
      await userEvent.click(await screen.findByRole("menuitem", { name: "Share…" }));
      return within(await screen.findByRole("dialog", { name: "Share photo" }));
    }
    try {
      render(<App browser={browserWith({ photoDetails }, [photo("first.JPG"), photo("solo.JPG")], [heron])} />);
      const first = await share("first.JPG");
      expect(first.getByLabelText("Camera")).toBeDisabled();
      await userEvent.click(first.getByRole("button", { name: "Done" }));
      const current = await share("solo.JPG");
      const camera = current.getByLabelText("Camera");
      const shooting = current.getByLabelText("Shooting settings");
      expect(camera).not.toBeChecked();
      expect(shooting).toBeDisabled();
      await userEvent.click(current.getByLabelText("Bird name"));
      await act(async () => pending.get("/pics/solo.JPG")!(details));
      expect(camera).toBeChecked();
      expect(shooting).toBeChecked();
      expect(current.getByLabelText("Bird name")).not.toBeChecked();
      expect(current.getByLabelText("Location")).toBeDisabled();
      await act(async () => pending.get("/pics/first.JPG")!({ ...details, camera: null, iso: null, latitude: 1, longitude: 2 }));
      expect(camera).toBeChecked();
      expect(shooting).toBeChecked();
      expect(current.getByLabelText("Location")).toBeDisabled();
    } finally {
      window.still = previousStill;
    }
  });

  it.each(SHARE_STYLES)("keeps the whole photo and footer in bounds for $label", ({ id }) => {
    for (const image of [{ width: 2000, height: 1500 }, { width: 900, height: 1600 }, { width: 2000, height: 500 }, { width: 100, height: 100 }]) {
      for (const details of [0, 3]) {
        const layout = shareLayout(image, details, id, { showWebsite: true });
        expect(layout.photo.width).toBe(image.width);
        expect(layout.photo.height).toBe(image.height);
        expect(layout.photo.x).toBeGreaterThanOrEqual(layout.margin);
        expect(layout.photo.x + image.width).toBeLessThanOrEqual(layout.width - layout.margin);
        expect(layout.photo.y).toBeGreaterThanOrEqual(layout.margin);
        expect(layout.photo.y + image.height).toBeLessThanOrEqual(layout.height - layout.footerTop);
        expect(layout.qrColumnX).toBeGreaterThan(layout.margin + layout.textWidth);
        expect(layout.footerCenter + layout.qrSide / 2).toBeLessThan(layout.height);
      }
    }
  });

  it("uses a compact footer with tightly spaced details", () => {
    const layout = shareLayout({ width: 2000, height: 1500 }, 2);
    expect(layout.unit).toBe(2);
    expect(layout.width).toBe(2000 + 64 * 2);
    expect(layout.height).toBe(1500 + 64 * 2 + layout.footerHeight);
    expect(layout.photo).toEqual({ x: 64, y: 64, width: 2000, height: 1500 });
    expect(detailLines({ cameraModel: " Canon  EOS R5 ", shootingParameters: "", location: "Sungei Buloh" })).toEqual(["Canon EOS R5", "Sungei Buloh"]);
    // Small photos still get a readable card.
    expect(shareLayout({ width: 100, height: 100 }).unit).toBeCloseTo(0.3);
  });

  it.each(SHARE_STYLES)("reclaims branding space in $label without removing photo details", ({ id }) => {
    const image = { width: 2000, height: 1500 };
    const bird = { name: "红嘴蓝鹊", englishName: "Red-billed Blue-Magpie", scientificName: "Urocissa erythroryncha" };
    const branded = shareLayout(image, 3, id, { bird, showWebsite: true });
    const unbranded = shareLayout(image, 3, id, { bird, showAppInfo: false });
    expect(unbranded.textWidth).toBeGreaterThan(branded.textWidth);
    expect(unbranded.photo).toEqual(branded.photo);
    expect(branded.footerHeight).toBeLessThan(150 * branded.unit);
    const detailsOnly = shareLayout(image, 3, id, { showAppInfo: false });
    expect(detailsOnly.detailsX).toBe(detailsOnly.margin);
    expect(branded.height).toBe(shareLayout(image, 0, id, { bird, showWebsite: true }).height);
    expect(branded.detailsX).toBeGreaterThan(branded.margin + branded.textWidth);
    expect(branded.detailsX + branded.detailsWidth).toBeLessThan(branded.qrColumnX - 180 * branded.unit);
    expect(detailsOnly.height).toBeLessThan(unbranded.height);
    const photoOnly = shareLayout(image, 0, id, { showAppInfo: false });
    expect(photoOnly.height).toBe(photoOnly.photo.y + image.height + photoOnly.margin);
  });

  it.each(SHARE_STYLES)("leaves the website and QR code off $label unless asked for", ({ id }) => {
    const image = { width: 2000, height: 1500 };
    const bird = { name: "红嘴蓝鹊", englishName: "Red-billed Blue-Magpie", scientificName: "Urocissa erythroryncha" };
    const named = shareLayout(image, 3, id, { bird });
    const linked = shareLayout(image, 3, id, { bird, showWebsite: true });
    const unbranded = shareLayout(image, 3, id, { bird, showAppInfo: false, showWebsite: true });
    expect(named).toMatchObject({ showAppInfo: true, showWebsite: false, qrSide: 0 });
    expect(linked.showWebsite).toBe(true);
    expect(linked.qrSide).toBeGreaterThan(0);
    // The website belongs to the app's name, so it goes when the name does.
    expect(unbranded).toMatchObject({ showAppInfo: false, showWebsite: false, qrSide: 0 });
    // The name alone needs less room than the name, website and QR code, and more than nothing.
    expect(named.textWidth).toBeGreaterThan(linked.textWidth);
    expect(named.textWidth).toBeLessThan(unbranded.textWidth);
    expect(named.detailsX + named.detailsWidth).toBeLessThanOrEqual(named.width - named.margin - 150 * named.unit);
    // With nothing else in the footer, the name alone still gets a line.
    const nameOnly = shareLayout(image, 0, id);
    expect(nameOnly.footerHeight).toBeGreaterThan(0);
    expect(nameOnly.footerHeight).toBeLessThan(shareLayout(image, 0, id, { showWebsite: true }).footerHeight);
  });

  it("encodes the website in the QR code", () => {
    const qr = websiteQr();
    expect(qr.size).toBeGreaterThanOrEqual(21);
    // Finder pattern corners are dark.
    expect(qr.dark(0, 0)).toBe(true);
    expect(qr.dark(0, qr.size - 1)).toBe(true);
    expect(qr.dark(qr.size - 1, 0)).toBe(true);
  });
});

describe("phone sharing", () => {
  it("sets access duration up to 30 days, shows the connected phone in the dialog, and disconnects it", async () => {
    const now = Date.now();
    let state = {
      running: false,
      mode: "lan" as const,
      status: "Sharing is off.",
      addresses: [] as string[],
      code: "",
      expiresAt: 0,
      paired: false,
      photoCount: 4,
      sessionMs: 8 * 3600_000,
      device: null as null | {
        name: string | null;
        platform: string | null;
        address: string | null;
        connectedAt: number;
        lastSeenAt: number;
        expiresAt: number;
      },
    };
    const mobile = vi.fn(async (action: string, options?: { sessionMs?: number }) => {
      if (action === "duration" && options?.sessionMs) {
        state = { ...state, sessionMs: options.sessionMs };
      } else if (action === "start") {
        state = {
          ...state,
          running: true,
          sessionMs: options?.sessionMs ?? state.sessionMs,
          addresses: ["http://192.168.1.10:47831"],
          code: "pair-secret",
          expiresAt: now + 300_000,
          status: "Scan to pair. The invitation expires in five minutes.",
        };
      } else if (action === "disconnect") {
        state = {
          ...state,
          paired: false,
          device: null,
          code: "next-secret",
          expiresAt: now + 300_000,
          status: "Phone disconnected. Scan to pair a phone.",
        };
      }
      return state;
    });
    const previousStill = window.still;
    window.still = {
      ...(previousStill ?? ({} as NonNullable<typeof window.still>)),
      mobile: mobile as NonNullable<typeof window.still>["mobile"],
    };
    try {
      render(<MobileSharingDialog open onClose={vi.fn()} />);
      const dialog = await screen.findByRole("dialog", { name: "Connect phone" });

      const lengthInput = within(dialog).getByRole("spinbutton", { name: "Access length" });
      const unitSelect = within(dialog).getByRole("combobox", { name: "Unit" });
      fireEvent.change(unitSelect, { target: { value: "days" } });
      fireEvent.change(lengthInput, { target: { value: "31" } });
      expect(within(dialog).getByText("Choose an access length from 1 hour to 30 days.")).toBeInTheDocument();
      expect(within(dialog).getByRole("button", { name: "Generate connection QR code" })).toBeDisabled();

      fireEvent.change(lengthInput, { target: { value: "30" } });
      expect(within(dialog).getByText(/stays connected for 30 days, up to 30 days/)).toBeInTheDocument();
      fireEvent.click(within(dialog).getByRole("button", { name: "Generate connection QR code" }));
      await waitFor(() => expect(mobile).toHaveBeenCalledWith("start", expect.objectContaining({ sessionMs: 30 * 24 * 3600_000 })));

      // Simulate a phone pairing.
      state = {
        ...state,
        paired: true,
        code: "",
        status: "Phone connected. Stop sharing to revoke access.",
        device: {
          name: "Sam's iPhone",
          platform: "iOS 18.1",
          address: "192.168.1.20",
          connectedAt: now,
          lastSeenAt: now,
          expiresAt: now + 30 * 24 * 3600_000,
        },
      };
      await waitFor(() => expect(within(dialog).getByRole("region", { name: "Connected phone" })).toBeInTheDocument(), { timeout: 2500 });
      const connectedRegion = within(dialog).getByRole("region", { name: "Connected phone" });
      expect(connectedRegion).toHaveTextContent("Sam's iPhone");
      expect(connectedRegion).toHaveTextContent("iOS 18.1 · 192.168.1.20");
      expect(connectedRegion).toHaveTextContent("Active now");
      expect(connectedRegion).toHaveTextContent("Only one phone can be connected at a time.");
      fireEvent.click(within(dialog).getByRole("button", { name: "Disconnect phone" }));
      await waitFor(() => expect(mobile).toHaveBeenCalledWith("disconnect", expect.anything()));
      expect(within(dialog).queryByRole("region", { name: "Connected phone" })).toBeNull();
    } finally {
      window.still = previousStill;
    }
  });
});
