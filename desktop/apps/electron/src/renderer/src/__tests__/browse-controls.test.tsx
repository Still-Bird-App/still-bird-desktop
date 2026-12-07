import { act, chooseOption, chooseSmartRecognition, fireEvent, render, screen, waitFor, within } from "@/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import { gridColumns, PhotoCard } from "@/components/PhotoGrid";
import { gridFromPhotos, type FolderBrowser } from "@/model/browse";
import { libraryCounts, visibleGrid } from "@/model/libraryView";

vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: () => ({
    scrollToIndex() {},
    getTotalSize: () => 268,
    getVirtualItems: () => [{ index: 0, key: 0, start: 0 }],
  }),
}));

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const photos = [
  { name: "a.jpg", relativePath: "a.jpg", path: "/qa/a.jpg", bytes: 10, modifiedUnixMs: Date.UTC(2025, 0, 1), extension: "jpg", rating: 1, capturedAt: "2020-01-02T03:04:05", width: 6000, height: 4000 },
  { name: "b.jpg", relativePath: "b.jpg", path: "/qa/b.jpg", bytes: 20, modifiedUnixMs: Date.UTC(2024, 0, 1), extension: "jpg", rating: 5 },
  { name: "c.jpg", relativePath: "c.jpg", path: "/qa/c.jpg", bytes: 30, modifiedUnixMs: Date.UTC(2023, 0, 1), extension: "jpg", rating: 5 },
];
function browser(): FolderBrowser {
  return {
    startupFolder: async () => "/qa",
    pickFolder: async () => "/qa",
    scanFolder: async () => ({ photos, reviewWarning: null, birds: [{
      path: "/qa/b.jpg", label: "Kingfisher", scientificName: "Alcedo atthis", level: "species", confidence: .9,
      detectorScore: .9, qualityScore: 95, focusScore: 95, exposureScore: 95, subjectSizeScore: 95, recommended: true,
    }] }),
    thumbnail: async () => ({ jpegBase64: "QUFB", width: 4, height: 2 }),
    saveReview: vi.fn(async () => {}),
  };
}

