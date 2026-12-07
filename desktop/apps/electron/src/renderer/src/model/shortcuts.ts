import type { GroupSection } from "../../../shared/photoOrder";
import { t } from "@/lib/i18n";
export const PHOTO_COUNT = 5000;
export const COLUMN_COUNT = 5;
/** Photo card is 256px, with 12px between rows, matching the Mac grid. */
export const ROW_HEIGHT = 268;

export type Mark = "none" | "keep" | "trash";

export type GridState = {
  groups?: GroupSection[];
  count: number;
  columns: number;
  focus: number;
  ratings: number[];
  marks: Mark[];
  selected: boolean[];
  /** Large review preview of the focused photo. */
  preview: boolean;
  names?: string[];
  paths?: string[];
};

export type ShortcutEvent = {
  key: string;
  repeat: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
};

export type UndoEntry =
  | {
      kind: "review";
      path: string | null;
      index: number;
      rating: number;
      mark: Mark;
    }
  | { kind: "reviews"; changes: Array<{ path: string; rating: number; mark: Mark }> }
  | {
      kind: "trash";
      files: Array<{
        path: string;
        trashPath: string;
        relativePath: string;
        bytes: number;
        modifiedUnixMs: number;
        extension: string;
        rating: number;
      }>;
    }
  | {
      /** Several marks set at once, such as "Mark others for Trash". Undo restores each previous mark. */
      kind: "marks";
      changes: Array<{ path: string; mark: Mark }>;
    }
  | {
      /** Files moved into date folders. Undo moves them back. */
      kind: "organize";
      moved: Array<{ from: string; to: string; bytes: number; modifiedUnixMs: number }>;
      createdFolders: string[];
      /** In the Photos library: the albums and additions to take out again. */
      record?: import("../../../shared/photosLibrary").PhotosOrganizeRecord;
      /** Which albums `record` is about, when not the date albums. */
      albums?: "taxonomy";
    };

export const UNDO_LIMIT = 100;

export function photoName(index: number): string {
  return `SG-${String(index + 1).padStart(4, "0")}.jpg`;
}

export function createGrid(count = PHOTO_COUNT, columns = COLUMN_COUNT): GridState {
  return {
    count,
    columns,
    focus: 0,
    ratings: Array(count).fill(0),
    marks: Array<Mark>(count).fill("none"),
    selected: Array(count).fill(false),
    preview: false,
  };
}

export function focusSummary(state: GridState): string {
  if (state.count === 0) return t("No photos");
  const name = state.names?.[state.focus] ?? photoName(state.focus);
  const selected = state.selected[state.focus] ? t("selected") : t("not selected");
  const preview = state.preview ? ` · ${t("preview")}` : "";
  const mark = state.marks[state.focus] ?? "none";
  return t("{name} · rating {rating} · {mark} · {selected}{preview}", {
    name,
    rating: String(state.ratings[state.focus]),
    mark: t(mark),
    selected,
    preview,
  });
}

export function isUndoShortcut(event: ShortcutEvent): boolean {
  if (event.repeat || event.altKey || event.shiftKey) return false;
  if (event.metaKey && event.ctrlKey) return false;
  if (!event.metaKey && !event.ctrlKey) return false;
  return event.key === "z" || event.key === "Z";
}

/** Snapshot the focused photo before a rating or mark change. */
export function rememberReview(stack: readonly UndoEntry[], before: GridState): UndoEntry[] {
  const index = before.focus;
  const entry: UndoEntry = {
    kind: "review",
    path: before.paths?.[index] ?? null,
    index,
    rating: before.ratings[index] ?? 0,
    mark: before.marks[index] ?? "none",
  };
  const next = [...stack, entry];
  return next.length > UNDO_LIMIT ? next.slice(next.length - UNDO_LIMIT) : next;
}

export function reviewEdit(
  before: GridState,
  after: GridState,
): { index: number; rating: number; mark: Mark } | null {
  const index = before.focus;
  if (index !== after.focus) return null;
  const rating = after.ratings[index] ?? 0;
  const mark = after.marks[index] ?? "none";
  if ((before.ratings[index] ?? 0) === rating && (before.marks[index] ?? "none") === mark) return null;
  return { index, rating, mark };
}

