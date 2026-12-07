import { readFileSync, writeFileSync } from "node:fs";
import { isAppearance, type Appearance } from "../shared/ipc";

/**
 * The chosen appearance is kept by the main process, which reads it before the
 * window opens: the window starts in the right colors, with nothing to repaint.
 */
export function loadAppearance(file: string): Appearance {
  try {
    const saved = (JSON.parse(readFileSync(file, "utf8")) as { appearance?: unknown } | null)?.appearance;
    return isAppearance(saved) ? saved : "system";
  } catch {
    return "system";
  }
}

export function saveAppearance(file: string, appearance: Appearance): void {
  try {
    writeFileSync(file, JSON.stringify({ appearance }));
  } catch {
    // The choice still applies until the app quits.
  }
}
