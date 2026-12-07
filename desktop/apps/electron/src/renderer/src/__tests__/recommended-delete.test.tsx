import { expect, it, vi } from "vitest";
import { App } from "@/App";
import { chooseSmartRecognition, fireEvent, render, screen, waitFor, within } from "@/test-utils";
import type { BirdInsight, FolderBrowser } from "@/model/browse";

// jsdom has no layout. Expose all rows to the real grid and card components.
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    scrollToIndex() {},
    getTotalSize: () => 268 * count,
    getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, key: index, start: index * 268 })),
  }),
}));

const photos = ["a", "b", "favorite", "rated", "marked", "ordinary"].map((name, index) => ({
  name: name + ".jpg", relativePath: name + ".jpg", path: "/pics/" + name + ".jpg",
  extension: "jpg", bytes: 10, modifiedUnixMs: 1,
  camera: "Camera", capturedAt: `2025-02-01T08:00:00.${index}00Z`,
  mark: name === "favorite" ? "keep" : name === "marked" ? "trash" : "none",
  rating: name === "rated" ? 3 : 0,
}));

function insight(path: string): BirdInsight {
  const flagged = path !== "/pics/ordinary.jpg";
  return {
    path, label: flagged ? "No bird found" : "Bird detected", level: flagged ? "noBird" : "unknown", confidence: 0, detectorScore: 0,
    recommended: false, recommendedDelete: flagged, deleteReasons: flagged ? ["noBird", "blurry"] : [],
    qualityScore: 55, focusScore: flagged ? 45 : 70, exposureScore: 85, subjectSizeScore: 0,
  };
}

function browser() {
  const api = {
    startupFolder: async () => "/pics", pickFolder: async () => null,
    scanFolder: async () => ({ photos, reviewWarning: null, birds: photos.slice(1).map(photo => insight(photo.path)) }),
    identifyPhoto: vi.fn(async (path: string) => insight(path)),
    thumbnail: async () => ({ jpegBase64: "QUFB", width: 4, height: 2 }),
    saveReview: vi.fn(async () => {}), planTrash: vi.fn(), commitTrash: vi.fn(),
  } satisfies FolderBrowser;
  return api;
}

it("shows every suggested frame after analysis, with a badge, detail reasons, and a preview title", async () => {
  const api = browser();
  render(<App browser={api} />);
  await screen.findByRole("grid");
  fireEvent.click(screen.getByRole("button", { name: "Collapse bursts" }));
  await chooseSmartRecognition("Find best shots");
  await screen.findByText(/Recommended shots: 0\. Recommended for deletion: 5\./);
  expect(api.identifyPhoto).toHaveBeenCalledTimes(1);
  const album = screen.getByRole("button", { name: "Recommended for deletion" });
  expect(album).toHaveAttribute("aria-current", "page");
  expect(album).toHaveTextContent("5");
  const grid = screen.getByRole("grid");
  expect(grid).toHaveAttribute("data-photo-count", "5");
  expect(within(grid).getAllByText("Recommended for deletion")).toHaveLength(4);
  const favorite = within(grid).getByText("favorite.jpg").closest("article")!;
  expect(within(favorite).queryByText("Recommended for deletion")).toBeNull();

  fireEvent.doubleClick(within(grid).getByText("a.jpg"));
  const preview = await screen.findByRole("dialog");
  expect(within(preview).getByText("Recommended for deletion · No bird found")).toBeInTheDocument();
  expect(within(preview).getByText("Out of focus")).toBeInTheDocument();
  expect(within(preview).getByText("No bird detected")).toBeInTheDocument();
  expect(within(preview).getByText(/never deleted automatically/)).toBeInTheDocument();
});

it("protects existing reviews and undoes either batch action in one step", async () => {
  const api = browser();
  render(<App browser={api} />);
  await screen.findByRole("grid");
  await chooseSmartRecognition("Find best shots");
  const markAll = await screen.findByRole("button", { name: "Mark all for Trash" });
  fireEvent.click(markAll);
  const targets = ["/pics/a.jpg", "/pics/b.jpg"];
  await waitFor(() => expect(api.saveReview.mock.calls).toEqual(targets.map(path => [path, 0, "trash"])));
  fireEvent.click(markAll);
  await screen.findByText(/No suggested photos need marking/);
  fireEvent.click(screen.getByRole("button", { name: "For Trash" }));
  expect(screen.queryByRole("button", { name: /Add suggested photos/ })).toBeNull();
  fireEvent.keyDown(screen.getByRole("grid"), { key: "z", ctrlKey: true });
  const add = await screen.findByRole("button", { name: "Add suggested photos (2)" });
  await waitFor(() => expect(api.saveReview.mock.calls.slice(2)).toEqual(targets.map(path => [path, 0, "none"])));
  fireEvent.click(add);
  await waitFor(() => expect(api.saveReview.mock.calls.slice(4)).toEqual(targets.map(path => [path, 0, "trash"])));
  fireEvent.keyDown(screen.getByRole("grid"), { key: "z", metaKey: true });
  await waitFor(() => expect(api.saveReview.mock.calls.slice(6)).toEqual(targets.map(path => [path, 0, "none"])));
  expect(screen.getByRole("grid")).toHaveAttribute("data-photo-count", "1");
  expect(api.planTrash).not.toHaveBeenCalled();
  expect(api.commitTrash).not.toHaveBeenCalled();
});
