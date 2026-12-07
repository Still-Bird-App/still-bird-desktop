import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, screen, type BrowserWindow } from "electron";

export type SavedBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
  maximized: boolean;
};

function file(): string {
  return join(app.getPath("userData"), "window-bounds.json");
}

/** The last window frame, if it still fits on a connected display. */
export function loadBounds(): SavedBounds | null {
  try {
    const saved = JSON.parse(readFileSync(file(), "utf8")) as Partial<SavedBounds>;
    const values = [saved.x, saved.y, saved.width, saved.height];
    if (!values.every((value) => typeof value === "number" && Number.isFinite(value))) return null;
    const bounds = saved as SavedBounds;
    const visible = screen.getAllDisplays().some(({ workArea }) => {
      const overlapX = Math.min(bounds.x + bounds.width, workArea.x + workArea.width) - Math.max(bounds.x, workArea.x);
      const overlapY = Math.min(bounds.y + bounds.height, workArea.y + workArea.height) - Math.max(bounds.y, workArea.y);
      return overlapX > 120 && overlapY > 80;
    });
    return visible ? { ...bounds, maximized: Boolean(saved.maximized) } : null;
  } catch {
    return null;
  }
}

export function saveBounds(window: BrowserWindow): void {
  try {
    const bounds = window.getNormalBounds();
    const saved: SavedBounds = { ...bounds, maximized: window.isMaximized() };
    writeFileSync(file(), JSON.stringify(saved));
  } catch {
    // The window still closes; it reopens at the default size next time.
  }
}
