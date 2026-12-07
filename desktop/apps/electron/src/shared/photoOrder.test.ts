import { describe, expect, it } from "vitest";
import { captureTime, captureDayKey, comparePhoto, groupPhotos, type GroupSort } from "./photoOrder";

const items = [
  { key: "b", label: "B", time: 20, rating: 1, name: "10.jpg" },
  { key: "a", label: "A", time: 10, rating: 5, name: "a.jpg" },
  { key: "b", label: "B", time: 20, rating: 2, name: "2.jpg" },
  { key: "c", label: "C", time: 30, rating: 3, name: "c.jpg" },
  { key: null, label: "Unknown", time: null, rating: 5, name: "unknown.jpg" },
];
describe("photo and group ordering shared by desktop and phone", () => {
  it("uses EXIF instants, recorded calendar days, and modification fallback", () => {
    const offset = { capturedAt: "2026-11-10T00:30:00+14:00", modifiedUnixMs: 1 };
    expect(captureTime(offset)).toBe(Date.parse(offset.capturedAt));
    expect(captureDayKey(offset)).toBe("2026-11-10");
    expect(captureTime({ capturedAt: "2026-02-30T00:00:00Z", modifiedUnixMs: 42 })).toBe(42);
    expect(captureTime({ capturedAt: "bad", modifiedUnixMs: 0 })).toBe(0);
    expect(captureTime({})).toBeNull();
  });
  it.each(["asc", "desc"] as const)("keeps unknown dates last and filename ties natural for %s", direction => {
    const sorted = [...items].sort((a, b) => comparePhoto(a, b, direction, x => x));
    expect(sorted.at(-1)?.name).toBe("unknown.jpg");
    expect(sorted.filter(x => x.key === "b").map(x => x.name)).toEqual(["2.jpg", "10.jpg"]);
  });
  it.each([
    ["rating", ["5", "3", "2", "1"]],
    ["date", ["5", "1", "2", "3"]],
    ["count", ["5", "1", "2", "3"]],
  ] as [GroupSort, string[]][])("orders groups by %s and keeps unknown groups last", (groupSort, expected) => {
    const result = groupPhotos(items, { grouping: "rating", groupSort, groupDirection: "desc", withinDirection: "asc", info: x => ({...x, key: String(x.rating), label: String(x.rating)}) });
    expect(result.sections.map(x => x.id)).toEqual(expected);
    expect(items[0].name).toBe("10.jpg");
  });
  it.each([undefined, "default", "rating", "date", "count"] as const)("uses photo counts for species groups with legacy sort %s", groupSort => {
    for (const direction of ["asc", "desc"] as const) {
      const result = groupPhotos(items, { grouping: "species", groupSort, groupDirection: direction, withinDirection: "asc", info: x => x });
      expect(result.sections.map(x => x.id)).toEqual(direction === "asc" ? ["a", "c", "b", ""] : ["b", "a", "c", ""]);
      expect(result.items.filter(x => x.key === "b").map(x => x.name)).toEqual(["2.jpg", "10.jpg"]);
    }
  });
  it("orders by calendar group key independently of the latest capture instant", () => {
    const photos = [{ key: "a", label: "A", time: 40, rating: 0, name: "late" },
      { key: "a", label: "A", time: 1, rating: 0, name: "early" },
      { key: "b", label: "B", time: 20, rating: 0, name: "middle" }];
    const result = groupPhotos(photos, { grouping: "date", groupSort: "date", groupDirection: "asc", withinDirection: "asc", info: x => x });
    expect(result.items.map(x => x.name)).toEqual(["early", "late", "middle"]);
  });
});
