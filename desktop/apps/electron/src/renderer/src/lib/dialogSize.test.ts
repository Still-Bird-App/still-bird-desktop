import { beforeEach, describe, expect, it } from "vitest";
import { chosenAfterDrag, resizedDialog, storeDialogSize, storedDialogSize, type SizeLimits } from "./dialogSize";
import { shareImageName } from "@/model/shareCard";

const limits: SizeLimits = { minWidth: 360, minHeight: 200, maxWidth: 1248, maxHeight: 768 };
const start = { width: 600, height: 400 };

describe("dialog resizing", () => {
  it("keeps the dialog centered, so the dragged edge follows the pointer", () => {
    // Each side moves by the drag distance, so the size changes by twice that.
    expect(resizedDialog(start, { x: 1, y: 0 }, 50, 999, limits)).toEqual({ width: 700, height: 400 });
    expect(resizedDialog(start, { x: -1, y: 0 }, -50, 0, limits)).toEqual({ width: 700, height: 400 });
    expect(resizedDialog(start, { x: 0, y: 1 }, 999, -30, limits)).toEqual({ width: 600, height: 340 });
    expect(resizedDialog(start, { x: 0, y: -1 }, 0, -30, limits)).toEqual({ width: 600, height: 460 });
    expect(resizedDialog(start, { x: 1, y: 1 }, 20, 20, limits)).toEqual({ width: 640, height: 440 });
    expect(resizedDialog(start, { x: -1, y: 1 }, 20, 20, limits)).toEqual({ width: 560, height: 440 });
  });

  it("stops at the dialog's minimum and the window's free space", () => {
    expect(resizedDialog(start, { x: 1, y: 1 }, -900, -900, limits)).toEqual({ width: 360, height: 200 });
    expect(resizedDialog(start, { x: 1, y: 1 }, 900, 900, limits)).toEqual({ width: 1248, height: 768 });
    // A window smaller than the minimum keeps the minimum, like CSS min-width.
    expect(resizedDialog(start, { x: 1, y: 0 }, 0, 0, { ...limits, maxWidth: 300 }).width).toBe(360);
  });

  it("lands on even sizes so a centered dialog stays on whole pixels", () => {
    expect(resizedDialog(start, { x: 1, y: 1 }, 10.4, 10.6, limits)).toEqual({ width: 620, height: 422 });
  });

  it("changes only the axes being dragged", () => {
    const next = { width: 700, height: 500 };
    expect(chosenAfterDrag(null, { x: 1, y: 0 }, next)).toEqual({ width: 700, height: undefined });
    expect(chosenAfterDrag({ width: 640 }, { x: 0, y: 1 }, next)).toEqual({ width: 640, height: 500 });
    expect(chosenAfterDrag({ width: 640, height: 480 }, { x: -1, y: -1 }, next)).toEqual(next);
  });
});

describe("remembered dialog sizes", () => {
  beforeEach(() => localStorage.removeItem("still.dialogSizes"));

  it("remembers each dialog's size separately and forgets it on reset", () => {
    expect(storedDialogSize("share")).toBeNull();
    storeDialogSize("share", { width: 900, height: 640 });
    storeDialogSize("settings", { width: 560 });
    expect(storedDialogSize("share")).toEqual({ width: 900, height: 640 });
    expect(storedDialogSize("settings")).toEqual({ width: 560, height: undefined });
    storeDialogSize("share", null);
    expect(storedDialogSize("share")).toBeNull();
    expect(storedDialogSize("settings")).toEqual({ width: 560, height: undefined });
  });

  it("ignores damaged or unexpected saved values", () => {
    localStorage.setItem("still.dialogSizes", "not json");
    expect(storedDialogSize("share")).toBeNull();
    localStorage.setItem("still.dialogSizes", JSON.stringify({ share: { width: -4, height: "tall" }, preview: [1, 2] }));
    expect(storedDialogSize("share")).toBeNull();
    expect(storedDialogSize("preview")).toBeNull();
    localStorage.setItem("still.dialogSizes", JSON.stringify([{ width: 900 }]));
    storeDialogSize("share", { width: 900.4 });
    expect(JSON.parse(localStorage.getItem("still.dialogSizes")!)).toEqual({ share: { width: 900 } });
  });
});

describe("share image names", () => {
  it("adds the app's name after the original name", () => {
    expect(shareImageName("/Users/me/Birds/IMG_1234.CR3")).toBe("IMG_1234_Still Bird.jpg");
    expect(shareImageName("C:\\Photos\\DSC_0001.JPG")).toBe("DSC_0001_Still Bird.jpg");
    expect(shareImageName("/photos/kingfisher.final.jpeg")).toBe("kingfisher.final_Still Bird.jpg");
    expect(shareImageName("/photos/no-extension")).toBe("no-extension_Still Bird.jpg");
    expect(shareImageName("/photos/.hidden")).toBe(".hidden_Still Bird.jpg");
  });
});
