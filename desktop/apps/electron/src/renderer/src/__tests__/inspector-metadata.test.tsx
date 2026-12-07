import { act, fireEvent, render, screen, waitFor, within } from "@/test-utils";
import { describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import type { FolderBrowser, PhotoDetails } from "@/model/browse";

vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: () => ({
    scrollToIndex() {},
    getTotalSize: () => 268,
    getVirtualItems: () => [{ index: 0, key: 0, start: 0 }],
  }),
}));

const empty: PhotoDetails = {
  metadataStatus: "missing", width: 6000, height: 4000,
  camera: null, lens: null, iso: null, shutter: null, aperture: null,
  focalLength: null, exposureBias: null, mode: null,
};

async function openInspector(photoDetails?: FolderBrowser["photoDetails"], entry = "inspect", saveReview?: FolderBrowser["saveReview"]) {
  const browser: FolderBrowser = {
    startupFolder: async () => "/qa",
    pickFolder: async () => "/qa",
    scanFolder: async () => ({
      photos: ["a.jpg", "b.jpg"].map(name => ({ name, relativePath: name, path: `/qa/${name}`,
        bytes: 10, modifiedUnixMs: 1700000000000, extension: "jpg" })),
      reviewWarning: null,
    }),
    thumbnail: async () => ({ jpegBase64: "QUFB", width: 4, height: 2 }),
    photoDetails,
    saveReview,
  };
  render(<App browser={browser} />);
  const grid = await screen.findByRole("grid");
  if (entry === "keyboard") fireEvent.keyDown(grid, { key: "Enter" });
  else if (entry === "preview") fireEvent.doubleClick(within(grid).getByText("a.jpg"));
  else fireEvent.click(within(grid).getByText("a.jpg"));
  return screen.findByRole("complementary", { name: "Bird details" });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

/** Browsing sits in the large preview's top bar, or in the side panel. */
function browsingControls(panel: HTMLElement): HTMLElement {
  return panel.closest<HTMLElement>("[role=dialog]") ?? panel;
}

const absent = "Camera settings aren’t recorded in this photo.";
const unavailable = "Camera metadata is unavailable for this file or format.";

describe.each(["inspect", "preview", "keyboard"])("metadata opened via %s", (entry) => {
  const open = (load?: FolderBrowser["photoDetails"]) => openInspector(load, entry);
  it("shows loading before a confirmed missing result and keeps file facts in one definition list", async () => {
    const pending = deferred<PhotoDetails>();
    const inspector = await open(() => pending.promise);
    expect(inspector).toHaveTextContent("Loading camera metadata…");
    expect(inspector).not.toHaveTextContent(absent);
    const modified = within(inspector).getByText("File modified");
    expect(modified.closest("dl")).toBe(within(inspector).getByText("File type").closest("dl"));
    expect(modified.parentElement).toHaveClass("col-span-2");
    await act(async () => pending.resolve(empty));
    expect(inspector).toHaveTextContent(absent);
    expect(inspector).not.toHaveTextContent("Loading camera metadata…");
    expect(inspector).toHaveTextContent("6000 × 4000");
  });

  it("shows the read failure instead of claiming the photo has no metadata", async () => {
    const pending = deferred<PhotoDetails>();
    const inspector = await open(() => pending.promise);
    await act(async () => pending.reject(new Error("The file could not be read.")));
    expect(inspector).toHaveTextContent("Couldn’t read camera metadata. The file could not be read.");
    expect(inspector).not.toHaveTextContent(absent);
  });

  it("reports an unavailable provider", async () => {
    const inspector = await open();
    expect(inspector).toHaveTextContent(unavailable);
    expect(inspector).not.toHaveTextContent(absent);
  });

  it("reports unsupported or unreadable metadata returned by the backend", async () => {
    const inspector = await open(async () => ({ ...empty, metadataStatus: "unavailable" }));
    expect(await within(inspector).findByText(unavailable)).toBeInTheDocument();
    expect(inspector).not.toHaveTextContent(absent);
  });

  it("does not show a missing-settings message for camera-only metadata", async () => {
    const inspector = await open(async () => ({ ...empty, metadataStatus: "read", camera: "Canon EOS R5" }));
    expect(await within(inspector).findByText("Canon EOS R5")).toBeInTheDocument();
    expect(inspector).not.toHaveTextContent(absent);
  });

  it("ignores a late response for the previously inspected photo", async () => {
    const first = deferred<PhotoDetails>();
    const second = deferred<PhotoDetails>();
    const inspector = await open(path => path.endsWith("a.jpg") ? first.promise : second.promise);
    fireEvent.click(within(browsingControls(inspector)).getByRole("button", { name: "Next photo" }));
    await act(async () => second.resolve({ ...empty, metadataStatus: "read", camera: "Nikon Z8", iso: 400 }));
    expect(inspector).toHaveTextContent("Nikon Z8");
    expect(inspector).toHaveTextContent("400");
    await act(async () => first.resolve(empty));
    expect(inspector).toHaveTextContent("Nikon Z8");
    expect(inspector).not.toHaveTextContent(absent);
  });
});

it("rates and favorites from the preview, navigates, and restores grid focus on close", async () => {
  const save = vi.fn<NonNullable<FolderBrowser["saveReview"]>>().mockResolvedValue(undefined);
  const panel = await openInspector(async () => ({ ...empty, metadataStatus: "read", camera: "Canon R5", iso: 800, capturedAt: "2026-11-01T07:30:00", latitude: 1.3, longitude: 103.8 }), "preview", save);
  const dialog = screen.getByRole("dialog", { name: "Photo preview" });
  expect(dialog).toContainElement(panel);
  expect(within(panel).queryByRole("button", { name: /Expand preview/ })).toBeNull();
  expect(await within(panel).findByText("Canon R5")).toBeInTheDocument();
  expect(panel).toHaveTextContent("1.300000, 103.800000");
  expect(panel).toHaveTextContent("Date taken");
  fireEvent.click(within(panel).getByRole("button", { name: "Rate a.jpg 4 stars" }));
  await waitFor(() => expect(save).toHaveBeenLastCalledWith("/qa/a.jpg", 4, "none"));
  fireEvent.click(within(panel).getByRole("button", { name: "Add to Favorites" }));
  await waitFor(() => expect(save).toHaveBeenLastCalledWith("/qa/a.jpg", 4, "keep"));
  // The top bar browses; the panel doesn't repeat the name or the arrows.
  expect(within(panel).queryByRole("button", { name: "Next photo" })).toBeNull();
  expect(within(panel).queryByText("a.jpg", { selector: "h3" })).toBeNull();
  fireEvent.click(within(dialog).getByRole("button", { name: "Next photo" }));
  expect(within(dialog).getByRole("button", { name: "Next photo" })).toBeDisabled();
  expect(within(dialog).getByRole("heading", { name: "b.jpg", level: 2 })).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole("button", { name: "Previous photo" }));
  expect(within(panel).getByRole("button", { name: "Rate a.jpg 4 stars" })).toHaveAttribute("aria-pressed", "true");
  expect(within(panel).getByRole("button", { name: "Remove from Favorites" })).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByRole("grid")).toHaveFocus();
});
