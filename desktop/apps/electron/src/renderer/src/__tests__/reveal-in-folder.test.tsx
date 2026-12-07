import { act, fireEvent, render, screen, within } from "@/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import { setLanguage, t } from "@/lib/i18n";
import type { FolderBrowser } from "@/model/browse";
import type { MenuCommand } from "../../../shared/ipc";
import { REVEAL_ERRORS } from "../../../main/reveal";

vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    scrollToIndex() {},
    getTotalSize: () => count * 268,
    getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, key: index, start: index * 268 })),
  }),
}));

function browserWith(reveal: FolderBrowser["reveal"]): FolderBrowser {
  return {
    startupFolder: async () => "/qa",
    pickFolder: async () => "/qa",
    scanFolder: async () => ({
      photos: ["a.jpg", "b.jpg"].map((name) => ({ name, relativePath: name, path: `/qa/${name}`, bytes: 10, modifiedUnixMs: 1700000000000, extension: "jpg" })),
      reviewWarning: null,
    }),
    thumbnail: async () => ({ jpegBase64: "QUFB", width: 4, height: 2 }),
    reveal,
  };
}

afterEach(() => {
  setLanguage("en");
  delete (window as { still?: unknown }).still;
});

describe("show a photo in its folder", () => {
  it("reveals the photo from the details panel", async () => {
    const reveal = vi.fn(async () => {});
    render(<App browser={browserWith(reveal)} />);
    fireEvent.click(within(await screen.findByRole("grid")).getByText("b.jpg"));
    const panel = await screen.findByRole("complementary", { name: "Bird details" });
    fireEvent.click(within(panel).getByRole("button", { name: "Show in File Explorer" }));
    await act(async () => {});
    expect(reveal).toHaveBeenCalledWith("/qa/b.jpg");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("explains a photo that has left its folder, in the window's language", async () => {
    const reveal = vi.fn(async () => { throw new Error(REVEAL_ERRORS.missing); });
    render(<App browser={browserWith(reveal)} />);
    act(() => setLanguage("zh-Hans"));
    fireEvent.click(within(await screen.findByRole("grid")).getByText("a.jpg"));
    const panel = await screen.findByRole("complementary", { name: t("Bird details") });
    fireEvent.click(within(panel).getByRole("button", { name: "在文件资源管理器中显示" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("这张照片已不在原文件夹中，可能已被移动、重命名或删除。请重新扫描文件夹以更新列表。");
  });

  it("clears the explanation once revealing works again", async () => {
    const reveal = vi.fn(async () => {});
    reveal.mockRejectedValueOnce(new Error(REVEAL_ERRORS.unavailable));
    render(<App browser={browserWith(reveal)} />);
    fireEvent.click(within(await screen.findByRole("grid")).getByText("a.jpg"));
    const panel = await screen.findByRole("complementary", { name: "Bird details" });
    fireEvent.click(within(panel).getByRole("button", { name: "Show in File Explorer" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(REVEAL_ERRORS.unavailable);
    fireEvent.click(within(panel).getByRole("button", { name: "Show in File Explorer" }));
    await act(async () => {});
    expect(reveal).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("explains a failure inside the large preview, which covers the window's message", async () => {
    const reveal = vi.fn(async () => { throw new Error(REVEAL_ERRORS.unavailable); });
    render(<App browser={browserWith(reveal)} />);
    fireEvent.doubleClick(within(await screen.findByRole("grid")).getByText("a.jpg"));
    const preview = await screen.findByRole("dialog", { name: "Photo preview" });
    fireEvent.click(within(preview).getByRole("button", { name: "Show in File Explorer" }));
    expect(await within(preview).findByRole("alert")).toHaveTextContent(REVEAL_ERRORS.unavailable);
    expect(reveal).toHaveBeenCalledWith("/qa/a.jpg");
    // Browsing to another photo clears the failure; coming back doesn't bring it back.
    fireEvent.click(within(preview).getByRole("button", { name: "Next photo" }));
    expect(within(preview).queryByRole("alert")).toBeNull();
    fireEvent.click(within(preview).getByRole("button", { name: "Previous photo" }));
    expect(within(preview).queryByRole("alert")).toBeNull();
    expect(within(preview).getByRole("heading", { name: "a.jpg" })).toBeInTheDocument();
  });

  it("dismisses the preview's failure", async () => {
    const reveal = vi.fn(async () => { throw new Error(REVEAL_ERRORS.denied); });
    render(<App browser={browserWith(reveal)} />);
    fireEvent.doubleClick(within(await screen.findByRole("grid")).getByText("a.jpg"));
    const preview = await screen.findByRole("dialog", { name: "Photo preview" });
    fireEvent.click(within(preview).getByRole("button", { name: "Show in File Explorer" }));
    await within(preview).findByRole("alert");
    fireEvent.click(within(preview).getByRole("button", { name: "Dismiss notification" }));
    expect(within(preview).queryByRole("alert")).toBeNull();
  });

  it("reveals the focused photo with Ctrl+Alt+R on Windows", async () => {
    const reveal = vi.fn(async () => {});
    render(<App browser={browserWith(reveal)} />);
    const grid = await screen.findByRole("grid");
    fireEvent.keyDown(grid, { key: "ArrowRight" });
    fireEvent.keyDown(grid, { key: "r", code: "KeyR", ctrlKey: true, altKey: true });
    await act(async () => {});
    expect(reveal).toHaveBeenCalledWith("/qa/b.jpg");
    // Alt+R alone, or typing in the search field, does nothing.
    reveal.mockClear();
    fireEvent.keyDown(grid, { key: "r", code: "KeyR", altKey: true });
    const search = screen.getByRole("searchbox");
    search.focus();
    fireEvent.keyDown(search, { key: "r", code: "KeyR", ctrlKey: true, altKey: true });
    await act(async () => {});
    expect(reveal).not.toHaveBeenCalled();
  });

  it("reveals the focused photo from the Mac's Photo menu", async () => {
    let send: ((command: MenuCommand) => void) | undefined;
    window.still = {
      platform: "darwin", chrome: "mac", track: vi.fn(), setLanguage: vi.fn(),
      windowState: async () => ({ maximized: false, fullscreen: false, focused: true }),
      onWindowState: () => () => {},
      onMenuCommand: (listener: (command: MenuCommand) => void) => { send = listener; return () => {}; },
    } as unknown as NonNullable<typeof window.still>;
    const reveal = vi.fn(async () => {});
    render(<App browser={browserWith(reveal)} />);
    await screen.findByRole("grid");
    // The Mac menu bar owns ⌥⌘R; the window doesn't act on the keys itself.
    fireEvent.keyDown(screen.getByRole("grid"), { key: "r", code: "KeyR", metaKey: true, altKey: true });
    await act(async () => {});
    expect(reveal).not.toHaveBeenCalled();
    await act(async () => send?.("reveal"));
    expect(reveal).toHaveBeenCalledWith("/qa/a.jpg");
  });
});
