import { describe, expect, it } from "vitest";
import { dayCounts, dayKey, inRange, isValidDay, normalizedRange, photoDay } from "./dates";

describe("photo dates", () => {
  it("uses the capture date, then the modification date", () => {
    const modified = new Date(2023, 2, 4, 12).getTime();
    expect(photoDay({ modifiedUnixMs: modified, capturedAt: "2024-05-01T07:08:09" })).toBe("2024-05-01");
    expect(photoDay({ modifiedUnixMs: modified, capturedAt: null })).toBe("2023-03-04");
    expect(photoDay({ modifiedUnixMs: modified, capturedAt: "not a date" })).toBe("2023-03-04");
    expect(dayKey(new Date(2024, 0, 9).getTime())).toBe("2024-01-09");
  });

  it("filters to an inclusive range and fixes a backwards one", () => {
    const range = normalizedRange({ from: "2024-05-03", to: "2024-05-01" })!;
    expect(range).toEqual({ from: "2024-05-01", to: "2024-05-03" });
    expect(["2024-04-30", "2024-05-01", "2024-05-03", "2024-05-04"].map((day) => inRange(day, range))).toEqual([false, true, true, false]);
    expect(inRange("1999-01-01", { from: null, to: "2024-01-01" })).toBe(true);
    expect(normalizedRange({ from: "2024-02-30", to: "" })).toBeNull();
    expect(isValidDay("2024-02-29")).toBe(true);
    expect(isValidDay("2023-02-29")).toBe(false);
  });

  it("counts photos per day, newest first", () => {
    const counts = dayCounts([
      { modifiedUnixMs: 0, capturedAt: "2024-05-01T07:00:00" },
      { modifiedUnixMs: 0, capturedAt: "2024-05-01T09:00:00" },
      { modifiedUnixMs: 0, capturedAt: "2024-06-01T09:00:00" },
    ]);
    expect(counts).toEqual([
      { day: "2024-06-01", count: 1 },
      { day: "2024-05-01", count: 2 },
    ]);
  });
});
