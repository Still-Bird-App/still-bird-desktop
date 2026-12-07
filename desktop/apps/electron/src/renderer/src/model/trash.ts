import { plural, t } from "@/lib/i18n";
import type { BirdInsight, ScannedPhoto, TrashCandidate, TrashCommitResult, TrashPlan } from "./browse";
import { UNDO_LIMIT, type GridState, type Mark, type UndoEntry } from "./shortcuts";

export type TrashConfirmation = {
  title: string;
  action: string;
  message: string;
};

export type PhotoStamp = {
  bytes: number;
  modifiedUnixMs: number;
  relativePath: string;
  extension: string;
};

type RemovedPhoto = {
  path: string;
  relativePath: string;
  rating: number;
};

/** Dialog copy for a Trash plan. An empty plan has nothing to confirm. */
/** "Trash" on macOS, "Recycle Bin" on Windows, in the interface language. */
function trashPlace(trashLabel: string): { label: string; place: string } {
  const label = trashLabel.trim() || "Trash";
  if (label === "Trash") return { label: t("Trash"), place: t("the Trash") };
  if (label === "Recycle Bin") return { label: t("Recycle Bin"), place: t("the Recycle Bin") };
  return { label, place: t("the {label}", { label }) };
}

/** Dialog copy for a Trash plan. An empty plan has nothing to confirm. */
export function trashConfirmation(plan: TrashPlan): TrashConfirmation | null {
  const local = plan.local.length;
  const permanent = plan.permanent.length;
  const total = local + permanent;
  if (total === 0) return null;
  if (plan.library === "photos") {
    return {
      title: plural(total, "Delete {count} item from Photos?", "Delete {count} items from Photos?"),
      action: t("Delete from Photos"),
      message: t("Photos moves them to its Recently Deleted album and keeps them there for about 30 days. macOS will ask you to confirm. Undo in Still Bird can't bring them back; restore them in the Photos app."),
    };
  }
  const { label, place } = trashPlace(plan.trashLabel);
  if (permanent === 0) {
    const bytes = sumBytes(plan.local);
    return {
      title: plural(total, "Move {count} photo to {label}?", "Move {count} photos to {label}?", { label }),
      action: t("Move to Trash"),
      message: t("This will move {size} of marked originals to {place}. You can undo this in Still Bird or restore them from {place}.", {
        size: fileSize(bytes),
        place,
      }),
    };
  }
  if (local === 0) {
    return {
      title: plural(total, "Permanently delete {count} photo?", "Permanently delete {count} photos?"),
      action: t("Delete Permanently"),
      message: plural(
        total,
        "{count} photo is on a drive without {place} and will be permanently deleted. These originals cannot be restored with Undo or from {place}.",
        "{count} photos are on a drive without {place} and will be permanently deleted. These originals cannot be restored with Undo or from {place}.",
        { place },
      ),
    };
  }
  return {
    title: plural(total, "Remove {count} photo?", "Remove {count} photos?"),
    action: t("Delete and Move to Trash"),
    message: `${plural(
      permanent,
      "{count} photo is on a drive without {place} and will be permanently deleted. These originals cannot be restored with Undo or from {place}.",
      "{count} photos are on a drive without {place} and will be permanently deleted. These originals cannot be restored with Undo or from {place}.",
      { place },
    )} ${plural(local, "The other {count} photo will move to {place} and can be undone.", "The other {count} photos will move to {place} and can be undone.", { place })}`,
  };
}

