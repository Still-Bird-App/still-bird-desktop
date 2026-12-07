import { act, chooseSmartRecognition, fireEvent, render, screen, waitFor, within } from "@/test-utils";
import { describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import { Inspector } from "@/components/Inspector";
import type { BirdInsight, BrowseStatus, FolderBrowser, FolderScan, ScannedPhoto } from "@/model/browse";
import { PhotoCard } from "@/components/PhotoGrid";

describe("photo grid", () => {
  it("shows the species card, quality bars, and unavailable EXIF in the inspector", () => {
    render(
      <Inspector
        name="a.jpg"
        rating={4}
        mark="keep"
        atStart={false}
        atEnd={false}
        canReview
        insight={{
          path: "/pics/a.jpg",
          label: "Yellow-vented Bulbul",
          level: "species",
          confidence: 0.99,
          detectorScore: 0.9,
          qualityScore: 92,
          focusScore: 95,
          exposureScore: 90,
          subjectSizeScore: 80,
          recommended: true,
          speciesCode: "yevbul1",
          scientificName: "Pycnonotus goiavier",
          candidates: [
            {
              code: "yevbul1",
              label: "Yellow-vented Bulbul",
              scientificName: "Pycnonotus goiavier",
              probability: 0.99,
            },
          ],
        }}
        file={{ bytes: 2048, modifiedUnixMs: Date.UTC(2024, 0, 2), extension: "jpg" }}
        onClose={() => {}}
        onExpand={() => {}}
        onPrevious={() => {}}
        onNext={() => {}}
        onRate={() => {}}
        onToggleKeep={() => {}}
        onToggleTrash={() => {}}
      />,
    );
    const inspector = screen.getByRole("complementary", { name: "Bird details" });
    expect(inspector).toHaveTextContent("Yellow-vented Bulbul");
    expect(inspector).toHaveTextContent("Pycnonotus goiavier");
    expect(inspector).toHaveTextContent("99% likely");
    expect(inspector).toHaveTextContent("Learn more on eBird");
    expect(inspector).toHaveTextContent("Sharpness");
    expect(inspector).toHaveTextContent("95 / 100");
    expect(inspector).toHaveTextContent("Recommended shot");
    expect(inspector).toHaveTextContent("Camera metadata is unavailable for this file or format.");
    expect(inspector).toHaveTextContent("2 KB");
    expect(screen.getByRole("link", { name: "Learn more on eBird" })).toHaveAttribute(
      "href",
      "https://ebird.org/species/yevbul1",
    );
  });

  it("opens the clicked photo on double-click without intercepting review controls", () => {
    const preview = vi.fn();
    render(<PhotoCard name="a.jpg" path="/a.jpg" index={3} focused={false} rating={0} mark="none" selected={false} thumbnailSrc="preview" menu={{ onPreview: preview }} />);
    fireEvent.doubleClick(screen.getByRole("button", { name: "Add a.jpg to Favorites" }));
    expect(preview).not.toHaveBeenCalled();
    fireEvent.doubleClick(screen.getByRole("img", { name: "a.jpg" }));
    expect(preview).toHaveBeenCalledWith(3);
  });

  it("starts empty and prompts to open a folder", () => {
    render(<App />);
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
    expect(screen.getByTestId("focus-summary")).toHaveTextContent("No photos");
    expect(screen.getByText("0 photos")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Every bird/ })).toBeInTheDocument();
    expect(screen.getByText("Choose a folder of bird photos to begin.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Choose folder" })).toBeDisabled();
    expect(screen.queryByText(/SG-\d+\.jpg/)).not.toBeInTheDocument();
  });

  it("shows a scanned thumbnail and keeps the review mark on that file", () => {
    render(
      <PhotoCard
        name="kingfisher.jpg"
        path="/pics/kingfisher.jpg"
        focused
        rating={2}
        mark="keep"
        selected
        thumbnailSrc="data:image/jpeg;base64,QUFB"
      />,
    );
    expect(screen.getByRole("img", { name: "kingfisher.jpg" })).toHaveAttribute(
      "src",
      "data:image/jpeg;base64,QUFB",
    );
    expect(screen.getByText("Favorite")).toBeInTheDocument();
    render(
      <PhotoCard
        name="bulbul.jpg"
        path="/pics/bulbul.jpg"
        focused={false}
        rating={0}
        mark="none"
        selected={false}
        insight={{
          path: "/pics/bulbul.jpg",
          label: "Yellow-vented Bulbul",
          level: "species",
          confidence: 0.99,
          detectorScore: 0.9,
          qualityScore: 92,
          focusScore: 95,
          exposureScore: 90,
          subjectSizeScore: 80,
          recommended: true,
        }}
      />,
    );
    expect(screen.getByTestId("bird-insight")).toHaveTextContent("Suggested: Yellow-vented Bulbul");
    expect(screen.getByText("Recommended shot")).toBeInTheDocument();
  });

  it("loads a chosen folder into the grid", async () => {
    const photos: ScannedPhoto[] = [
      {
        name: "a.jpg",
        relativePath: "a.jpg",
        path: "/pics/a.jpg",
        bytes: 10,
        modifiedUnixMs: 1,
        extension: "jpg",
      },
      {
        name: "b.png",
        relativePath: "nested/b.png",
        path: "/pics/nested/b.png",
        bytes: 12,
        modifiedUnixMs: 2,
        extension: "png",
      },
    ];
    let status: BrowseStatus | null = null;
    const browser: FolderBrowser = {
      startupFolder: async () => null,
      pickFolder: async () => "/pics",
      scanFolder: async (path) => {
        expect(path).toBe("/pics");
        return { photos, reviewWarning: null };
      },
      thumbnail: async () => ({ jpegBase64: "QUFB", width: 4, height: 2 }),
      noteStatus: async (next) => {
        status = next;
      },
    };
    render(<App browser={browser} />);
    fireEvent.click(screen.getByRole("button", { name: "Choose folder" }));
    await waitFor(() => expect(screen.getByTestId("focus-summary").textContent).toContain("a.jpg"));
    expect(screen.getByRole("heading", { name: "pics" })).toBeInTheDocument();
    await waitFor(() => expect(status?.thumbnailBytes).toBeGreaterThan(0));
    expect(status).toMatchObject({ count: 2, firstName: "a.jpg" });
    const grid = screen.getByRole("grid");
    fireEvent.keyDown(grid, { key: "k" });
    expect(screen.getByTestId("focus-summary").textContent).toContain("keep");
    fireEvent.keyDown(grid, { key: "ArrowRight" });
    fireEvent.keyDown(grid, { key: "2" });
    expect(screen.getByTestId("focus-summary").textContent).toContain("nested/b.png");
    expect(screen.getByTestId("focus-summary").textContent).toContain("rating 2");
  });

  it("shows how far a slow scan is and lets the user stop it", async () => {
    const photo: ScannedPhoto = { name: "a.jpg", relativePath: "a.jpg", path: "/nas/a.jpg", bytes: 10, modifiedUnixMs: 1, extension: "jpg" };
    let report: (progress: { phase: "listing" | "reading" | "analyzing"; done: number; total: number }) => void = () => {};
    let finish: (scan: FolderScan) => void = () => {};
    let fail: (error: Error) => void = () => {};
    const cancelScan = vi.fn(async () => fail(new Error("the scan was cancelled")));
    const browser: FolderBrowser = {
      startupFolder: async () => null,
      pickFolder: async () => "/nas",
      scanFolder: (_path, onProgress) => {
        report = onProgress ?? report;
        return new Promise<FolderScan>((resolve, reject) => {
          finish = resolve;
          fail = reject;
        });
      },
      cancelScan,
      thumbnail: async () => ({ jpegBase64: "QUFB", width: 4, height: 2 }),
    };
    render(<App browser={browser} />);
    fireEvent.click(screen.getByRole("button", { name: "Choose folder" }));
    const status = await screen.findByTestId("scan-status");
    expect(status).toHaveTextContent("Scanning nas…");
    expect(status).toHaveTextContent("Connecting to the folder…");
    act(() => report({ phase: "listing", done: 1200, total: 0 }));
    expect(status).toHaveTextContent("Finding photos… 1,200 found");
    act(() => report({ phase: "reading", done: 300, total: 1200 }));
    expect(status).toHaveTextContent("Reading photo details… 300 of 1,200");
    expect(screen.getByRole("progressbar", { name: "Scan progress" })).toBeInTheDocument();

    act(() => report({ phase: "analyzing", done: 401, total: 1200 }));
    expect(status).toHaveTextContent("Analyzing photos… 401 of 1,200");

    // Stopping frees the window at once and never shows the engine's cancellation as an error.
    fireEvent.click(screen.getByRole("button", { name: "Stop scanning" }));
    expect(cancelScan).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByTestId("scan-status")).not.toBeInTheDocument());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Choose folder" })).toBeEnabled();

    // The next scan runs to the end and the panel leaves with it.
    fireEvent.click(screen.getByRole("button", { name: "Choose folder" }));
    await screen.findByTestId("scan-status");
    await act(async () => finish({ photos: [photo], reviewWarning: null }));
    await waitFor(() => expect(screen.getByTestId("focus-summary").textContent).toContain("a.jpg"));
    expect(screen.queryByTestId("scan-status")).not.toBeInTheDocument();
  });

  it("restores saved reviews, writes changes, undoes them, and opens a large preview", async () => {
    const photos: ScannedPhoto[] = [
      {
        name: "a.jpg",
        relativePath: "a.jpg",
        path: "/pics/a.jpg",
        bytes: 10,
        modifiedUnixMs: 1,
        extension: "jpg",
        rating: 4,
        mark: "keep",
      },
    ];
    const saved: Array<{ path: string; rating: number; mark: string }> = [];
    let previewPath = "";
    const browser: FolderBrowser = {
      startupFolder: async () => "/pics",
      pickFolder: async () => null,
      scanFolder: async () => ({ photos, reviewWarning: null }) satisfies FolderScan,
      thumbnail: async () => ({ jpegBase64: "QUFB", width: 4, height: 2 }),
      preview: async (path) => {
        previewPath = path;
        return { jpegBase64: "QUJD", width: 1600, height: 900 };
      },
      saveReview: async (path, rating, mark) => {
        saved.push({ path, rating, mark });
      },
    };
    render(<App browser={browser} />);
    await waitFor(() => expect(screen.getByTestId("focus-summary").textContent).toContain("rating 4"));
    expect(screen.getByTestId("focus-summary").textContent).toContain("keep");
    const grid = screen.getByRole("grid");
    fireEvent.keyDown(grid, { key: "2" });
    await waitFor(() => expect(saved).toEqual([{ path: "/pics/a.jpg", rating: 2, mark: "keep" }]));
    fireEvent.keyDown(grid, { key: "z", ctrlKey: true });
    await waitFor(() =>
      expect(saved).toEqual([
        { path: "/pics/a.jpg", rating: 2, mark: "keep" },
        { path: "/pics/a.jpg", rating: 4, mark: "keep" },
      ]),
    );
    expect(screen.getByTestId("focus-summary").textContent).toContain("rating 4");
    fireEvent.keyDown(grid, { key: "Enter" });
    const dialog = await screen.findByRole("dialog", { name: "Photo preview" });
    expect(previewPath).toBe("/pics/a.jpg");
    await waitFor(() =>
      expect(dialog.querySelector("img")).toHaveAttribute("src", "data:image/jpeg;base64,QUJD"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog", { name: "Photo preview" })).not.toBeInTheDocument();
  });

  it("confirms before moving trash marks and undoes the move", async () => {
    const photos: ScannedPhoto[] = [
      {
        name: "a.jpg",
        relativePath: "a.jpg",
        path: "/pics/a.jpg",
        bytes: 1536,
        modifiedUnixMs: 10,
        extension: "jpg",
      },
      {
        name: "b.png",
        relativePath: "b.png",
        path: "/pics/b.png",
        bytes: 20,
        modifiedUnixMs: 11,
        extension: "png",
      },
    ];
    const saved: string[] = [];
    let committed: Array<{ path: string; permanent: boolean }> = [];
    let restored: string[] = [];
    const browser: FolderBrowser = {
      startupFolder: async () => "/pics",
      pickFolder: async () => null,
      scanFolder: async () => ({ photos, reviewWarning: null }),
      thumbnail: async () => ({ jpegBase64: "QUFB", width: 4, height: 2 }),
      saveReview: async (path, _rating, mark) => {
        saved.push(`${path}:${mark}`);
      },
      planTrash: async (files) => ({ trashLabel: "Trash", local: files, permanent: [] }),
      commitTrash: async (files) => {
        committed = files.map((file) => ({ path: file.path, permanent: file.permanent }));
        return {
          moved: files.map((file) => ({ path: file.path, trashPath: `/.Trash/${file.path}` })),
          deleted: [],
          missing: [],
          failures: [],
        };
      },
      restoreTrash: async (entries) => {
        restored = entries.map((entry) => entry.path);
        return { restored: entries.map((entry) => entry.path), failures: [] };
      },
    };
    render(<App browser={browser} />);
    await waitFor(() => expect(screen.getByTestId("focus-summary").textContent).toContain("a.jpg"));
    const move = screen.getByRole("button", { name: "Move marked to Trash" });
    expect(move).toBeDisabled();
    fireEvent.keyDown(screen.getByRole("grid"), { key: "Backspace" });
    expect(screen.getByTestId("focus-summary").textContent).toContain("trash");
    await waitFor(() => expect(move).toBeEnabled());
    fireEvent.click(move);
    const dialog = await screen.findByRole("alertdialog", { name: "Move 1 photo to Trash?" });
    expect(dialog).toHaveTextContent("1.5 KB");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog", { name: "Move 1 photo to Trash?" })).not.toBeInTheDocument();
    expect(committed).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Move marked to Trash" }));
    await screen.findByRole("alertdialog", { name: "Move 1 photo to Trash?" });
    fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
    await waitFor(() => expect(screen.getByTestId("focus-summary").textContent).toContain("b.png"));
    expect(committed).toEqual([{ path: "/pics/a.jpg", permanent: false }]);
    expect(saved).toContain("/pics/a.jpg:trash");
    expect(screen.getByText("1 photo moved to the Trash.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(screen.getByTestId("focus-summary").textContent).toContain("a.jpg"));
    expect(restored).toEqual(["/pics/a.jpg"]);
    expect(screen.getByTestId("focus-summary").textContent).toContain("none");
    expect(screen.getByText("Restored 1 photo to the original folder.")).toBeInTheDocument();
  });

  it("shows a cached bird score and identifies the next photo", async () => {
    const cached = {
      path: "/pics/a.jpg",
      label: "Yellow-vented Bulbul",
      level: "species",
      confidence: 0.99,
      detectorScore: 0.9,
      qualityScore: 92,
      focusScore: 95,
      exposureScore: 90,
      subjectSizeScore: 80,
      recommended: true,
    };
    const photos: ScannedPhoto[] = [
      {
        name: "a.jpg",
        relativePath: "a.jpg",
        path: "/pics/a.jpg",
        bytes: 10,
        modifiedUnixMs: 1,
        extension: "jpg",
      },
      {
        name: "b.png",
        relativePath: "nested/b.png",
        path: "/pics/nested/b.png",
        bytes: 12,
        modifiedUnixMs: 2,
        extension: "png",
      },
    ];
    const identified: string[] = [];
    const browser: FolderBrowser = {
      startupFolder: async () => "/pics",
      pickFolder: async () => null,
      scanFolder: async () => ({ photos, reviewWarning: null, birds: [cached] }),
      thumbnail: async () => ({ jpegBase64: "QUFB", width: 4, height: 2 }),
      preview: async () => ({ jpegBase64: "QUJD", width: 800, height: 600 }),
      birdStatus: async () => ({ ready: true, detail: "Bird identification is ready (singapore)" }),
      identifyPhoto: async (path) => {
        identified.push(path);
        return {
          path,
          label: "Collared Kingfisher",
          level: "species",
          confidence: 0.97,
          detectorScore: 0.91,
          qualityScore: 91,
          focusScore: 94,
          exposureScore: 88,
          subjectSizeScore: 76,
          recommended: false,
        };
      },
    };
    render(<App browser={browser} />);
    await waitFor(() => expect(screen.getByTestId("focus-summary").textContent).toContain("a.jpg"));
    const grid = screen.getByRole("grid");
    fireEvent.keyDown(grid, { key: "Enter" });
    const dialog = await screen.findByRole("dialog", { name: "Photo preview" });
    expect(dialog).toHaveTextContent("Recommended · Yellow-vented Bulbul · 99%");
    expect(dialog).toHaveTextContent("Technical quality 92 / 100 · Sharpness 95 · Exposure 90 · Bird detail 80");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await chooseSmartRecognition("Bird identification");
    await waitFor(() => expect(identified).toEqual(["/pics/nested/b.png"]));
    expect(screen.getByText(/Identified 1 photo/)).toBeInTheDocument();
    fireEvent.keyDown(grid, { key: "ArrowRight" });
    fireEvent.keyDown(grid, { key: "Enter" });
    const next = await screen.findByRole("dialog", { name: "Photo preview" });
    expect(next).toHaveTextContent("Collared Kingfisher · 97%");
    expect(next).toHaveTextContent("Technical quality 91 / 100 · Sharpness 94 · Exposure 88 · Bird detail 76");
  });

  it("filters the grid from the sidebar and reloads the folder", async () => {
    const photos: ScannedPhoto[] = [
      {
        name: "a.jpg",
        relativePath: "a.jpg",
        path: "/pics/a.jpg",
        bytes: 10,
        modifiedUnixMs: 1,
        extension: "jpg",
        mark: "keep",
      },
      {
        name: "b.png",
        relativePath: "b.png",
        path: "/pics/b.png",
        bytes: 12,
        modifiedUnixMs: 2,
        extension: "png",
      },
      {
        name: "c.jpg",
        relativePath: "c.jpg",
        path: "/pics/c.jpg",
        bytes: 8,
        modifiedUnixMs: 3,
        extension: "jpg",
        mark: "trash",
      },
    ];
    let scans = 0;
    const saved: Array<{ path: string; rating: number; mark: string }> = [];
    const browser: FolderBrowser = {
      startupFolder: async () => null,
      pickFolder: async () => "/pics",
      scanFolder: async () => {
        scans += 1;
        return {
          photos,
          reviewWarning: null,
          birds: [
            {
              path: "/pics/a.jpg",
              label: "Collared Kingfisher",
              level: "species",
              confidence: 0.99,
              detectorScore: 0.9,
              qualityScore: 92,
              focusScore: 95,
              exposureScore: 90,
              subjectSizeScore: 80,
              recommended: true,
            },
            {
              path: "/pics/b.png",
              label: "Yellow-vented Bulbul",
              level: "species",
              confidence: 0.91,
              detectorScore: 0.8,
              qualityScore: 70,
              focusScore: 70,
              exposureScore: 70,
              subjectSizeScore: 70,
              recommended: false,
            },
          ],
        };
      },
      thumbnail: async () => ({ jpegBase64: "QUFB", width: 4, height: 2 }),
      saveReview: async (path, rating, mark) => {
        saved.push({ path, rating, mark });
      },
    };
    render(<App browser={browser} />);
    const sidebar = screen.getByTestId("sidebar");
    expect(within(sidebar).getByText("Still")).toBeInTheDocument();
    expect(within(sidebar).getByRole("button", { name: "Favorites" })).toBeDisabled();
    fireEvent.click(within(sidebar).getByRole("button", { name: "Choose folder" }));
    await waitFor(() => expect(screen.getByRole("grid")).toHaveAttribute("data-photo-count", "3"));
    expect(within(sidebar).getByRole("button", { name: "All photos" })).toHaveTextContent("3");
    expect(within(sidebar).getByRole("button", { name: "Favorites" })).toHaveTextContent("1");
    expect(within(sidebar).getByRole("button", { name: "For Trash" })).toHaveTextContent("1");
    expect(within(sidebar).getByRole("button", { name: "Recommended shots" })).toHaveTextContent("1");
    expect(within(sidebar).getByRole("button", { name: "Collared Kingfisher" })).toHaveTextContent("1");

    fireEvent.click(within(sidebar).getByRole("button", { name: "Favorites" }));
    expect(screen.getByRole("grid")).toHaveAttribute("data-photo-count", "1");
    expect(screen.getByRole("heading", { name: "Favorites" })).toBeInTheDocument();
    expect(screen.getByTestId("focus-summary")).toHaveTextContent("a.jpg");
    fireEvent.keyDown(screen.getByRole("grid"), { key: "3" });
    await waitFor(() => expect(saved).toEqual([{ path: "/pics/a.jpg", rating: 3, mark: "keep" }]));

    fireEvent.click(within(sidebar).getByRole("button", { name: "Yellow-vented Bulbul" }));
    expect(screen.getByRole("grid")).toHaveAttribute("data-photo-count", "1");
    expect(screen.getByTestId("focus-summary")).toHaveTextContent("b.png");
    fireEvent.click(within(sidebar).getByRole("button", { name: "Yellow-vented Bulbul" }));
    expect(screen.getByRole("grid")).toHaveAttribute("data-photo-count", "3");

    fireEvent.click(within(sidebar).getByRole("button", { name: "Recommended shots" }));
    expect(screen.getByRole("grid")).toHaveAttribute("data-photo-count", "1");
    expect(screen.getByTestId("focus-summary")).toHaveTextContent("a.jpg");

    fireEvent.click(within(sidebar).getByRole("button", { name: "For Trash" }));
    expect(screen.getByRole("grid")).toHaveAttribute("data-photo-count", "1");
    expect(screen.getByTestId("focus-summary")).toHaveTextContent("c.jpg");

    fireEvent.click(within(sidebar).getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(scans).toBe(2));
    expect(screen.getByRole("heading", { name: "For Trash" })).toBeInTheDocument();
    expect(screen.getByRole("grid")).toHaveAttribute("data-photo-count", "1");
  });

  it("shows best-shot progress in the sidebar while identifying", async () => {
    let release: (insight: BirdInsight) => void = () => {};
    const browser: FolderBrowser = {
      startupFolder: async () => "/pics",
      pickFolder: async () => null,
      scanFolder: async () => ({
        photos: [
          {
            name: "a.jpg",
            relativePath: "a.jpg",
            path: "/pics/a.jpg",
            bytes: 10,
            modifiedUnixMs: 1,
            extension: "jpg",
          },
        ],
        reviewWarning: null,
      }),
      thumbnail: async () => ({ jpegBase64: "QUFB", width: 4, height: 2 }),
      birdStatus: async () => ({ ready: true, detail: "ready" }),
      identifyPhoto: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    };
    render(<App browser={browser} />);
    await waitFor(() => expect(screen.getByTestId("focus-summary")).toHaveTextContent("a.jpg"));
    await chooseSmartRecognition("Find best shots");
    const progress = await screen.findByTestId("best-shot-progress");
    expect(progress).toHaveTextContent("Checked 0 of 1 photos…");
    expect(screen.getByRole("progressbar", { name: "Smart recognition progress" })).toBeInTheDocument();
    release({
      path: "/pics/a.jpg",
      label: "Collared Kingfisher",
      level: "species",
      confidence: 0.97,
      detectorScore: 0.91,
      qualityScore: 91,
      focusScore: 94,
      exposureScore: 88,
      subjectSizeScore: 76,
      recommended: true,
    });
    await waitFor(() => expect(screen.queryByTestId("best-shot-progress")).not.toBeInTheDocument());
    expect(screen.getByText(/Analyzed 1 photo\. Recommended shots: 1\. Recommended for deletion: 0\./)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Recommended shots" })).toHaveTextContent("1");
    // Find best shots ends in the album it filled.
    expect(screen.getByRole("button", { name: "Recommended shots" })).toHaveAttribute("aria-current", "page");
  });

  it("identifies birds from Smart recognition without leaving the current view", async () => {
    const browser: FolderBrowser = {
      startupFolder: async () => "/pics",
      pickFolder: async () => null,
      scanFolder: async () => ({
        photos: [{ name: "a.jpg", relativePath: "a.jpg", path: "/pics/a.jpg", bytes: 10, modifiedUnixMs: 1, extension: "jpg" }],
        reviewWarning: null,
      }),
      thumbnail: async () => ({ jpegBase64: "QUFB", width: 4, height: 2 }),
      birdStatus: async () => ({ ready: true, detail: "ready" }),
      identifyPhoto: async (path) => ({
        path,
        label: "Collared Kingfisher",
        level: "species",
        confidence: 0.97,
        detectorScore: 0.91,
        qualityScore: 91,
        focusScore: 94,
        exposureScore: 88,
        subjectSizeScore: 76,
        recommended: true,
      }),
    };
    render(<App browser={browser} />);
    await waitFor(() => expect(screen.getByTestId("focus-summary")).toHaveTextContent("a.jpg"));
    await chooseSmartRecognition("Bird identification");
    const notice = await screen.findByText(/Identified 1 photo\./);
    expect(notice).not.toHaveTextContent("Recommended");
    expect(screen.getByRole("button", { name: "Recommended shots" })).toHaveTextContent("1");
    expect(screen.getByRole("button", { name: "All photos" })).toHaveAttribute("aria-current", "page");
  });
  it.each([
    ["Find best shots", "best", "Bird identification", "identify"],
    ["Bird identification", "identify", "Find best shots", "best"],
    ["Bird identification", "identify", "Both", "both"],
    ["Find best shots", "best", "Both", "both"],
    ["Both", "both", "Both", "both"],
  ] as const)("runs %s (%s), then %s (%s) with independent completion", async (firstLabel, firstMode, secondLabel, secondMode) => {
    let result: BirdInsight | undefined;
    const identifyPhoto = vi.fn(async (path: string, mode = "both") => {
      result = {
        path, label: "Bird detected", level: "unknown", confidence: 0, detectorScore: 0.9,
        speciesAnalyzed: result?.speciesAnalyzed === true || mode !== "best",
        qualityScore: mode === "identify" ? result?.qualityScore ?? null : 70,
        focusScore: null, exposureScore: null, subjectSizeScore: null, recommended: false,
      };
      return result;
    });
    const birdStatus = vi.fn(async () => ({ ready: true, detail: "ready" }));
    const browser: FolderBrowser = {
      startupFolder: async () => "/pics", pickFolder: async () => null,
      scanFolder: async () => ({ photos: [{ name: "a.jpg", relativePath: "a.jpg", path: "/pics/a.jpg", bytes: 10, modifiedUnixMs: 1, extension: "jpg" }], reviewWarning: null, birds: result ? [result] : [] }),
      thumbnail: async () => ({ jpegBase64: "QUFB", width: 4, height: 2 }),
      birdStatus, identifyPhoto,
    };
    render(<App browser={browser} />);
    await screen.findByRole("grid");
    await chooseSmartRecognition(firstLabel);
    await waitFor(() => expect(identifyPhoto).toHaveBeenCalledWith("/pics/a.jpg", firstMode, { folder: "/pics", region: undefined }));
    expect(birdStatus).toHaveBeenCalledWith(firstMode);
    await waitFor(() => expect(screen.queryByTestId("best-shot-progress")).not.toBeInTheDocument());
    // Completion survives reopening the folder.
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await screen.findByRole("grid");
    await chooseSmartRecognition(secondLabel);
    if (firstMode === "both") {
      await screen.findByText(/Every photo in this folder already has the selected analysis\./);
      expect(identifyPhoto).toHaveBeenCalledTimes(1);
    } else {
      await waitFor(() => expect(identifyPhoto).toHaveBeenCalledTimes(2));
      expect(identifyPhoto).toHaveBeenLastCalledWith("/pics/a.jpg", secondMode, { folder: "/pics", region: undefined });
    }
  });

});
