import { describe, expect, it } from "vitest";
import { coverCrop, defaultLiveSpeed, LIVE_FRAME_LIMIT, LIVE_FRAME_RATE, LIVE_SPEEDS, liveFrames, livePreviewEdge, liveSeconds, liveVideoSize, movieColor } from "./liveVideo";
import { shareLayout } from "./shareCard";

describe("Live Photo timing", () => {
  it("holds every burst frame for a whole number of movie frames", () => {
    for (const speed of LIVE_SPEEDS) expect(Number.isInteger(LIVE_FRAME_RATE / speed)).toBe(true);
  });

  it("plays a burst as fast as still lasts a second and a half", () => {
    expect(defaultLiveSpeed(2)).toBe(2);
    expect(defaultLiveSpeed(6)).toBe(2);
    expect(defaultLiveSpeed(8)).toBe(5);
    expect(defaultLiveSpeed(15)).toBe(10);
    expect(defaultLiveSpeed(24)).toBe(15);
    expect(defaultLiveSpeed(45)).toBe(30);
    expect(defaultLiveSpeed(300)).toBe(30);
    expect(liveSeconds(15, 10)).toBe(1.5);
  });

  it("uses the whole burst in capture order and finds the key photo", () => {
    expect(liveFrames(["a", "b", "c"], "b")).toEqual({ paths: ["a", "b", "c"], key: 1 });
    // A photo that left the burst falls back to its first frame.
    expect(liveFrames(["a", "b"], "z").key).toBe(0);
  });

  it("keeps the frames around the key photo of a very long burst", () => {
    const frames = Array.from({ length: 400 }, (_, index) => `f${index}`);
    const middle = liveFrames(frames, "f200");
    expect(middle.paths).toHaveLength(LIVE_FRAME_LIMIT);
    expect(middle.paths[middle.key]).toBe("f200");
    expect(middle.paths[0]).toBe("f125");
    const start = liveFrames(frames, "f3");
    expect([start.paths[0], start.key]).toEqual(["f0", 3]);
    const end = liveFrames(frames, "f399");
    expect([end.paths.at(-1), end.paths[end.key], end.paths.length]).toEqual(["f399", "f399", LIVE_FRAME_LIMIT]);
  });
});

describe("Live Photo video size", () => {
  it("keeps the card's shape with even sides no longer than 1920", () => {
    expect(liveVideoSize(2112, 1560)).toEqual({ width: 1920, height: 1418 });
    expect(liveVideoSize(1560, 2112)).toEqual({ width: 1418, height: 1920 });
    // Small cards are not enlarged, only made even.
    expect(liveVideoSize(664, 517)).toEqual({ width: 664, height: 518 });
    expect(liveVideoSize(3, 1)).toEqual({ width: 4, height: 2 });
    for (const [width, height] of [[2112, 1560], [4000, 300], [999, 1001]]) {
      const size = liveVideoSize(width, height);
      expect(size.width % 2).toBe(0);
      expect(size.height % 2).toBe(0);
      expect(Math.max(size.width, size.height)).toBeLessThanOrEqual(1920);
      expect(Math.abs(size.width / size.height - width / height)).toBeLessThan(0.02 * (width / height));
    }
  });

  it("keeps a long burst's preview frames small", () => {
    expect(livePreviewEdge(12)).toBeGreaterThan(livePreviewEdge(60));
    expect(livePreviewEdge(60)).toBeGreaterThan(livePreviewEdge(150));
  });

  it("fills the key photo's shape from the middle of a frame of another shape", () => {
    expect(coverCrop({ width: 2048, height: 1365 }, { width: 2048, height: 1365 })).toEqual({ x: 0, y: 0, width: 2048, height: 1365 });
    // A portrait frame in a landscape burst keeps its width and loses top and bottom.
    const crop = coverCrop({ width: 1000, height: 1500 }, { width: 1500, height: 1000 });
    expect(crop.width).toBe(1000);
    expect(crop.height).toBeCloseTo(666.67, 1);
    expect(crop.y).toBeCloseTo(416.67, 1);
  });

  it("names the encoder's colors for QuickTime, or nothing when one is unknown", () => {
    expect(movieColor({ primaries: "bt709", transfer: "iec61966-2-1", matrix: "bt709" })).toEqual({ primaries: 1, transfer: 13, matrix: 1 });
    expect(movieColor({ primaries: "smpte170m", transfer: "smpte170m", matrix: "smpte170m" })).toEqual({ primaries: 6, transfer: 6, matrix: 6 });
    expect(movieColor({ primaries: "bt2020", transfer: "pq", matrix: "bt2020-ncl" })).toBeNull();
    expect(movieColor(null)).toBeNull();
  });
});

describe("a Live Photo without the card", () => {
  it("is the photo alone, whatever the card would have shown", () => {
    const image = { width: 2000, height: 1500 };
    const bird = { name: "红嘴蓝鹊" };
    for (const style of ["classic", "gallery", "field", "postcard"] as const) {
      const layout = shareLayout(image, 3, style, { bird, frame: false });
      expect([layout.width, layout.height]).toEqual([2000, 1500]);
      expect(layout.photo).toEqual({ x: 0, y: 0, width: 2000, height: 1500 });
      expect(layout.footerHeight).toBe(0);
    }
    // The card is unchanged when it is drawn.
    expect(shareLayout(image, 3, "classic", { bird, frame: true })).toEqual(shareLayout(image, 3, "classic", { bird }));
    // A small photo is not padded out to the card's minimum width.
    expect(shareLayout({ width: 120, height: 80 }, 0, "classic", { frame: false }).width).toBe(120);
  });
});
