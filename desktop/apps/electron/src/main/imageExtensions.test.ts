import { describe, expect, it, vi } from "vitest";
import { openImageExtensionStore } from "./imageExtensions";

describe.each([["heif", "9PMMSR1CGPWG"], ["raw", "9NCTDW2W1BH8"]])("%s installation", (kind, product) => {
  it("opens the matching Store listing", async () => {
    const open = vi.fn().mockResolvedValue(undefined);
    await openImageExtensionStore("win32", kind, open);
    expect(open.mock.calls).toEqual([[`ms-windows-store://pdp/?productid=${product}`]]);
  });

  it("opens the matching website if the Store protocol fails", async () => {
    const open = vi.fn().mockRejectedValueOnce(new Error("no handler")).mockResolvedValue(undefined);
    await openImageExtensionStore("win32", kind, open);
    expect(open.mock.calls).toEqual([
      [`ms-windows-store://pdp/?productid=${product}`],
      [`https://apps.microsoft.com/detail/${product}`],
    ]);
  });
});

it("refuses other platforms and arbitrary Store destinations", async () => {
  const open = vi.fn();
  await expect(openImageExtensionStore("darwin", "raw", open)).rejects.toThrow();
  await expect(openImageExtensionStore("win32", "https://example.com", open)).rejects.toThrow();
  expect(open).not.toHaveBeenCalled();
});
