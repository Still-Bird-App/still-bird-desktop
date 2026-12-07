/**
 * Sizes for in-app windows (dialogs) that people resize by dragging an edge or
 * a corner. A dialog stays centered below the titlebar, so it grows on both
 * sides and the dragged edge follows the pointer, like a macOS sheet.
 */

export type DialogSize = { width: number; height: number };

/** The axes someone resized. An axis they never dragged keeps the dialog's own size. */
export type ChosenSize = { width?: number; height?: number };

/** -1 drags the left or top edge, 1 the right or bottom edge, 0 leaves that axis alone. */
export type ResizeEdge = { x: -1 | 0 | 1; y: -1 | 0 | 1 };

export type SizeLimits = { minWidth: number; minHeight: number; maxWidth: number; maxHeight: number };

/** Space kept between a dialog and the window edges and titlebar. */
export const DIALOG_MARGIN = 16;

/** Dialogs don't shrink below this, unless they open smaller. */
export const DIALOG_MIN_SIZE: DialogSize = { width: 360, height: 200 };

const STORAGE_KEY = "still.dialogSizes";

/** The size after dragging `edge` by (dx, dy) from a dialog that was `start`. */
export function resizedDialog(start: DialogSize, edge: ResizeEdge, dx: number, dy: number, limits: SizeLimits): DialogSize {
  return {
    width: fit(start.width + 2 * edge.x * dx, limits.minWidth, limits.maxWidth),
    height: fit(start.height + 2 * edge.y * dy, limits.minHeight, limits.maxHeight),
  };
}

/** Even sizes keep a centered dialog on whole pixels. The minimum wins when the window is too small. */
function fit(value: number, min: number, max: number): number {
  return Math.max(Math.ceil(min), Math.min(Math.floor(max), 2 * Math.round(value / 2)));
}

/** Only dragged axes change; the others keep what the person chose before, if anything. */
export function chosenAfterDrag(previous: ChosenSize | null, edge: ResizeEdge, next: DialogSize): ChosenSize {
  return {
    width: edge.x !== 0 ? next.width : previous?.width,
    height: edge.y !== 0 ? next.height : previous?.height,
  };
}

function readAll(): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const length = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : undefined);

/** The size someone last chose for this dialog on this computer, if any. */
export function storedDialogSize(key: string): ChosenSize | null {
  const saved = readAll()[key];
  if (!saved || typeof saved !== "object") return null;
  const { width, height } = saved as Record<string, unknown>;
  const size = { width: length(width), height: length(height) };
  return size.width || size.height ? size : null;
}

/** Remember a chosen size, or forget it with null so the dialog opens at its own size again. */
export function storeDialogSize(key: string, size: ChosenSize | null) {
  const all = readAll();
  const width = length(size?.width);
  const height = length(size?.height);
  if (width || height) all[key] = { width, height };
  else delete all[key];
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    // Without storage, the dialog forgets the size when it closes.
  }
}