export function trashResultMessage(result: TrashCommitResult, trashLabel: string): string | null {
  if (result.library === "photos") {
    if (result.cancelled) return t("Nothing was deleted from Photos.");
    const parts: string[] = [];
    const deleted = result.deleted.length;
    if (deleted > 0) {
      parts.push(plural(deleted, "{count} item moved to Recently Deleted in Photos.", "{count} items moved to Recently Deleted in Photos."), t("Restore from the Photos app if you change your mind."));
    }
    const missing = result.missing.length;
    if (missing > 0) {
      parts.push(plural(missing, "{count} item was already gone from Photos and removed from this view.", "{count} items were already gone from Photos and removed from this view."));
    }
    return parts.length === 0 ? null : parts.join(" ");
  }
  const { label, place } = trashPlace(trashLabel);
  const parts: string[] = [];
  const moved = result.moved.length;
  if (moved > 0) parts.push(plural(moved, "{count} photo moved to {place}.", "{count} photos moved to {place}.", { place }));
  const unlisted = result.moved.filter((file) => !file.trashPath).length;
  if (unlisted > 0) {
    parts.push(
      plural(
        unlisted,
        "{count} photo has no recorded {label} location. Restore it from {place}; Undo cannot bring it back.",
        "{count} photos have no recorded {label} location. Restore them from {place}; Undo cannot bring them back.",
        { label, place },
      ),
    );
  }
  const deleted = result.deleted.length;
  if (deleted > 0) parts.push(plural(deleted, "{count} photo permanently deleted. This cannot be undone.", "{count} photos permanently deleted. This cannot be undone."));
  const missing = result.missing.length;
  if (missing > 0) {
    parts.push(
      plural(
        missing,
        "{count} photo was already missing from the folder and removed from this view.",
        "{count} photos were already missing from the folder and removed from this view.",
      ),
    );
  }
  return parts.length === 0 ? null : parts.join(" ");
}

export function fileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 bytes";
  if (bytes < 1024) {
    const rounded = Math.round(bytes);
    return `${rounded} ${rounded === 1 ? "byte" : "bytes"}`;
  }
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const rounded = value >= 10 || Number.isInteger(value) ? value.toFixed(0) : value.toFixed(1);
  return `${rounded} ${units[unit]}`;
}

export function canBulkMarkForTrash(state: GridState, index: number): boolean {
  return index >= 0 && state.marks[index] !== "keep" && state.marks[index] !== "trash" && (state.ratings[index] ?? 0) === 0;
}

export function recommendedTrashIndices(state: GridState, birds: Readonly<Record<string, BirdInsight>>): number[] {
  const indices: number[] = [];
  state.paths?.forEach((path, index) => {
    if (birds[path]?.recommendedDelete && canBulkMarkForTrash(state, index)) indices.push(index);
  });
  return indices;
}

export function trashCandidates(state: GridState, stamps: ReadonlyMap<string, PhotoStamp>): TrashCandidate[] {
  const files: TrashCandidate[] = [];
  for (let index = 0; index < state.count; index += 1) {
    if (state.marks[index] !== "trash") continue;
    const path = state.paths?.[index];
    const stamp = path ? stamps.get(path) : undefined;
    if (!path || !stamp) continue;
    files.push({ path, bytes: stamp.bytes, modifiedUnixMs: stamp.modifiedUnixMs });
  }
  return files;
}

export function removePhotos(
  state: GridState,
  paths: readonly string[],
): { state: GridState; removed: RemovedPhoto[] } {
  const drop = new Set(paths);
  const removed: RemovedPhoto[] = [];
  const names: string[] = [];
  const nextPaths: string[] = [];
  const ratings: number[] = [];
  const marks: Mark[] = [];
  const selected: boolean[] = [];
  for (let index = 0; index < state.count; index += 1) {
    const path = state.paths?.[index] ?? "";
    if (path && drop.has(path)) {
      removed.push({
        path,
        relativePath: state.names?.[index] ?? path,
        rating: state.ratings[index] ?? 0,
      });
      continue;
    }
    names.push(state.names?.[index] ?? "");
    nextPaths.push(path);
    ratings.push(state.ratings[index] ?? 0);
    marks.push(state.marks[index] ?? "none");
    selected.push(state.selected[index] ?? false);
  }
  const focusedPath = state.paths?.[state.focus];
  let focus = 0;
  if (nextPaths.length === 0) {
    focus = 0;
  } else if (focusedPath && !drop.has(focusedPath)) {
    focus = Math.max(0, nextPaths.indexOf(focusedPath));
  } else {
    let removedBefore = 0;
    for (let index = 0; index < state.focus && index < state.count; index += 1) {
      const path = state.paths?.[index];
      if (path && drop.has(path)) removedBefore += 1;
    }
    focus = Math.min(Math.max(state.focus - removedBefore, 0), nextPaths.length - 1);
  }
  return {
    state: {
      ...state,
      count: nextPaths.length,
      focus,
      names,
      paths: nextPaths,
      ratings,
      marks,
      selected,
      preview: nextPaths.length === 0 ? false : state.preview,
    },
    removed,
  };
}

