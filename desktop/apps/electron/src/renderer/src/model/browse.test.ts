import { describe, expect, it } from "vitest";
import { applyShortcut, focusSummary } from "./shortcuts";
import { createThumbnailLoader, errorMessage, folderTitle, gridFromPhotos, photoCountLabel, type ScannedPhoto } from "./browse";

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
