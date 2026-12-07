import { afterEach, expect, it, vi } from "vitest";

afterEach(() => { vi.resetModules(); });

it("loads old preferences without inventing a folder region and retains a saved default after reload", async () => {
  localStorage.setItem("still.settings", JSON.stringify({ outlineBirds: true, recentFolders: ["/A"] }));
  vi.resetModules();
  let preferences = await import("./settings");
  expect(preferences.settings()).toMatchObject({ defaultFolderRegion: null, outlineBirds: true, recentFolders: ["/A"] });
  preferences.updateSettings({ defaultFolderRegion: "sichuan" });
  vi.resetModules();
  preferences = await import("./settings");
  expect(preferences.settings()).toMatchObject({ defaultFolderRegion: "sichuan", outlineBirds: true, recentFolders: ["/A"] });
});

it.each([123, {}, "", "  "])("ignores invalid stored default region %j", async value => {
  localStorage.setItem("still.settings", JSON.stringify({ defaultFolderRegion: value }));
  vi.resetModules();
  const preferences = await import("./settings");
  expect(preferences.settings().defaultFolderRegion).toBeNull();
});

it("restores legacy time direction and replaces a cross-group metric with count", async () => {
  localStorage.setItem("still.settings", JSON.stringify({ grouping: "date", groupSort: "rating", groupDirection: "asc", withinDirection: "asc" }));
  vi.resetModules();
  const prefs = await import("./settings");
  expect(prefs.settings()).toMatchObject({ grouping: "date", groupSort: "count", groupDirection: "asc", withinSort: "date", withinDirection: "asc" });
  prefs.updateSettings({ withinSort: "rating" });
  vi.resetModules();
  expect((await import("./settings")).settings().withinSort).toBe("rating");
});

it.each(["heif", "raw"] as const)("remembers only the ignored %s extension after reload", async kind => {
  localStorage.setItem("still.settings", JSON.stringify({ recentFolders: ["/birds"] }));
  vi.resetModules();
  const prefs = await import("./settings");
  expect(prefs.settings().ignoredImageExtensions).toEqual([]);
  prefs.updateSettings({ ignoredImageExtensions: [kind] });
  vi.resetModules();
  expect((await import("./settings")).settings()).toMatchObject({ recentFolders: ["/birds"], ignoredImageExtensions: [kind] });
});

it("defaults editSaveInSameFolder to true and persists custom edit save preferences", async () => {
  localStorage.setItem("still.settings", JSON.stringify({ editSaveFolder: "  " }));
  vi.resetModules();
  let prefs = await import("./settings");
  expect(prefs.settings()).toMatchObject({ editSaveInSameFolder: true, editSaveFolder: null });
  prefs.updateSettings({ editSaveInSameFolder: false, editSaveFolder: "/exports" });
  vi.resetModules();
  prefs = await import("./settings");
  expect(prefs.settings()).toMatchObject({ editSaveInSameFolder: false, editSaveFolder: "/exports" });
});