export function insertPhotos(state: GridState, photos: ScannedPhoto[]): GridState {
  const existing = new Set(state.paths ?? []);
  const adding = photos.filter((photo) => photo.path && !existing.has(photo.path));
  if (adding.length === 0) return state;
  const rows = [];
  for (let index = 0; index < state.count; index += 1) {
    rows.push({
      name: state.names?.[index] ?? "",
      path: state.paths?.[index] ?? "",
      rating: state.ratings[index] ?? 0,
      mark: state.marks[index] ?? "none",
      selected: state.selected[index] ?? false,
    });
  }
  for (const photo of adding) {
    rows.push({
      name: photo.relativePath,
      path: photo.path,
      rating: clampRating(photo.rating),
      mark: clampMark(photo.mark),
      selected: false,
    });
  }
  rows.sort((left, right) => compareNames(left.name, right.name));
  const focus = Math.max(0, rows.findIndex((row) => row.path === adding[0]?.path));
  return {
    ...state,
    count: rows.length,
    focus,
    names: rows.map((row) => row.name),
    paths: rows.map((row) => row.path),
    ratings: rows.map((row) => row.rating),
    marks: rows.map((row) => row.mark),
    selected: rows.map((row) => row.selected),
    preview: state.preview,
  };
}

/**
 * Drop the review steps Undo holds for photos that are gone for good. Photos
 * deletes its own items, so no Trash step replaces them, and saving a review
 * for an item that no longer exists would only fail.
 */
export function forgetRemoved(stack: readonly UndoEntry[], paths: readonly string[]): UndoEntry[] {
  const gone = new Set(paths);
  return stack.flatMap((entry): UndoEntry[] => {
    if (entry.kind === "review") return entry.path && gone.has(entry.path) ? [] : [entry];
    if (entry.kind === "reviews") {
      const changes = entry.changes.filter((change) => !gone.has(change.path));
      return changes.length === 0 ? [] : [{ ...entry, changes }];
    }
    if (entry.kind === "marks") {
      const changes = entry.changes.filter((change) => !gone.has(change.path));
      return changes.length === 0 ? [] : [{ ...entry, changes }];
    }
    return [entry];
  });
}

export function rememberTrash(stack: readonly UndoEntry[], files: Extract<UndoEntry, { kind: "trash" }>["files"]): UndoEntry[] {
  if (files.length === 0) return [...stack];
  const next: UndoEntry[] = [...stack, { kind: "trash", files }];
  return next.length > UNDO_LIMIT ? next.slice(next.length - UNDO_LIMIT) : next;
}

function sumBytes(files: Array<{ bytes: number }>): number {
  return files.reduce((total, file) => total + (Number.isFinite(file.bytes) ? file.bytes : 0), 0);
}


function clampRating(rating: number | undefined): number {
  if (rating === undefined || !Number.isInteger(rating) || rating < 0 || rating > 5) return 0;
  return rating;
}

function clampMark(mark: string | undefined): Mark {
  if (mark === "keep" || mark === "trash" || mark === "none") return mark;
  return "none";
}

function compareNames(left: string, right: string): number {
  const order = left.toLowerCase().localeCompare(right.toLowerCase());
  if (order !== 0) return order;
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
