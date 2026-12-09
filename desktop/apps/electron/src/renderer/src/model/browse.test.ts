import { describe, expect, it } from "vitest";
import { applyShortcut, focusSummary } from "./shortcuts";
import { addScannedPhotos, createThumbnailLoader, errorMessage, folderTitle, gridFromPhotos, photoCountLabel, settleScannedPhotos, type ScannedPhoto } from "./browse";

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

describe("scanned folder grid", () => {
  it("keeps review marks on the scanned file names", () => {
    const restored = gridFromPhotos([{ ...photos[0], rating: 4, mark: "keep" }, photos[1]]);
    expect(restored.ratings[0]).toBe(4);
    expect(restored.marks[0]).toBe("keep");
    expect(restored.marks[1]).toBe("none");
    const rated = applyShortcut(gridFromPhotos(photos), { key: "5", repeat: false });
    expect(focusSummary(rated)).toContain("a.jpg");
    expect(focusSummary(rated)).toContain("rating 5");
    const next = applyShortcut(rated, { key: "ArrowRight", repeat: false });
    const kept = applyShortcut(next, { key: "k", repeat: false });
    expect(focusSummary(kept)).toContain("nested/b.png");
    expect(focusSummary(kept)).toContain("keep");
  });

  it("adds the photos a running scan finishes without moving focus, selection, or the preview", () => {
    const later: ScannedPhoto = { ...photos[0], name: "c.jpg", relativePath: "c.jpg", path: "/pics/c.jpg", rating: 3, mark: "trash" };
    const showing = { ...gridFromPhotos(photos), focus: 1, preview: true, selected: [false, true] };
    const grown = addScannedPhotos(showing, [later, photos[0]]);
    expect(grown.paths).toEqual(["/pics/a.jpg", "/pics/nested/b.png", "/pics/c.jpg"]);
    expect([grown.count, grown.focus, grown.preview]).toEqual([3, 1, true]);
    expect(grown.selected).toEqual([false, true, false]);
    expect([grown.ratings[2], grown.marks[2]]).toEqual([3, "trash"]);
    // Photos it already holds change nothing.
    expect(addScannedPhotos(grown, photos)).toBe(grown);
  });

  it("settles on the finished scan's order, keeping what was done to the photos already shown", () => {
    const later: ScannedPhoto = { ...photos[0], name: "0.jpg", relativePath: "0.jpg", path: "/pics/0.jpg", rating: 1 };
    // Shown out of order while the scan ran, then rated and selected.
    const showing = { ...gridFromPhotos([photos[1], photos[0]]), focus: 0, preview: true, ratings: [5, 0], selected: [true, false] };
    const settled = settleScannedPhotos(showing, [later, { ...photos[0], rating: 2 }, { ...photos[1], rating: 0 }]);
    expect(settled.paths).toEqual(["/pics/0.jpg", "/pics/a.jpg", "/pics/nested/b.png"]);
    // The window's values win over the scan's for photos it held; a new photo takes the scan's.
    expect(settled.ratings).toEqual([1, 0, 5]);
    expect(settled.selected).toEqual([false, false, true]);
    expect([settled.focus, settled.preview]).toEqual([2, true]);
    // A focused photo that is gone closes the preview instead of showing another.
    const gone = settleScannedPhotos(showing, [later]);
    expect([gone.focus, gone.preview]).toEqual([0, false]);
  });

  it("labels a folder and a single photo", () => {
    expect(folderTitle("/Users/me/Birds")).toBe("Birds");
    expect(folderTitle("C:\\Photos\\Yard")).toBe("Yard");
    expect(photoCountLabel(1)).toBe("1 photo");
    expect(photoCountLabel(2)).toBe("2 photos");
    expect(errorMessage("could not read the folder")).toBe("could not read the folder");
  });

  it("loads at most four thumbnails at once and reuses a path", async () => {
    let started = 0;
    const release: Array<(thumb: { jpegBase64: string; width: number; height: number }) => void> = [];
    const load = createThumbnailLoader(
      (path) =>
        new Promise((resolve) => {
          started += 1;
          release.push(resolve);
        }).then(() => ({ jpegBase64: path, width: 1, height: 1 })),
    );
    const pending = ["a", "b", "c", "d", "e"].map((path) => load(path));
    await Promise.resolve();
    expect(started).toBe(4);
    expect(load("a")).toBe(pending[0]);
    const finish = release.shift();
    finish?.({ jpegBase64: "a", width: 1, height: 1 });
    for (let step = 0; step < 5 && started < 5; step += 1) await Promise.resolve();
    expect(started).toBe(5);
    while (release.length > 0) release.shift()?.({ jpegBase64: "x", width: 1, height: 1 });
    const urls = await Promise.all(pending);
    expect(urls[0]).toBe("data:image/jpeg;base64,a");
    expect(urls[4]).toBe("data:image/jpeg;base64,e");
  });
});
