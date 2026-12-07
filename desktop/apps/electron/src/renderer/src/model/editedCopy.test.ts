import { expect, it } from "vitest";
import { editedCopyPath } from "./editedCopy";

it("saves beside the source, including nested folders and Windows paths", () => {
  expect(editedCopyPath("/photos/trip/bird.heic", " Bird edited ", "jpeg")).toBe("/photos/trip/Bird edited.jpg");
  expect(editedCopyPath("C:\\photos\\bird.heic", "bird.png", "png")).toBe("C:\\photos\\bird.png");
  expect(editedCopyPath("/bird.heic", "bird.jpg", "tiff")).toBe("/bird.tiff");
});

it.each(["", "..", "../bird", "sub/bird", "sub\\bird", "bad:name", "NUL", "bad."])("rejects invalid filename %s", name => {
  expect(() => editedCopyPath("/photos/bird.jpg", name, "jpeg")).toThrow();
});
