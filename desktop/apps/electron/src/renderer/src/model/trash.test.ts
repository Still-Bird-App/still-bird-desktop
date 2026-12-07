import { describe, expect, it } from "vitest";
import { gridFromPhotos, type ScannedPhoto, type TrashPlan } from "./browse";
import { createGrid } from "./shortcuts";
import { fileSize, insertPhotos, removePhotos, trashCandidates, trashConfirmation, trashResultMessage } from "./trash";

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
    relativePath: "nested/b.png",
    path: "/pics/nested/b.png",
    bytes: 20,
    modifiedUnixMs: 11,
    extension: "png",
  },
];

describe("trash confirmation", () => {
  it("describes a local move, a permanent delete, and a mixed batch", () => {
    const local: TrashPlan = { trashLabel: "Trash", local: [{ path: "/pics/a.jpg", bytes: 1536, modifiedUnixMs: 10 }], permanent: [] };
    expect(trashConfirmation(local)).toMatchObject({
      title: "Move 1 photo to Trash?",
      action: "Move to Trash",
    });
    expect(trashConfirmation(local)?.message).toContain("1.5 KB");
    expect(trashConfirmation(local)?.message).toContain("undo this in Still Bird");

    const remote: TrashPlan = {
      trashLabel: "Recycle Bin",
      local: [],
      permanent: [
        { path: "/pics/a.jpg", bytes: 10, modifiedUnixMs: 1 },
        { path: "/pics/b.jpg", bytes: 10, modifiedUnixMs: 1 },
      ],
    };
    const remoteCopy = trashConfirmation(remote);
    expect(remoteCopy?.title).toBe("Permanently delete 2 photos?");
    expect(remoteCopy?.action).toBe("Delete Permanently");
    expect(remoteCopy?.message).toContain("cannot be restored with Undo");
    expect(remoteCopy?.message).toContain("Recycle Bin");

    const mixed = trashConfirmation({
      trashLabel: "Trash",
      local: [{ path: "/pics/a.jpg", bytes: 10, modifiedUnixMs: 1 }],
      permanent: [{ path: "/pics/b.jpg", bytes: 10, modifiedUnixMs: 1 }],
    });
    expect(mixed?.title).toBe("Remove 2 photos?");
    expect(mixed?.action).toBe("Delete and Move to Trash");
    expect(mixed?.message).toContain("1 photo is on a drive without the Trash");
    expect(mixed?.message).toContain("other 1 photo will move");
    expect(trashConfirmation({ trashLabel: "Trash", local: [], permanent: [] })).toBeNull();
    expect(fileSize(1)).toBe("1 byte");
  });

  it("removes moved photos and can put them back in folder order", () => {
    const state = gridFromPhotos(photos);
    const stamps = new Map([
      ["/pics/a.jpg", { bytes: 1536, modifiedUnixMs: 10, relativePath: "a.jpg", extension: "jpg" }],
      ["/pics/nested/b.png", { bytes: 20, modifiedUnixMs: 11, relativePath: "nested/b.png", extension: "png" }],
    ]);
    expect(trashCandidates({ ...state, marks: ["trash", "keep"] }, stamps)).toEqual([
      { path: "/pics/a.jpg", bytes: 1536, modifiedUnixMs: 10 },
    ]);
    const removed = removePhotos(state, ["/pics/a.jpg"]);
    expect(removed.state.count).toBe(1);
    expect(removed.state.names).toEqual(["nested/b.png"]);
    expect(removed.state.focus).toBe(0);
    const restored = insertPhotos(removed.state, [
      { ...photos[0], rating: 4, mark: "none" },
    ]);
    expect(restored.names).toEqual(["a.jpg", "nested/b.png"]);
    expect(restored.ratings[0]).toBe(4);
    expect(restored.marks[0]).toBe("none");
    expect(restored.focus).toBe(0);
    expect(
      trashResultMessage(
        { moved: [{ path: "/pics/a.jpg", trashPath: "/.Trash/a.jpg" }], deleted: [], missing: [], failures: [] },
        "Trash",
      ),
    ).toBe("1 photo moved to the Trash.");
    expect(trashCandidates(createGrid(0), stamps)).toEqual([]);
  });
});
