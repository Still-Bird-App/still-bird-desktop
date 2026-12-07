import { Virtualizer } from "@tanstack/virtual-core";
import { describe, expect, it } from "vitest";
import { PHOTO_COUNT, COLUMN_COUNT, ROW_HEIGHT } from "./shortcuts";

describe("virtualized rows", () => {
  it("materializes a window instead of all 5,000 photos", () => {
    const rows = Math.ceil(PHOTO_COUNT / COLUMN_COUNT);
    const virtualizer = new Virtualizer<HTMLElement, HTMLElement>({
      count: rows,
      getScrollElement: () => null,
      estimateSize: () => ROW_HEIGHT,
      overscan: 4,
      initialRect: { width: 960, height: 700 },
      observeElementRect: (_instance, callback) => {
        callback({ width: 960, height: 700 });
      },
      observeElementOffset: (_instance, callback) => {
        callback(0, false);
      },
      scrollToFn: () => {},
    });
    virtualizer._willUpdate();
    const visible = virtualizer.getVirtualItems();
    expect(rows).toBe(1000);
    expect(visible.length).toBeGreaterThan(0);
    expect(visible.length).toBeLessThan(20);
    const renderedPhotos = visible.length * COLUMN_COUNT;
    expect(renderedPhotos).toBeLessThan(100);
  });
});
