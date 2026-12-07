import { expect, it } from "vitest";
import { editedCopyFilename, editedCopyPath, exportExtension, isInsideFolder, isSamePath, originalOverwriteFormat } from "./editedCopy";

it("saves beside the source, including nested folders and Windows paths", () => {
  expect(editedCopyPath("/photos/trip/bird.heic", " Bird edited ", "jpeg")).toBe("/photos/trip/Bird edited.jpg");
  expect(editedCopyPath("C:\\photos\\bird.heic", "bird.png", "png")).toBe("C:\\photos\\bird.png");
  expect(editedCopyPath("/bird.heic", "bird.jpg", "tiff")).toBe("/bird.tiff");
  expect(editedCopyFilename(" Bird edited ", "jpeg")).toBe("Bird edited.jpg");
  expect(exportExtension("jpeg")).toBe("jpg");
  expect(exportExtension("png")).toBe("png");
});

it.each(["", "..", "../bird", "sub/bird", "sub\\bird", "bad:name", "NUL", "bad."])("rejects invalid filename %s", name => {
  expect(() => editedCopyPath("/photos/bird.jpg", name, "jpeg")).toThrow();
  expect(() => editedCopyFilename(name, "jpeg")).toThrow();
});

it("identifies writable original formats for in-place overwrite", () => {
  expect(originalOverwriteFormat("/photos/bird.jpg")).toBe("jpeg");
  expect(originalOverwriteFormat("BIRD.JPEG")).toBe("jpeg");
  expect(originalOverwriteFormat("bird.png")).toBe("png");
  expect(originalOverwriteFormat("bird.TIF")).toBe("tiff");
  expect(originalOverwriteFormat("bird.tiff")).toBe("tiff");
  expect(originalOverwriteFormat("bird.heic")).toBeNull();
  expect(originalOverwriteFormat("bird.nef")).toBeNull();
  expect(originalOverwriteFormat("bird")).toBeNull();
});

it("compares normalized paths and folder containment", () => {
  expect(isSamePath("/photos/a/", "/photos/a")).toBe(true);
  expect(isSamePath("C:\\photos\\a.jpg", "C:/photos/a.jpg")).toBe(true);
  expect(isSamePath("/photos/a.jpg", "/photos/b.jpg")).toBe(false);
  expect(isInsideFolder("/photos/trip/a.jpg", "/photos")).toBe(true);
  expect(isInsideFolder("C:\\photos\\a.jpg", "C:\\photos\\")).toBe(true);
  expect(isInsideFolder("/photos-extra/a.jpg", "/photos")).toBe(false);
  expect(isInsideFolder("/photos", "/photos")).toBe(false);
});
