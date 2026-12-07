// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadAppearance, saveAppearance } from "./appearance";

describe("saved appearance", () => {
  let folder: string;
  let file: string;
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "still-appearance-"));
    file = join(folder, "appearance.json");
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it("follows the system until a choice is saved", () => {
    expect(loadAppearance(file)).toBe("system");
  });

  it("reads back each choice", () => {
    for (const appearance of ["dark", "light", "system"] as const) {
      saveAppearance(file, appearance);
      expect(loadAppearance(file)).toBe(appearance);
    }
  });

  it("follows the system when the file is damaged or holds something else", () => {
    for (const content of ["", "not json", "null", JSON.stringify({ appearance: "sepia" }), JSON.stringify({ appearance: 1 })]) {
      writeFileSync(file, content);
      expect(loadAppearance(file)).toBe("system");
    }
  });

  it("keeps running when the choice cannot be saved", () => {
    expect(() => saveAppearance(join(folder, "missing", "appearance.json"), "dark")).not.toThrow();
  });
});
