import { describe, expect, it } from "vitest";
import { checkAppIcon } from "../../scripts/check-icon.mjs";

describe("electron app icon", () => {
  it("is the perched bird in the Still Bird colors, packaged for macOS and Windows", () => {
    expect(checkAppIcon()).toBe(true);
  });
});
