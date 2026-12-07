import type { ImageExtension } from "../../../shared/ipc";
import { resolveGroupSort, type PhotoGrouping, type GroupSort, type WithinSort, type Direction } from "../../../shared/photoOrder";
import type { SortOrder } from "../model/libraryView";
import { useSyncExternalStore } from "react";
import { DEFAULT_SESSION_LENGTH, sessionMs, type SessionLength } from "../../../shared/mobile";

/**
 * Small preferences remembered on this computer, like the Mac app's
 * UserDefaults: bird outlines, collapsed bursts, the external editor, and
 * whether the getting-started tour was offered.
 */
export type Settings = {
  ignoredImageExtensions: ImageExtension[];
  sort: SortOrder;
  grouping: PhotoGrouping;
  groupSort: GroupSort;
  groupDirection: Direction;
  withinSort: WithinSort;
  withinDirection: Direction;
  /** Preselection for folders without a confirmed bird region. Null keeps the legacy default. */
  defaultFolderRegion: string | null;
  outlineBirds: boolean;
  collapseBursts: boolean;
  externalEditor: { path: string; name: string } | null;
  didOfferTour: boolean;
  recentServers: string[];
  recentFolders: string[];
  /** How long a phone that pairs keeps access. */
  phoneAccess: SessionLength;
  /** After identification, offer the species the field guide doesn't have yet. */
  fieldGuidePrompt: boolean;
  /** Mark photos of species the field guide doesn't have yet in the gallery. */
  fieldGuideBadges: boolean;
  /** The field guide as a grid of plates, or by order and family. */
  fieldGuideView: "grid" | "taxonomy";
  /** Share cards carry the app's icon and name. */
  shareAppInfo: boolean;
  /** Share cards also carry the website and its QR code. Off until someone asks for it. */
  shareWebsite: boolean;
  /** Save edited copies directly into the original photo's folder without asking for a folder. */
  editSaveInSameFolder: boolean;
  /** Last custom folder chosen when saving an edited copy elsewhere. */
  editSaveFolder: string | null;
};

const KEY = "still.settings";
const DEFAULTS: Settings = { ignoredImageExtensions: [], sort: "name", grouping: "none", groupSort: "default", groupDirection: "desc", withinSort: "date", withinDirection: "desc", defaultFolderRegion: null, outlineBirds: false, collapseBursts: false, externalEditor: null, didOfferTour: false, recentServers: [], recentFolders: [], phoneAccess: DEFAULT_SESSION_LENGTH, fieldGuidePrompt: true, fieldGuideBadges: true, fieldGuideView: "grid", shareAppInfo: true, shareWebsite: false, editSaveInSameFolder: true, editSaveFolder: null };
const listeners = new Set<() => void>();

function load(): Settings {
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    if (!raw) return { ...DEFAULTS };
    const value = JSON.parse(raw) as Partial<Settings>;
    const grouping = (["date", "species", "rating", "order", "family", "genus"] as const).find((option) => option === value.grouping) ?? "none";
    return {
      ignoredImageExtensions: Array.isArray(value.ignoredImageExtensions)
        ? value.ignoredImageExtensions.filter(kind => kind === "heif" || kind === "raw") : [],
      sort: value.sort && ["name", "date", "date_asc", "size", "rating", "quality"].includes(value.sort) ? value.sort : "name",
      grouping,
      groupSort: grouping === "none" ? "default" : resolveGroupSort(grouping, value.groupSort),
      groupDirection: value.groupDirection === "asc" ? "asc" : "desc",
      withinSort: value.withinSort === "rating" || value.withinSort === "qualityScore" || value.withinSort === "focusScore" ? value.withinSort : "date",
      withinDirection: value.withinDirection === "asc" ? "asc" : "desc",
      defaultFolderRegion: typeof value.defaultFolderRegion === "string" && value.defaultFolderRegion.trim() ? value.defaultFolderRegion : null,
      outlineBirds: value.outlineBirds === true,
      collapseBursts: value.collapseBursts === true,
      externalEditor:
        value.externalEditor && typeof value.externalEditor.path === "string" && typeof value.externalEditor.name === "string"
          ? { path: value.externalEditor.path, name: value.externalEditor.name }
          : null,
      didOfferTour: value.didOfferTour === true,
      recentFolders: Array.isArray(value.recentFolders) ? [...new Set(value.recentFolders.filter((item) => typeof item === "string" && item.trim()))].slice(0, 8) : [],
      recentServers: Array.isArray(value.recentServers) ? value.recentServers.filter((item) => typeof item === "string").slice(0, 8) : [],
      phoneAccess: value.phoneAccess && sessionMs(value.phoneAccess) !== null ? { amount: value.phoneAccess.amount, unit: value.phoneAccess.unit } : DEFAULT_SESSION_LENGTH,
      fieldGuidePrompt: value.fieldGuidePrompt !== false,
      fieldGuideBadges: value.fieldGuideBadges !== false,
      fieldGuideView: value.fieldGuideView === "taxonomy" ? "taxonomy" : "grid",
      shareAppInfo: value.shareAppInfo !== false,
      shareWebsite: value.shareWebsite === true,
      editSaveInSameFolder: value.editSaveInSameFolder !== false,
      editSaveFolder: typeof value.editSaveFolder === "string" && value.editSaveFolder.trim() ? value.editSaveFolder.trim() : null,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

let current = load();

export function settings(): Settings {
  return current;
}

export function updateSettings(change: Partial<Settings>) {
  current = { ...current, ...change };
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(current));
  } catch {
    // Without storage the choice lasts until the window closes.
  }
  for (const listener of listeners) listener();
}

/** Record successful opens, with the most recent first and no duplicate entries. */
export function rememberFolder(path: string) {
  updateSettings({ recentFolders: [path, ...current.recentFolders.filter((folder) => folder !== path)].slice(0, 8) });
}

/** Tests start from defaults. */
export function resetSettings() {
  current = { ...DEFAULTS };
  for (const listener of listeners) listener();
}

export function useSettings(): Settings {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
    () => current,
  );
}
