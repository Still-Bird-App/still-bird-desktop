// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { isScanDay, readScanTimeFilter, recentDays, scanDay, scanTimeFilter } from "./scanFilter";

const zone = process.env.TZ;
afterEach(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

/** Run in a named time zone, when this platform lets a process change its own. */
function inZone(name: string, offsetMinutesInJanuary: number, work: () => void) {
  process.env.TZ = name;
  if (new Date(2024, 0, 1).getTimezoneOffset() !== -offsetMinutesInJanuary) return;
  work();
}

describe("building a scan time filter", () => {
  it("sends each day as a date and as the local instants it starts and ends at", () => {
    expect(scanTimeFilter("captured", "2024-05-01", "2024-05-02")).toEqual({
      field: "captured",
      from: "2024-05-01",
      to: "2024-05-02",
      fromUnixMs: new Date(2024, 4, 1).getTime(),
      toExclusiveUnixMs: new Date(2024, 4, 3).getTime(),
    });
    // One day is that whole day.
    const day = scanTimeFilter("modified", "2024-05-01", "2024-05-01")!;
    expect(day.toExclusiveUnixMs! - day.fromUnixMs!).toBe(24 * 3_600_000);
  });

  it("uses the window's time zone, including a day that is not 24 hours long", () => {
    inZone("Asia/Singapore", 480, () => {
      expect(scanTimeFilter("created", "2024-05-01", "2024-05-01")).toMatchObject({
        fromUnixMs: Date.parse("2024-05-01T00:00:00+08:00"),
        toExclusiveUnixMs: Date.parse("2024-05-02T00:00:00+08:00"),
      });
    });
    inZone("America/New_York", -300, () => {
      // Clocks go forward on 10 March 2024, so that day has 23 hours.
      const spring = scanTimeFilter("modified", "2024-03-10", "2024-03-10")!;
      expect(spring.fromUnixMs).toBe(Date.parse("2024-03-10T00:00:00-05:00"));
      expect(spring.toExclusiveUnixMs).toBe(Date.parse("2024-03-11T00:00:00-04:00"));
      expect(spring.toExclusiveUnixMs! - spring.fromUnixMs!).toBe(23 * 3_600_000);
    });
  });

  it("takes either day alone, swaps days entered backwards, and is no filter without a real day", () => {
    expect(scanTimeFilter("captured", "2024-05-01", "")).toEqual({ field: "captured", from: "2024-05-01", fromUnixMs: new Date(2024, 4, 1).getTime() });
    expect(scanTimeFilter("captured", null, "2024-05-01")).toEqual({ field: "captured", to: "2024-05-01", toExclusiveUnixMs: new Date(2024, 4, 2).getTime() });
    expect(scanTimeFilter("modified", "2024-06-30", "2024-05-01")).toMatchObject({ from: "2024-05-01", to: "2024-06-30" });
    expect(scanTimeFilter("modified", "2024-02-30", "soon")).toBeNull();
    expect(scanTimeFilter("modified", undefined, undefined)).toBeNull();
    // An impossible day is dropped; the real one still counts.
    expect(scanTimeFilter("modified", "2024-02-30", "2024-03-01")).toEqual({ field: "modified", to: "2024-03-01", toExclusiveUnixMs: new Date(2024, 2, 2).getTime() });
    expect([isScanDay("2024-02-29"), isScanDay("2023-02-29"), isScanDay("2024-2-9"), isScanDay(20240229)]).toEqual([true, false, false, false]);
  });

  it("offers the last days counting today", () => {
    const noon = new Date(2026, 10, 29, 12).getTime();
    expect(scanDay(noon)).toBe("2026-11-29");
    expect(recentDays(1, noon)).toEqual({ from: "2026-11-29", to: "2026-11-29" });
    expect(recentDays(7, noon)).toEqual({ from: "2026-11-23", to: "2026-11-29" });
    expect(recentDays(30, noon)).toEqual({ from: "2026-10-31", to: "2026-11-29" });
  });
});

describe("a filter that arrived over IPC", () => {
  const built = scanTimeFilter("captured", "2024-05-01", "2024-05-02")!;

  it("is read back as it was built, and is no filter when absent or without a day", () => {
    expect(readScanTimeFilter(built)).toEqual(built);
    expect(readScanTimeFilter({ ...built, extra: "ignored" })).toEqual(built);
    expect(readScanTimeFilter({ field: "modified", fromUnixMs: 5 })).toEqual({ field: "modified", fromUnixMs: 5 });
    for (const none of [undefined, null, { field: "created" }, { field: "captured", from: null, to: undefined }]) {
      expect(readScanTimeFilter(none)).toBeNull();
    }
  });

  it("is refused when it could not be applied as the window showed it", () => {
    for (const bad of [
      "captured",
      { from: "2024-05-01", fromUnixMs: 1 },
      { field: "taken", fromUnixMs: 1 },
      { field: "captured", from: "1 May", fromUnixMs: 1 },
      { field: "captured", from: "2024-05-01" },
      { field: "captured", to: "2024-05-01" },
      { field: "captured", fromUnixMs: "1" },
      { field: "captured", fromUnixMs: 1.5 },
      { field: "captured", fromUnixMs: 2, toExclusiveUnixMs: 2 },
    ]) {
      expect(() => readScanTimeFilter(bad), JSON.stringify(bad)).toThrow("time filter is not valid");
    }
  });
});
