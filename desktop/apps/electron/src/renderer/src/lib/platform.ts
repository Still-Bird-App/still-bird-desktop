import { t } from "./i18n";
import type { Chrome } from "../../../shared/ipc";

export function currentChrome(): Chrome {
  if (typeof window !== "undefined" && window.still) return window.still.chrome;
  if (typeof navigator !== "undefined" && /Mac/i.test(navigator.platform)) return "mac";
  return "windows";
}

/** Shortcut labels in each platform's own notation. */
export function keyLabel(key: "undo" | "redo" | "trash" | "open" | "reload", chrome: Chrome = currentChrome()): string {
  const mac = chrome === "mac";
  switch (key) {
    case "undo":
      return mac ? "⌘Z" : "Ctrl+Z";
    case "redo":
      return mac ? "⇧⌘Z" : "Ctrl+Y";
    case "trash":
      return mac ? "⌫" : "Backspace";
    case "open":
      return mac ? "⌘O" : "Ctrl+O";
    case "reload":
      return mac ? "⌘R" : "Ctrl+R";
  }
}

export function revealLabel(chrome: Chrome = currentChrome()): string {
  return chrome === "mac" ? t("Show in Finder") : t("Show in File Explorer");
}

/** A shortcut such as ⇧⌘I on a Mac or Ctrl+Shift+I on Windows. */
export function shortcutLabel(key: string, modifiers: { shift?: boolean; alt?: boolean } = {}, chrome: Chrome = currentChrome()): string {
  if (chrome === "mac") return `${modifiers.alt ? "⌥" : ""}${modifiers.shift ? "⇧" : ""}⌘${key}`;
  return `Ctrl+${modifiers.alt ? "Alt+" : ""}${modifiers.shift ? "Shift+" : ""}${key}`;
}
