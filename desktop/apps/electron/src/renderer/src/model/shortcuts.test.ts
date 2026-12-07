import { describe, expect, it } from "vitest";
import {
  applyShortcut,
  createGrid,
  focusSummary,
  isUndoShortcut,
  PHOTO_COUNT,
  rememberReview,
  undoReview,
} from "./shortcuts";

describe("review shortcuts", () => {
  it("moves with the arrows, including repeats, and stops at the ends", () => {
    const start = createGrid();
    const right = applyShortcut(start, { key: "ArrowRight", repeat: false });
    expect(focusSummary(right)).toContain("SG-0002.jpg");
    const repeated = applyShortcut(right, { key: "ArrowRight", repeat: true });
    expect(focusSummary(repeated)).toContain("SG-0003.jpg");
    const down = applyShortcut(start, { key: "ArrowDown", repeat: false });
    expect(focusSummary(down)).toContain("SG-0006.jpg");
    expect(applyShortcut(start, { key: "ArrowLeft", repeat: false })).toBe(start);
    const last = { ...start, focus: PHOTO_COUNT - 1 };
    expect(applyShortcut(last, { key: "ArrowRight", repeat: false })).toBe(last);
  });

  it("moves a lone clicked selection with the arrows but keeps a checked set in place", () => {
    const start = createGrid(6, 3);
    const clicked = { ...start, selected: start.selected.map((_, index) => index === 0) };
    const moved = applyShortcut(applyShortcut(clicked, { key: "ArrowRight", repeat: false }), { key: "ArrowDown", repeat: false });
    expect(moved.focus).toBe(4);
    expect(moved.selected).toEqual([false, false, false, false, true, false]);
    expect(applyShortcut(moved, { key: "3", repeat: false }).ratings).toEqual([0, 0, 0, 0, 3, 0]);

    const several = { ...start, selected: [true, true, false, false, false, false] };
    expect(applyShortcut(several, { key: "ArrowRight", repeat: false }).selected).toBe(several.selected);
    const unchecked = { ...start, focus: 1, selected: [true, false, false, false, false, false] };
    const away = applyShortcut(unchecked, { key: "ArrowRight", repeat: false });
    expect(away.selected).toBe(unchecked.selected);
    expect(applyShortcut(away, { key: "3", repeat: false }).ratings).toEqual([3, 0, 0, 0, 0, 0]);
  });

  it("rates, previews, and marks trash without repeating those keys", () => {
    const start = createGrid();
    const rated = applyShortcut(start, { key: "3", repeat: false });
    expect(focusSummary(rated)).toContain("rating 3");
    expect(applyShortcut(rated, { key: "4", repeat: true })).toBe(rated);
    const preview = applyShortcut(rated, { key: " ", repeat: false });
    expect(focusSummary(preview)).toContain("preview");
    expect(focusSummary(preview)).toContain("not selected");
    const entered = applyShortcut(preview, { key: "Enter", repeat: false });
    expect(focusSummary(entered)).not.toContain("preview");
    const reopened = applyShortcut(entered, { key: "Enter", repeat: false });
    expect(focusSummary(reopened)).toContain("preview");
    const closed = applyShortcut(reopened, { key: "Escape", repeat: false });
    expect(closed.preview).toBe(false);
    const moved = applyShortcut(reopened, { key: "ArrowRight", repeat: false });
    expect(moved.preview).toBe(true);
    expect(focusSummary(moved)).toContain("SG-0002.jpg");
    const trashed = applyShortcut(preview, { key: "Backspace", repeat: false });
    expect(focusSummary(trashed)).toContain("trash");
    const cleared = applyShortcut(trashed, { key: "Backspace", repeat: false });
    expect(focusSummary(cleared)).toContain("none");
    expect(applyShortcut(start, { key: "1", repeat: false, metaKey: true })).toBe(start);
  });

  it("undoes a rating and a mark inside the session", () => {
    const start = createGrid();
    const rated = applyShortcut(start, { key: "5", repeat: false });
    const stack = rememberReview([], start);
    const kept = applyShortcut(rated, { key: "k", repeat: false });
    const both = rememberReview(stack, rated);
    const undoneMark = undoReview(kept, both);
    expect(undoneMark?.state.marks[0]).toBe("none");
    expect(undoneMark?.state.ratings[0]).toBe(5);
    const undoneRating = undoReview(undoneMark!.state, undoneMark!.stack);
    expect(undoneRating?.state.ratings[0]).toBe(0);
    expect(undoReview(start, [])).toBeNull();
    expect(isUndoShortcut({ key: "z", repeat: false, metaKey: true })).toBe(true);
    expect(isUndoShortcut({ key: "Z", repeat: false, ctrlKey: true })).toBe(true);
    expect(isUndoShortcut({ key: "z", repeat: false })).toBe(false);
    expect(isUndoShortcut({ key: "z", repeat: false, metaKey: true, shiftKey: true })).toBe(false);
  });

  it("leaves an empty folder unchanged", () => {
    const empty = createGrid(0);
    expect(focusSummary(empty)).toBe("No photos");
    expect(applyShortcut(empty, { key: "ArrowRight", repeat: false })).toBe(empty);
    expect(applyShortcut(empty, { key: "1", repeat: false })).toBe(empty);
  });
});