/** Restore the newest session change. A missing photo still leaves the entry so the caller can write it back. */
export function undoReview(
  state: GridState,
  stack: readonly UndoEntry[],
): { state: GridState; stack: UndoEntry[]; entry: UndoEntry } | null {
  const entry = stack[stack.length - 1];
  if (!entry || entry.kind !== "review") return null;
  const remaining = stack.slice(0, -1);
  const index = locateReview(state, entry);
  if (index === null) return { state, stack: remaining, entry };
  if (state.ratings[index] === entry.rating && state.marks[index] === entry.mark) {
    return { state, stack: remaining, entry };
  }
  const ratings = state.ratings.slice();
  const marks = state.marks.slice();
  ratings[index] = entry.rating;
  marks[index] = entry.mark;
  return { state: { ...state, ratings, marks }, stack: remaining, entry };
}

function locateReview(state: GridState, entry: Extract<UndoEntry, { kind: "review" }>): number | null {
  if (entry.path) {
    const index = state.paths?.indexOf(entry.path) ?? -1;
    return index >= 0 ? index : null;
  }
  return entry.index >= 0 && entry.index < state.count ? entry.index : null;
}

function move(state: GridState, delta: number): GridState {
  const focus = Math.min(state.count - 1, Math.max(0, state.focus + delta));
  if (focus === state.focus) return state;
  return { ...state, focus, selected: followFocus(state.selected, state.focus, focus) };
}

/**
 * A click selects the photo it focuses. When that lone selection is the photo being left,
 * it moves with the arrows, so review keys keep acting on the photo in view.
 * Any other selection was checked on purpose and stays put.
 */
function followFocus(selected: boolean[], from: number, to: number): boolean[] {
  if (!selected[from] || selected.some((on, index) => on && index !== from)) return selected;
  const next = selected.slice();
  next[from] = false;
  next[to] = true;
  return next;
}

/** Review keys: arrows move, Space or Enter opens the preview, Backspace trashes, 1–5 rate. */
export function applyShortcut(state: GridState, event: ShortcutEvent): GridState {
  if (state.count === 0) return state;
  if (event.key === "Escape") {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return state;
    return state.preview ? { ...state, preview: false } : state;
  }
  if (event.metaKey || event.ctrlKey || event.altKey) return state;
  if (event.key === "ArrowLeft") return move(state, -1);
  if (event.key === "ArrowRight") return move(state, 1);
  if (event.key === "ArrowUp") return moveVertical(state, -1);
  if (event.key === "ArrowDown") return moveVertical(state, 1);
  if (event.repeat) return state;

  if (event.key === " " || event.key === "Spacebar" || event.key === "Enter") {
    return { ...state, preview: !state.preview };
  }
  const keep = event.key.toLowerCase() === "k";
  const trash = event.key === "Backspace" || event.key === "Delete";
  const rate = /^[0-5]$/.test(event.key);
  if (!keep && !trash && !rate) return state;

  const selected = state.preview ? [] : state.selected.flatMap((on, index) => on ? [index] : []);
  const targets = selected.length > 0 ? selected : [state.focus];
  if (rate) {
    const rating = Number(event.key);
    if (targets.every(index => state.ratings[index] === rating)) return state;
    const ratings = state.ratings.slice();
    for (const index of targets) ratings[index] = rating;
    return { ...state, ratings };
  }
  const mark = keep ? "keep" : "trash";
  const nextMark = targets.every(index => state.marks[index] === mark) ? "none" : mark;
  const marks = state.marks.slice();
  for (const index of targets) marks[index] = nextMark;
  return { ...state, marks };
}

/** Photo rows never cross a group boundary; headers are skipped by keyboard navigation. */
export function photoRows(state: Pick<GridState, "count" | "columns" | "groups">): { start: number; count: number; group?: GroupSection }[] {
  const rows: { start: number; count: number; group?: GroupSection }[] = [];
  const groups = state.groups ?? [{ start: 0, total: state.count, id: "", label: "" }];
  for (const group of groups) {
    for (let start = group.start; start < group.start + group.total; start += state.columns) {
      rows.push({ start, count: Math.min(state.columns, group.start + group.total - start),
        group: state.groups && start === group.start ? group : undefined });
    }
  }
  return rows;
}

function moveVertical(state: GridState, direction: number): GridState {
  if (!state.groups?.length || state.preview) return move(state, direction * state.columns);
  const rows = photoRows(state);
  const row = rows.findIndex(r => state.focus >= r.start && state.focus < r.start + r.count);
  const target = rows[row + direction];
  if (!target) return state;
  const focus = target.start + Math.min(state.focus - rows[row].start, target.count - 1);
  return move(state, focus - state.focus);
}
