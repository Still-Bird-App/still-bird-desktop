import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@/test-utils";
import type { Platform, StillBridge } from "../../../shared/ipc";
import { ImageExtensionNotice } from "@/components/ImageExtensionNotice";
import { setLanguage } from "@/lib/i18n";
import { settings } from "@/lib/settings";

function bridge(platform: Platform) {
  const openImageExtensionStore = vi.fn().mockResolvedValue(undefined);
  window.still = { platform, openImageExtensionStore, setLanguage: vi.fn() } as unknown as StillBridge;
  return openImageExtensionStore;
}
afterEach(() => { delete window.still; });

it.each(["darwin", "linux"] as const)("keeps %s silent even if an engine reports a missing codec", platform => {
  bridge(platform);
  render(<ImageExtensionNotice missing={["heif", "raw"]} />);
  expect(screen.queryByRole("status")).toBeNull();
});

it.each([
  ["en", "HEIF Image Extensions", "embedded JPEG previews", "rescan this folder", "Install from Microsoft Store", "Remind me later", "Don't show again", "Couldn't open Microsoft Store"],
  ["zh-Hans", "HEIF 图像扩展", "内嵌的 JPEG 预览图", "重新扫描此文件夹", "前往 Microsoft Store 安装", "稍后提醒", "不再提示", "无法打开 Microsoft Store"],
] as const)("shows the impact and actions in %s and dismisses each extension independently", async (lang, heif, raw, rescan, store, later, ignore, failed) => {
  const open = bridge("win32");
  setLanguage(lang);
  const view = render(<ImageExtensionNotice missing={[]} />);
  expect(screen.queryByRole("status")).toBeNull();
  view.rerender(<ImageExtensionNotice missing={["heif", "raw"]} />);
  expect(screen.getByRole("status")).toHaveTextContent(heif);
  expect(screen.getByRole("status")).toHaveTextContent(rescan);
  open.mockRejectedValueOnce(new Error());
  fireEvent.click(screen.getByRole("button", { name: store }));
  expect(await screen.findByRole("alert")).toHaveTextContent(failed);
  expect(open).toHaveBeenCalledWith("heif");
  fireEvent.click(screen.getByRole("button", { name: later }));
  expect(screen.getByRole("status")).toHaveTextContent(raw);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(settings().ignoredImageExtensions).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: ignore }));
  expect(screen.queryByRole("status")).toBeNull();
  expect(settings().ignoredImageExtensions).toEqual(["raw"]);
  view.unmount();
  render(<ImageExtensionNotice missing={["raw", "heif"]} />);
  expect(screen.getByRole("status")).toHaveTextContent(heif);
});
