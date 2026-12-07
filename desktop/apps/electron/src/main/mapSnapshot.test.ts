// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { MapSnapshotRequest } from "../shared/ipc";
import { helperDrawsMaps, MapSnapshots, RETRY_AFTER_MS, mapSnapshotArgs, parseMapRequest, type DrawMap } from "./mapSnapshot";

const jpeg = (tag: number) => Buffer.from([0xff, 0xd8, 0xff, tag]);
const place = (latitude: number, extra: Partial<MapSnapshotRequest> = {}): MapSnapshotRequest => ({
  latitude, longitude: 103.819836, width: 320, height: 120, dark: false, language: "en", ...extra,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

describe("map snapshot requests", () => {
  it("accepts only real coordinates and sensible sizes from the window", () => {
    expect(parseMapRequest(place(1.35, { language: "zh-Hans", dark: true }))).toEqual(place(1.35, { language: "zh-Hans", dark: true }));
    expect(parseMapRequest({ ...place(1.35), language: "fr", dark: "yes" })).toEqual(place(1.35));
    for (const bad of [null, "1.35,103.8", { ...place(91) }, { ...place(1.35), longitude: -181 }, { ...place(Number.NaN) },
      { ...place(1.35), width: 2000 }, { ...place(1.35), height: 8 }, { ...place(1.35), width: 320.5 }, { ...place(1.35), latitude: "1.35" }]) {
      expect(parseMapRequest(bad)).toBeNull();
    }
  });

  it("asks the helper for the map in the window's language and appearance", () => {
    expect(mapSnapshotArgs(place(1.3520834, { dark: true, language: "zh-Hans" }))).toEqual([
      "--map-snapshot", "1.352083", "103.819836", "320", "120", "dark", "-AppleLanguages", "(zh-Hans)",
    ]);
    expect(mapSnapshotArgs(place(-33.8, { width: 360 })).slice(1)).toEqual(["-33.800000", "103.819836", "360", "120", "light", "-AppleLanguages", "(en)"]);
  });
});

describe("map helper", () => {
  it("is asked for maps only when built with map drawing", async () => {
    const root = await mkdtemp(join(tmpdir(), "still-map-helper-"));
    try {
      const contents = join(root, "Still Bird Photos.app", "Contents");
      const binary = join(contents, "MacOS", "photos-picker");
      expect(helperDrawsMaps(binary)).toBe(false);
      await mkdir(join(contents, "MacOS"), { recursive: true });
      await writeFile(binary, "");
      const plist = (version: string) => `<plist version="1.0"><dict><key>CFBundleVersion</key><string>${version}</string></dict></plist>`;
      // A helper from before maps would open the Photos picker instead.
      await writeFile(join(contents, "Info.plist"), plist("1"));
      expect(helperDrawsMaps(binary)).toBe(false);
      await writeFile(join(contents, "Info.plist"), plist("2"));
      expect(helperDrawsMaps(binary)).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("MapSnapshots", () => {
  it("draws each place once and returns a JPEG data URL", async () => {
    const draw = vi.fn<DrawMap>().mockResolvedValue(jpeg(1));
    const maps = new MapSnapshots(draw);
    const url = await maps.get(place(1.35));
    expect(url).toBe(`data:image/jpeg;base64,${jpeg(1).toString("base64")}`);
    expect(await maps.get(place(1.35))).toBe(url);
    expect(draw).toHaveBeenCalledTimes(1);
    await maps.get(place(1.35, { dark: true }));
    expect(draw).toHaveBeenCalledTimes(2);
  });

  it("shares a drawing in progress and replaces a request still waiting", async () => {
    const first = deferred<Buffer>();
    const draw = vi.fn<DrawMap>().mockReturnValueOnce(first.promise).mockResolvedValue(jpeg(3));
    const maps = new MapSnapshots(draw);
    const a = maps.get(place(1));
    expect(maps.get(place(1))).toBe(a);
    const b = maps.get(place(2));
    const c = maps.get(place(3));
    // Browsing past b before its turn: it is never drawn.
    expect(await b).toBeNull();
    first.resolve(jpeg(1));
    expect(await a).toContain("data:image/jpeg;base64,");
    expect(await c).toContain("data:image/jpeg;base64,");
    expect(draw.mock.calls.map(([args]) => args[1])).toEqual(["1.000000", "3.000000"]);
    // The replaced place is drawn when it's shown again.
    expect(await maps.get(place(2))).toContain("data:image/jpeg;base64,");
  });

  it("falls back for a while after the helper fails or returns no picture, then tries again", async () => {
    let now = 1_000;
    const draw = vi.fn<DrawMap>().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(Buffer.from("no map")).mockResolvedValue(jpeg(2));
    const maps = new MapSnapshots(draw, () => now);
    expect(await maps.get(place(1))).toBeNull();
    expect(await maps.get(place(2))).toBeNull();
    expect(draw).toHaveBeenCalledTimes(1);
    now += RETRY_AFTER_MS;
    expect(await maps.get(place(2))).toBeNull();
    now += RETRY_AFTER_MS;
    expect(await maps.get(place(1))).toContain("data:image/jpeg;base64,");
    expect(draw).toHaveBeenCalledTimes(3);
  });

  it("forgets the least recently shown places beyond its limit", async () => {
    const draw = vi.fn<DrawMap>().mockResolvedValue(jpeg(4));
    const maps = new MapSnapshots(draw);
    for (let index = 0; index < 32; index += 1) await maps.get(place(index));
    await maps.get(place(0)); // Shown again: kept.
    await maps.get(place(40));
    expect(draw).toHaveBeenCalledTimes(33);
    await maps.get(place(0));
    expect(draw).toHaveBeenCalledTimes(33);
    await maps.get(place(1));
    expect(draw).toHaveBeenCalledTimes(34);
  });
});
