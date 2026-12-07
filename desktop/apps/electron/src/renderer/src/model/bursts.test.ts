import { describe, expect, it } from "vitest";
import {
  bestFrame,
  detectBursts,
  framesBelowBest,
  framesBestFirst,
  indexBursts,
  wholeFrameRank,
  type BurstFrameInfo,
  type FrameRank,
} from "./bursts";

function frame(name: string, capturedAt: string | null, extra: Partial<BurstFrameInfo> = {}): BurstFrameInfo {
  return {
    path: `/birds/${name}`,
    name,
    extension: name.split(".").pop() ?? "",
    width: 6000,
    height: 4000,
    capturedAt,
    camera: "Canon EOS R5",
    lens: "RF100-500mm",
    ...extra,
  };
}

const bird = (score: number): FrameRank => ({ basis: "birdQuality", score, focusScore: score, exposureScore: 80, subjectSizeScore: 70 });

describe("burst grouping", () => {
  it("groups frames less than a second apart from one camera, newest burst first", () => {
    const bursts = detectBursts([
      frame("IMG_1.JPG", "2024-05-01T07:00:00.10"),
      frame("IMG_2.JPG", "2024-05-01T07:00:00.40"),
      frame("IMG_3.JPG", "2024-05-01T07:00:01.20"),
      // A pause of more than a second starts a new burst.
      frame("IMG_4.JPG", "2024-05-01T07:00:05.00"),
      frame("IMG_5.JPG", "2024-05-01T07:00:05.50"),
      // Alone, so not a burst.
      frame("IMG_9.JPG", "2024-05-01T08:00:00"),
    ]);
    expect(bursts.map((burst) => burst.frames.map((path) => path.split("/").pop()))).toEqual([
      ["IMG_4.JPG", "IMG_5.JPG"],
      ["IMG_1.JPG", "IMG_2.JPG", "IMG_3.JPG"],
    ]);
    expect(bursts[1].id).toBe("/birds/IMG_1.JPG");
  });

  it("orders frames recorded in the same second by filename", () => {
    const [burst] = detectBursts([frame("IMG_10.JPG", "2024-05-01T07:00:00"), frame("IMG_9.JPG", "2024-05-01T07:00:00")]);
    expect(burst.frames).toEqual(["/birds/IMG_9.JPG", "/birds/IMG_10.JPG"]);
  });

  it("keeps RAW and JPEG, other cameras, lenses, sizes, folders, and videos apart", () => {
    const at = "2024-05-01T07:00:00";
    const bursts = detectBursts([
      frame("A.JPG", at),
      frame("A.CR3", at),
      frame("B.JPG", at, { camera: "Nikon Z9" }),
      frame("C.JPG", at, { lens: "Other" }),
      frame("D.JPG", at, { width: 3000, height: 2000 }),
      frame("E.JPG", at, { path: "/elsewhere/E.JPG" }),
      frame("F.MOV", at, { media: "video" }),
      frame("G.JPG", null),
      frame("H.JPG", at, { camera: null }),
    ]);
    expect(bursts).toEqual([]);
    // Portrait and landscape frames of the same size do group.
    expect(detectBursts([frame("A.JPG", at), frame("B.JPG", at, { width: 4000, height: 6000 })])).toHaveLength(1);
  });
});

describe("best frames", () => {
  const [burst] = detectBursts([
    frame("1.JPG", "2024-05-01T07:00:00.1"),
    frame("2.JPG", "2024-05-01T07:00:00.2"),
    frame("3.JPG", "2024-05-01T07:00:00.3"),
  ]);

  it("ranks any bird score above a whole-frame score, and earlier frames win ties", () => {
    const ranks: Record<string, FrameRank> = {
      "/birds/1.JPG": wholeFrameRank(100, 100),
      "/birds/2.JPG": bird(60),
      "/birds/3.JPG": bird(60),
    };
    expect(bestFrame(burst, (path) => ranks[path] ?? null)).toBe("/birds/2.JPG");
    expect(bestFrame(burst, () => null)).toBeNull();
    expect(framesBestFirst(burst, (path) => ranks[path] ?? null)).toEqual(["/birds/2.JPG", "/birds/3.JPG", "/birds/1.JPG"]);
  });

  it("uses a favorite, then the first frame, as the cover before frames are compared", () => {
    expect(indexBursts([burst], () => null, (path) => path === "/birds/3.JPG").cover.get(burst.id)).toBe("/birds/3.JPG");
    expect(indexBursts([burst], () => null, () => false).cover.get(burst.id)).toBe("/birds/1.JPG");
    const ranked = indexBursts([burst], (path) => (path === "/birds/2.JPG" ? bird(90) : null), () => false);
    expect(ranked.cover.get(burst.id)).toBe("/birds/2.JPG");
    expect(ranked.best.get(burst.id)).toBe("/birds/2.JPG");
  });

  it("marks only measured frames below the best, sparing favorites and rated photos", () => {
    const ranks: Record<string, FrameRank> = { "/birds/1.JPG": bird(90), "/birds/2.JPG": bird(70), "/birds/3.JPG": bird(50) };
    const rank = (path: string) => ranks[path] ?? null;
    const index = indexBursts([burst], rank, () => false);
    expect(framesBelowBest(index, rank, () => false)).toEqual(["/birds/2.JPG", "/birds/3.JPG"]);
    expect(framesBelowBest(index, rank, (path) => path === "/birds/3.JPG")).toEqual(["/birds/2.JPG"]);
    const unmeasured = (path: string) => (path === "/birds/1.JPG" ? bird(90) : null);
    expect(framesBelowBest(indexBursts([burst], unmeasured, () => false), unmeasured, () => false)).toEqual([]);
  });

  it("weighs whole-frame sharpness over exposure", () => {
    expect(wholeFrameRank(90, 60)).toMatchObject({ basis: "wholeFrame", score: 81 });
  });
});
