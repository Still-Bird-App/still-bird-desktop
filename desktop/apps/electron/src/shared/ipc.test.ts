import { describe, expect, it } from "vitest";
import { ENGINE_COMMANDS, isEngineCommand, mediaUrl } from "./ipc";

describe("engine command allow-list", () => {
  it("forwards the photo commands the window uses", () => {
    for (const command of ["inspect_folder", "scan_folder", "cancel_scan", "stop_scan", "photo_thumbnail", "photo_region_preview", "save_review", "identify_photo", "commit_trash"]) {
      expect(isEngineCommand(command)).toBe(true);
    }
    expect(ENGINE_COMMANDS).toHaveLength(25);
  });

  it("forwards species choice, date folders, edited copies, and frame measurements", () => {
    for (const command of [
      "bird_species_list",
      "set_bird_region",
      "select_bird_species",
      "clear_bird_species",
      "organize_by_date",
      "organize_into_folders",
      "restore_organize",
      "export_edit",
      "measure_photo",
    ]) {
      expect(isEngineCommand(command)).toBe(true);
    }
  });

  it("encodes media paths so Windows drive letters survive", () => {
    const url = mediaUrl("C:\\Birds\\clip 1.mp4");
    expect(url.startsWith("still-media://file/")).toBe(true);
    expect(decodeURIComponent(new URL(url).pathname.slice(1))).toBe("C:\\Birds\\clip 1.mp4");
  });

  it("refuses anything else", () => {
    for (const command of ["library_review_count", "ping", "", "scan_folder ", null, 3, { cmd: "scan_folder" }]) {
      expect(isEngineCommand(command)).toBe(false);
    }
  });
});
