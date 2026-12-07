import { describe, expect, it } from "vitest";
import { livePhotoPaths } from "./livePhoto";

describe("Live Photo file names", () => {
  it("puts the movie beside the photo under the same name", () => {
    expect(livePhotoPaths("/Users/me/Pictures/IMG_1234_Still Bird.jpg")).toEqual({
      photo: "/Users/me/Pictures/IMG_1234_Still Bird.jpg",
      movie: "/Users/me/Pictures/IMG_1234_Still Bird.mov",
    });
    expect(livePhotoPaths("C:\\Birds\\kingfisher.JPEG")).toEqual({ photo: "C:\\Birds\\kingfisher.JPEG", movie: "C:\\Birds\\kingfisher.mov" });
  });

  it("keeps the whole of a name typed without a JPEG extension", () => {
    expect(livePhotoPaths("/out/dawn.v2")).toEqual({ photo: "/out/dawn.v2.jpg", movie: "/out/dawn.v2.mov" });
    expect(livePhotoPaths("/out/dawn")).toEqual({ photo: "/out/dawn.jpg", movie: "/out/dawn.mov" });
    // A name that would otherwise name the movie itself.
    expect(livePhotoPaths("/out/clip.mov")).toEqual({ photo: "/out/clip.mov.jpg", movie: "/out/clip.mov.mov" });
    expect(livePhotoPaths("/out.dir/.hidden")).toEqual({ photo: "/out.dir/.hidden.jpg", movie: "/out.dir/.hidden.mov" });
  });
});