describe("browse controls", () => {
  it("sizes columns at native density boundaries and survives narrow widths", () => {
    expect(gridColumns(964, 232)).toBe(4);
    expect(gridColumns(963, 232)).toBe(3);
    expect(gridColumns(964, 192)).toBe(4);
    expect(gridColumns(964, 280)).toBe(3);
    expect(gridColumns(120, 280)).toBe(1);
  });

  it("updates row navigation after a resize or density change", async () => {
    let width = 716; // jsdom has no stylesheet: 2 comfortable / 3 compact columns.
    let resize = () => {};
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => width);
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { resize = callback; }
      observe() {} disconnect() {}
    });
    render(<App browser={browser()} />);
    const grid = await screen.findByRole("grid");
    await waitFor(() => expect(grid).toHaveAttribute("aria-colcount", "2"));
    const density = screen.getByRole("radiogroup", { name: "Grid density" });
    expect(within(density).getByRole("radio", { name: "Comfortable" })).toBeChecked();
    fireEvent.click(within(density).getByRole("radio", { name: "Compact" }));
    expect(within(density).getByRole("radio", { name: "Compact" })).toBeChecked();
    expect(grid).toHaveAttribute("aria-colcount", "3");
    act(() => { width = 350; resize(); });
    expect(grid).toHaveAttribute("aria-colcount", "1");
    fireEvent.keyDown(grid, { key: "ArrowDown" });
    expect(screen.getByTestId("focus-summary")).toHaveTextContent("b.jpg");
  });

  it("saves grid shortcuts for the selection and undoes a batch in one step", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(2400);
    const api = browser();
    render(<App browser={api} />);
    const grid = await screen.findByRole("grid");
    fireEvent.click(within(grid).getByText("a.jpg"));
    fireEvent.click(within(grid).getByText("b.jpg"), { shiftKey: true });
    const save = vi.mocked(api.saveReview!);
    for (const [key, expected] of [
      ["k", [["/qa/a.jpg", 1, "keep"], ["/qa/b.jpg", 5, "keep"]]],
      ["Delete", [["/qa/a.jpg", 1, "trash"], ["/qa/b.jpg", 5, "trash"]]],
      ["4", [["/qa/a.jpg", 4, "trash"], ["/qa/b.jpg", 4, "trash"]]],
      ["z", [["/qa/a.jpg", 1, "trash"], ["/qa/b.jpg", 5, "trash"]]],
    ] as const) {
      save.mockClear();
      fireEvent.keyDown(grid, { key, ctrlKey: key === "z" });
      await waitFor(() => expect(save.mock.calls).toEqual(expected));
    }
    save.mockClear();
    fireEvent.click(within(grid).getByText("b.jpg"));
    fireEvent.keyDown(grid, { key: "Backspace" });
    await waitFor(() => expect(save.mock.calls).toEqual([["/qa/b.jpg", 5, "none"]]));
  });

  it("targets the remaining checked photo when focus stays on the unchecked photo", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(2400);
    const api = browser();
    render(<App browser={api} />);
    const grid = await screen.findByRole("grid");
    fireEvent.click(within(grid).getByRole("button", { name: "Select a.jpg" }));
    const second = within(grid).getByRole("button", { name: "Select b.jpg" });
    fireEvent.click(second);
    expect(second).toHaveAccessibleName("Deselect b.jpg");
    fireEvent.click(second);
    const summary = screen.getByTestId("focus-summary");
    expect(summary).toHaveTextContent("b.jpg · rating 5 · none · not selected");

    const save = vi.mocked(api.saveReview!);
    for (const [key, rating, mark] of [
      ["K", 1, "keep"], ["Delete", 1, "trash"], ["Backspace", 1, "none"],
      ["0", 0, "none"], ["1", 1, "none"], ["2", 2, "none"],
      ["3", 3, "none"], ["4", 4, "none"], ["5", 5, "none"],
    ] as const) {
      save.mockClear();
      fireEvent.keyDown(second, { key });
      await waitFor(() => expect(save.mock.calls).toEqual([["/qa/a.jpg", rating, mark]]));
      expect(summary).toHaveTextContent("b.jpg · rating 5 · none · not selected");
    }

    fireEvent.keyDown(second, { key: "Enter" });
    const preview = await screen.findByRole("dialog", { name: "Photo preview" });
    save.mockClear();
    fireEvent.keyDown(preview, { key: "K" });
    await waitFor(() => expect(save.mock.calls).toEqual([["/qa/b.jpg", 5, "keep"]]));
  });

  it("keeps review keys on the photo reached with the arrows after a click", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(2400);
    const api = browser();
    render(<App browser={api} />);
    const grid = await screen.findByRole("grid");
    fireEvent.click(within(grid).getByText("a.jpg"));
    fireEvent.keyDown(grid, { key: "ArrowRight" });
    const summary = screen.getByTestId("focus-summary");
    expect(summary).toHaveTextContent("b.jpg · rating 5 · none · selected");
    const save = vi.mocked(api.saveReview!);
    save.mockClear();
    fireEvent.keyDown(grid, { key: "3" });
    await waitFor(() => expect(save.mock.calls).toEqual([["/qa/b.jpg", 3, "none"]]));

    fireEvent.keyDown(grid, { key: "Enter" });
    const preview = await screen.findByRole("dialog", { name: "Photo preview" });
    fireEvent.keyDown(preview, { key: "ArrowRight" });
    fireEvent.keyDown(preview, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Photo preview" })).toBeNull());
    expect(summary).toHaveTextContent("c.jpg · rating 5 · none · selected");
    save.mockClear();
    fireEvent.keyDown(grid, { key: "K" });
    await waitFor(() => expect(save.mock.calls).toEqual([["/qa/c.jpg", 5, "keep"]]));
  });

  it("keeps review and undo attached to the correct file through sorting, search and rating filters", async () => {
    const api = browser();
    render(<App browser={api} />);
    const grid = await screen.findByRole("grid");
    await chooseOption("Sort photos", "Largest first");
    expect(within(grid).getAllByRole("gridcell")[0]).toHaveTextContent("c.jpg");
    fireEvent.click(within(grid).getByText("c.jpg"));
    fireEvent.keyDown(grid, { key: "4" });
    await waitFor(() => expect(api.saveReview).toHaveBeenCalledWith("/qa/c.jpg", 4, "none"));
    fireEvent.click(screen.getByRole("button", { name: "4 stars" }));
    expect(grid).toHaveAttribute("data-photo-count", "1");
    fireEvent.keyDown(grid, { key: "3" });
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(screen.getByRole("grid")).toHaveAttribute("data-photo-count", "1"));
    fireEvent.click(screen.getByRole("button", { name: "All photos" }));
    fireEvent.change(screen.getByLabelText("Search photos"), { target: { value: "ALCEDO" } });
    expect(screen.getByRole("grid")).toHaveAttribute("data-photo-count", "1");
    expect(screen.getByTestId("focus-summary")).toHaveTextContent("b.jpg");
    fireEvent.keyDown(screen.getByRole("grid"), { key: "k" });
    await waitFor(() => expect(api.saveReview).toHaveBeenCalledWith("/qa/b.jpg", 5, "keep"));
    fireEvent.change(screen.getByLabelText("Search photos"), { target: { value: "a.jpg" } });
    expect(screen.getByTestId("focus-summary")).toHaveTextContent("a.jpg");
  });

  it.each([
    ["Within groups: highest technical score first", ["e", "d", "b", "c", "f", "a"]],
    ["Within groups: highest sharpness first", ["c", "e", "d", "a", "f", "b"]],
  ] as const)("keeps the visible order for tied and missing scores when switching to %s", async (option, expected) => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(2400);
    const samples = ["a", "b", "c", "d", "e", "f"].map((id, index) => ({
      ...photos[1], name: id + ".jpg", relativePath: id + ".jpg", path: "/qa/" + id + ".jpg", modifiedUnixMs: Date.UTC(2025, 0, index + 1),
    }));
    const quality = [null, 80, 0, 80, 95, null];
    const sharpness = [0, null, 98, 90, 90, null];
    const api = browser();
    api.scanFolder = async () => ({ photos: samples, reviewWarning: null, birds: samples.map((p, i) => ({
      path: p.path, label: "Kingfisher", speciesCode: "kingfisher", level: "species", confidence: .9,
      detectorScore: .9, qualityScore: quality[i], focusScore: sharpness[i], exposureScore: 95, subjectSizeScore: 95, recommended: true,
    })) });
    render(<App browser={api} />);
    const grid = await screen.findByRole("grid");
    fireEvent.click(screen.getByRole("button", { name: "Recommended shots" }));
    await chooseOption("Group photos", "Group by species");
    await chooseOption("Sort within groups", "Within groups: newest first");
    const filenames = () => within(grid).getAllByText(/^[a-f]\.jpg$/).map(el => el.textContent);
    expect(filenames()).toEqual(["f.jpg", "e.jpg", "d.jpg", "c.jpg", "b.jpg", "a.jpg"]);
    await chooseOption("Sort within groups", option);
    expect(filenames()).toEqual(expected.map(id => id + ".jpg"));
  });

  it("changes date direction, group order and within-group order without losing review targets", async () => {
    const api = browser();
    render(<App browser={api} />);
    await screen.findByRole("grid");
    await chooseOption("Sort photos", "Date taken: oldest first");
    expect(screen.getAllByRole("gridcell")[0]).toHaveTextContent("a.jpg");
    await chooseOption("Sort photos", "Date taken: newest first");
    expect(screen.getAllByRole("gridcell")[0]).toHaveTextContent("b.jpg");
    await chooseOption("Group photos", "Group by rating");
    expect(screen.getByRole("heading", { name: "5 stars · 2 photos" })).toBeInTheDocument();
    for (const option of ["Within groups: highest technical score first", "Within groups: highest sharpness first"]) {
      await chooseOption("Sort within groups", option);
      expect(screen.getByRole("grid").querySelector("article")).toHaveTextContent("b.jpg");
    }
    await chooseOption("Sort within groups", "Within groups: oldest first");
    const cards = screen.getByRole("grid").querySelectorAll("article");
    expect(cards[0]).toHaveTextContent("c.jpg");
    fireEvent.click(within(cards[0]).getByText("c.jpg"));
    fireEvent.keyDown(screen.getByRole("grid"), { key: "4" });
    await waitFor(() => expect(api.saveReview).toHaveBeenCalledWith("/qa/c.jpg", 4, "none"));
    await chooseOption("Sort groups", "Group rating: lowest first");
    expect(screen.getByRole("heading", { name: "1 star · 1 photo" })).toBeInTheDocument();
  });

  it("offers taxonomic and photo count sorting for species and handles a previous date sort", async () => {
    render(<App browser={browser()} />);
    await screen.findByRole("grid");
    await chooseOption("Group photos", "Group by date");
    await chooseOption("Sort groups", "Group time: oldest first");
    await chooseOption("Group photos", "Group by rating");
    expect(screen.getByRole("combobox", { name: "Sort groups" })).toHaveTextContent("Photo count: fewest first");
    const menu = screen.getByRole("combobox", { name: "Sort groups" });
    const pointer = (await import("@testing-library/user-event")).default.setup();
    await pointer.click(menu);
    expect(screen.queryByRole("option", { name: /Group time/ })).not.toBeInTheDocument();
    await pointer.click(screen.getByRole("option", { name: "Group rating: lowest first" }));
    await chooseOption("Group photos", "Group by species");
    expect(screen.getByRole("combobox", { name: "Sort groups" })).toHaveTextContent("Photo count: fewest first");
    const user = (await import("@testing-library/user-event")).default.setup();
    await user.click(screen.getByRole("combobox", { name: "Sort groups" }));
    expect(screen.getAllByRole("option").map(option => option.textContent)).toEqual(["Taxonomic order", "Photo count: most first", "Photo count: fewest first"]);
    await user.click(screen.getByRole("option", { name: "Photo count: most first" }));
    expect(screen.queryByText("Group rating uses the highest rating; group time uses the latest photo.")).not.toBeInTheDocument();
    await chooseOption("Group photos", "Group by rating");
    await chooseOption("Sort groups", "Group rating: highest first");
    expect(screen.getByRole("combobox", { name: "Sort groups" })).toHaveTextContent("Group rating: highest first");
    // Orders, families and genera list in taxonomic order unless asked otherwise.
    await chooseOption("Group photos", "Group by family");
    expect(screen.getByRole("combobox", { name: "Sort groups" })).toHaveTextContent("Taxonomic order");
  });

  it("offers one way out of a search that hides every photo", async () => {
    render(<App browser={browser()} />);
    await screen.findByRole("grid");
    expect(screen.queryByRole("button", { name: "Clear filters" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Search photos"), { target: { value: "no such bird" } });
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
    expect(screen.getByText("No photos match your search.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(screen.getByRole("grid")).toHaveAttribute("data-photo-count", "3");
    expect(screen.getByLabelText("Search photos")).toHaveValue("");
    expect(screen.queryByRole("button", { name: "Clear filters" })).not.toBeInTheDocument();
  });

  it("keeps the photo in focus and the review keys in the status bar", async () => {
    render(<App browser={browser()} />);
    await screen.findByRole("grid");
    const status = screen.getByRole("contentinfo");
    expect(within(status).getByTestId("focus-summary")).toHaveTextContent("a.jpg");
    const keys = within(status).getByRole("list", { name: "Keyboard shortcuts" });
    expect(within(keys).getAllByRole("listitem").map((item) => item.textContent)).toEqual(
      expect.arrayContaining(["SpacePreview", "KFavorite", "1–5Rate"]),
    );
    fireEvent.click(within(status).getByRole("button", { name: "All keyboard shortcuts" }));
    // Straight to the list, not the tour's first step.
    const dialog = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    expect(within(dialog).getByText("Zoom the preview")).toBeInTheDocument();
    expect(within(dialog).getByText("D").nextElementSibling).toHaveTextContent(
      "Preview · Original size / 1:1 ↔ Fit whole photo",
    );
  });

  it("filters on detection, favorite marks and missing ratings", async () => {
    const api = browser();
    const { birds } = await api.scanFolder("/qa");
    const identified = birds![0];
    api.scanFolder = async () => ({
      photos: [{ ...photos[0], mark: "trash", rating: 0 }, { ...photos[1], mark: "keep" }, photos[2]],
      reviewWarning: null,
      birds: [identified, { ...identified, path: photos[0].path, label: "Bird detected", level: "unknown",
        speciesAnalyzed: false, birdBox: [0, 0, 1, 1] }, { ...identified, path: photos[2].path, level: "noBird" }],
    });
    render(<App browser={api} />);
    await screen.findByRole("grid");
    for (const [label, expected] of [
      ["Birds detected", ["a.jpg", "b.jpg"]],
      ["Not favorited", ["a.jpg", "c.jpg"]],
      ["Unrated", ["a.jpg"]],
    ] as const) {
      const button = screen.getByRole("button", { name: label });
      expect(button).toHaveTextContent(String(expected.length));
      fireEvent.click(button);
      expect(screen.getByRole("grid")).toHaveAttribute("data-photo-count", String(expected.length));
      for (const name of expected) expect(within(screen.getByRole("grid")).getByText(name)).toBeInTheDocument();
    }
  });

  it("updates the active no-bird filter as new and previously analyzed photos are identified", async () => {
    const api = browser();
    const { birds } = await api.scanFolder("/qa");
    const identified = birds![0];
    const noBird = { ...identified, path: photos[0].path, level: "noBird", label: "No bird found", speciesAnalyzed: false };
    api.scanFolder = async () => ({ photos, reviewWarning: null, birds: [noBird, identified] });
    api.identifyPhoto = async (path) => path === noBird.path
      ? { ...identified, path }
      : { ...noBird, path, speciesAnalyzed: true };
    render(<App browser={api} />);
    await screen.findByRole("grid");
    const filter = screen.getByRole("button", { name: "No bird found" });
    fireEvent.click(filter);
    expect(filter).toHaveTextContent("1");
    expect(screen.getByRole("grid")).toHaveAttribute("data-photo-count", "1");
    expect(screen.getByTestId("focus-summary")).toHaveTextContent("a.jpg");

    await chooseSmartRecognition("Bird identification");
    await waitFor(() => expect(screen.getByTestId("focus-summary")).toHaveTextContent("c.jpg"));
    expect(filter).toHaveTextContent("1");
    expect(screen.getByRole("grid")).toHaveAttribute("data-photo-count", "1");
  });

  it("sorts capture dates ahead of modification dates and counts exact ratings", () => {
    const library = gridFromPhotos(photos);
    const files = Object.fromEntries(photos.map((p) => [p.path, p]));
    expect(visibleGrid(library, { kind: "all" }, {}, { files, sort: "date" }).names).toEqual(["b.jpg", "c.jpg", "a.jpg"]);
    expect(visibleGrid(library, { kind: "rating", rating: 5 }, {}, { sort: "size", files }).names).toEqual(["c.jpg", "b.jpg"]);
    expect(libraryCounts(library, {}).ratings).toEqual([0, 1, 0, 0, 0, 2]);
  });

  it("shows original dimensions and capture date with an explicit fallback", () => {
    const { rerender } = render(<PhotoCard name="a.jpg" focused={false} rating={0} mark="none" selected={false} file={photos[0]} />);
    expect(screen.getByText(/6000 × 4000/)).toBeInTheDocument();
    expect(screen.getByTitle("Date taken")).toHaveTextContent("Jan 2, 2020");
    rerender(<PhotoCard name="b.jpg" focused={false} rating={0} mark="none" selected={false} file={photos[1]} />);
    expect(screen.getByText(/Dimensions unavailable/)).toBeInTheDocument();
    expect(screen.getByTitle("File modification date (capture date unavailable)")).toHaveTextContent("2024");
  });
});
