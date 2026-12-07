import { act, fireEvent, render, screen, waitFor, within } from "@/test-utils";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import { ShareDialog, type ShareLive } from "@/components/ShareDialog";
import { setLanguage } from "@/lib/i18n";
import type { FolderBrowser, ScannedPhoto } from "@/model/browse";
import { PHOTOS_ACCESS_NEEDED } from "../../../shared/photosLibrary";

// jsdom has no layout, so render every row the virtual grid would.
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    scrollToIndex() {},
    getTotalSize: () => count * 268,
    getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, key: index, start: index * 268 })),
  }),
}));

function photo(name: string, capturedAt: string): ScannedPhoto {
  return {
    name,
    relativePath: name,
    path: `/pics/${name}`,
    bytes: 1000,
    modifiedUnixMs: Date.UTC(2024, 4, 1),
    extension: "JPG",
    width: 6000,
    height: 4000,
    capturedAt,
    rating: 0,
    mark: "none",
    camera: "Canon EOS R5",
    lens: "RF100-500mm",
    media: "photo",
  };
}

// The scan lists frames out of order; a burst plays them as they were taken.
const photos = [
  photo("IMG_3.JPG", "2024-05-01T07:00:00.80"),
  photo("IMG_1.JPG", "2024-05-01T07:00:00.10"),
  photo("IMG_2.JPG", "2024-05-01T07:00:00.40"),
  photo("solo.JPG", "2024-06-02T09:00:00"),
];

function browserWith(overrides: Partial<FolderBrowser> = {}): FolderBrowser {
  return {
    startupFolder: async () => "/pics",
    pickFolder: async () => null,
    scanFolder: async () => ({ photos, reviewWarning: null, birds: [] }),
    thumbnail: async () => ({ jpegBase64: "QUFB", width: 4, height: 2 }),
    preview: async () => ({ jpegBase64: "QUJD", width: 1600, height: 900 }),
    saveReview: async () => {},
    ...overrides,
  };
}

/** What the window draws with, recorded: jsdom has no canvas, pictures, or video encoder. */
const drawn: Array<{ image: unknown; width: number }> = [];
const closed: unknown[] = [];
const originals = {
  Image: globalThis.Image,
  createImageBitmap: globalThis.createImageBitmap,
  getContext: HTMLCanvasElement.prototype.getContext,
  still: window.still,
};

beforeEach(() => {
  drawn.length = 0;
  closed.length = 0;
  // A picture that "loads" as soon as it has a source.
  vi.stubGlobal("Image", class {
    width = 1600;
    height = 900;
    onload: (() => void) | null = null;
    set src(_value: string) {
      queueMicrotask(() => this.onload?.());
    }
  });
  vi.stubGlobal("VideoEncoder", class {});
  vi.stubGlobal("VideoFrame", class {});
  vi.stubGlobal("createImageBitmap", async (source: Blob | { width: number; height: number }, ...rest: unknown[]) => {
    const resize = rest.at(-1) as { resizeWidth?: number; resizeHeight?: number } | undefined;
    const bitmap = {
      // Burst frames come out of the engine at the key photo's size.
      width: resize?.resizeWidth ?? (source instanceof Blob ? 1600 : source.width),
      height: resize?.resizeHeight ?? (source instanceof Blob ? 900 : source.height),
      from: source instanceof Blob ? await source.text() : (source as { from?: string }).from,
      close() { closed.push(bitmap); },
    };
    return bitmap;
  });
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
    const canvas = this;
    return new Proxy({}, {
      get: (_target, property) => {
        if (property === "measureText") return () => ({ width: 10 });
        if (property === "drawImage") return (image: unknown) => { drawn.push({ image, width: canvas.width }); };
        return () => {};
      },
      set: () => true,
    });
  } as unknown as typeof HTMLCanvasElement.prototype.getContext;
});

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.Image = originals.Image;
  globalThis.createImageBitmap = originals.createImageBitmap;
  HTMLCanvasElement.prototype.getContext = originals.getContext;
  window.still = originals.still;
});

function liveOf(paths: string[], key: number, loadFrame = vi.fn(async (path: string) => new Blob([path]))): ShareLive & { loadFrame: typeof loadFrame } {
  return { paths, key, loadFrame, start: true };
}

function dialog(live: ShareLive | null, extra: Partial<Parameters<typeof ShareDialog>[0]> = {}) {
  return (
    <ShareDialog
      name="IMG_2.JPG"
      src="data:image/jpeg;base64,QUJD"
      facts={{ bird: { name: "Little Egret" }, camera: "Canon EOS R5" }}
      busy={false}
      live={live}
      onSave={() => {}}
      onCopy={() => {}}
      onSaveLive={() => {}}
      onClose={() => {}}
      {...extra}
    />
  );
}

describe("sharing a burst as a Live Photo", () => {
  it("loads every frame in capture order and plays them inside the card", async () => {
    const live = liveOf(["/pics/a.jpg", "/pics/b.jpg", "/pics/c.jpg"], 1);
    render(dialog(live));
    const share = within(await screen.findByRole("dialog", { name: "Share photo" }));
    expect(share.getByRole("radio", { name: "Live Photo" })).toBeChecked();
    // Three frames play at two a second, the slowest speed, so the Live Photo lasts.
    await waitFor(() => expect(share.getByTestId("live-status")).toHaveTextContent("3 burst frames · 1.5 s"));
    expect(live.loadFrame.mock.calls.map(([path]) => path)).toEqual(["/pics/a.jpg", "/pics/b.jpg", "/pics/c.jpg"]);
    expect(share.getByRole("combobox", { name: "Playback speed" })).toHaveTextContent("2 frames a second");
    expect(share.getByRole("button", { name: "Save Live Photo…" })).toBeEnabled();
    // A Live Photo is two files; there is nothing to put on the clipboard.
    expect(share.queryByRole("button", { name: "Copy image" })).toBeNull();
    expect(share.queryByRole("button", { name: "Save image…" })).toBeNull();

    // The frames play on from the key photo, round and round: c, a, b.
    const played = () => drawn.flatMap((entry) => ((entry.image as { from?: string }).from?.startsWith("/pics/") ? [(entry.image as { from: string }).from] : []));
    await waitFor(() => expect(played().length).toBeGreaterThanOrEqual(3), { timeout: 4000 });
    expect(played().slice(0, 3)).toEqual(["/pics/c.jpg", "/pics/a.jpg", "/pics/b.jpg"]);
  });

  it("keeps the card's choices for the Live Photo, or leaves the card off", async () => {
    const onSaveLive = vi.fn();
    render(dialog(liveOf(["/pics/a.jpg", "/pics/b.jpg"], 0), { onSaveLive }));
    const share = within(await screen.findByRole("dialog", { name: "Share photo" }));
    await waitFor(() => expect(share.getByRole("button", { name: "Save Live Photo…" })).toBeEnabled());
    const canvas = share.getByTestId("share-canvas") as HTMLCanvasElement;
    const carded = canvas.width;
    // A Live Photo's card is the card a single photo gets: 1704 wide for this 1600-wide photo.
    expect(carded).toBe(1704);
    expect(share.queryByText(/Photos enlarges a Live Photo/)).toBeNull();
    // The two files are one Live Photo only together; the dialog says what the video is alone.
    expect(share.getByText(/Only the two together are a Live Photo.*The video on its own is an ordinary video\./)).toBeInTheDocument();
    expect(share.getByRole("radio", { name: "Night gallery" })).toBeEnabled();
    expect(share.getByRole("checkbox", { name: "Bird name" })).toBeChecked();

    fireEvent.click(share.getByRole("checkbox", { name: "Card around the photo" }));
    // The picture is the photo alone, and the card's own choices wait.
    expect(canvas.width).toBe(1600);
    expect(canvas.height).toBe(900);
    expect(share.getByRole("radio", { name: "Night gallery" })).toBeDisabled();
    expect(share.getByRole("checkbox", { name: "Bird name" })).toBeDisabled();
    expect(share.getByRole("textbox", { name: "Watermark" })).toBeEnabled();

    fireEvent.click(share.getByRole("checkbox", { name: "Card around the photo" }));
    expect(canvas.width).toBe(carded);
    expect(share.getByRole("checkbox", { name: "Bird name" })).toBeChecked();
    fireEvent.click(share.getByRole("button", { name: "Save Live Photo…" }));
    expect(onSaveLive).toHaveBeenCalledTimes(1);

    // Back to a single photo: the card returns with the usual buttons.
    fireEvent.click(share.getByRole("radio", { name: "Photo" }));
    expect(share.getByRole("button", { name: "Save image…" })).toBeEnabled();
    expect(share.getByRole("button", { name: "Copy image" })).toBeEnabled();
    expect(share.queryByRole("checkbox", { name: "Card around the photo" })).toBeNull();
    // The single photo's card is the size the Live Photo's was.
    expect(canvas.width).toBe(carded);
  });

  it("waits to read the burst until the Live Photo is chosen, and frees its pictures when closed", async () => {
    const live = { ...liveOf(["/pics/a.jpg", "/pics/b.jpg"], 0), start: false };
    const view = render(dialog(live));
    const share = within(await screen.findByRole("dialog", { name: "Share photo" }));
    await waitFor(() => expect(share.getByRole("button", { name: "Save image…" })).toBeEnabled());
    expect(share.getByRole("radio", { name: "Photo" })).toBeChecked();
    expect(live.loadFrame).not.toHaveBeenCalled();
    fireEvent.click(share.getByRole("radio", { name: "Live Photo" }));
    await waitFor(() => expect(share.getByTestId("live-status")).toHaveTextContent("2 burst frames"));
    expect(live.loadFrame).toHaveBeenCalledTimes(2);
    view.unmount();
    // Two small preview pictures, closed with the dialog.
    expect(closed.filter((bitmap) => (bitmap as { width: number }).width === 1280)).toHaveLength(2);
  });

  it("reports a frame that can't be read and offers no Live Photo for a single photo", async () => {
    const live = liveOf(["/pics/a.jpg", "/pics/b.jpg"], 0, vi.fn(async (path: string) => {
      if (path.endsWith("b.jpg")) throw new Error("The photo could not be read.");
      return new Blob([path]);
    }));
    const view = render(dialog(live));
    expect(await screen.findByRole("alert")).toHaveTextContent("The photo could not be read.");
    expect(screen.getByRole("button", { name: "Save Live Photo…" })).toBeDisabled();
    view.unmount();

    render(dialog(null));
    const share = within(await screen.findByRole("dialog", { name: "Share photo" }));
    expect(share.queryByRole("radio", { name: "Live Photo" })).toBeNull();
    expect(share.getByRole("button", { name: "Copy image" })).toBeInTheDocument();
  });

  it("says so when this computer has no video encoder", async () => {
    vi.stubGlobal("VideoEncoder", undefined);
    const live = liveOf(["/pics/a.jpg", "/pics/b.jpg"], 0);
    render(dialog(live));
    expect(await screen.findByRole("alert")).toHaveTextContent("This computer can't make Live Photo video.");
    expect(live.loadFrame).not.toHaveBeenCalled();
  });
});

describe("making a Live Photo from the library", () => {
  function bridge(extra: Record<string, unknown> = {}) {
    window.still = {
      platform: "darwin", chrome: "mac", track: vi.fn(), setLanguage: vi.fn(),
      windowState: async () => ({ maximized: false, fullscreen: false, focused: true }),
      onWindowState: () => () => {}, onMenuCommand: () => () => {},
      ...extra,
    } as unknown as NonNullable<typeof window.still>;
  }

  it("offers it on a burst frame and opens the share card on the Live Photo", async () => {
    bridge({ livePhotoDialog: vi.fn() });
    const preview = vi.fn(async (_path: string) => ({ jpegBase64: "QUJD", width: 1600, height: 900 }));
    render(<App browser={browserWith({ preview })} />);
    fireEvent.contextMenu(await screen.findByText("IMG_2.JPG"));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Make Live Photo…" }));
    const share = within(await screen.findByRole("dialog", { name: "Share photo" }));
    expect(share.getByRole("radio", { name: "Live Photo" })).toBeChecked();
    await waitFor(() => expect(share.getByTestId("live-status")).toHaveTextContent("3 burst frames"));
    // The three frames are read as they were taken, whatever order the scan listed them in.
    expect(preview.mock.calls.map(([path]) => path).slice(-3)).toEqual(["/pics/IMG_1.JPG", "/pics/IMG_2.JPG", "/pics/IMG_3.JPG"]);
    await userEvent.click(share.getByRole("button", { name: "Done" }));

    // A plain Share… on a burst frame starts on the photo and still offers the Live Photo.
    fireEvent.contextMenu(await screen.findByText("IMG_1.JPG"));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Share…" }));
    const plain = within(await screen.findByRole("dialog", { name: "Share photo" }));
    expect(plain.getByRole("radio", { name: "Photo" })).toBeChecked();
    expect(plain.getByRole("radio", { name: "Live Photo" })).toBeInTheDocument();
    await userEvent.click(plain.getByRole("button", { name: "Done" }));

    // A photo outside any burst has only the share card.
    fireEvent.contextMenu(await screen.findByText("solo.JPG"));
    expect(await screen.findByRole("menuitem", { name: "Share…" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Make Live Photo…" })).toBeNull();
    await userEvent.click(screen.getByRole("menuitem", { name: "Share…" }));
    const solo = within(await screen.findByRole("dialog", { name: "Share photo" }));
    expect(solo.queryByRole("radio", { name: "Live Photo" })).toBeNull();
  });

  it("saves the pair where the user chose, movie beside photo, and says which files", async () => {
    const livePhotoDialog = vi.fn(async () => ({ photo: "/out/IMG_2_Still Bird.jpg", movie: "/out/IMG_2_Still Bird.mov" }));
    const saveFile = vi.fn(async () => {});
    bridge({ livePhotoDialog, saveFile });
    const liveShare = await import("@/model/liveShare");
    const render_ = vi.spyOn(liveShare, "renderLivePhoto").mockImplementation(async (input) => {
      input.onProgress?.(input.frames.length, input.frames.length);
      return { photo: Uint8Array.from([1]), movie: Uint8Array.from([2, 2]) };
    });
    try {
      render(<App browser={browserWith()} />);
      fireEvent.contextMenu(await screen.findByText("IMG_2.JPG"));
      await userEvent.click(await screen.findByRole("menuitem", { name: "Make Live Photo…" }));
      const share = within(await screen.findByRole("dialog", { name: "Share photo" }));
      await waitFor(() => expect(share.getByRole("button", { name: "Save Live Photo…" })).toBeEnabled());
      await userEvent.click(share.getByRole("button", { name: "Save Live Photo…" }));
      expect(await screen.findByText("Saved the Live Photo: IMG_2_Still Bird.jpg and IMG_2_Still Bird.mov. Import both together; the video alone is an ordinary video.")).toBeInTheDocument();
      expect(livePhotoDialog).toHaveBeenCalledWith({ title: "Save Live Photo", defaultName: "IMG_2_Still Bird.jpg", extensions: ["jpg"] });
      // IMG_2 is the middle frame of three, and the card's choices go with it.
      expect(render_.mock.calls[0][0]).toMatchObject({ key: 1, speed: 2, options: { style: "classic", frame: true } });
      expect(render_.mock.calls[0][0].frames).toHaveLength(3);
      expect(saveFile.mock.calls).toEqual([
        ["/out/IMG_2_Still Bird.mov", Uint8Array.from([2, 2])],
        ["/out/IMG_2_Still Bird.jpg", Uint8Array.from([1])],
      ]);

      // Cancelling the save panel draws and writes nothing.
      livePhotoDialog.mockResolvedValueOnce(null as never);
      await userEvent.click(share.getByRole("button", { name: "Save Live Photo…" }));
      await waitFor(() => expect(livePhotoDialog).toHaveBeenCalledTimes(2));
      expect(render_).toHaveBeenCalledTimes(1);
      expect(saveFile).toHaveBeenCalledTimes(2);
    } finally {
      render_.mockRestore();
    }
  });

  it("saves the Live Photo straight into Photos on a Mac, asking for access before making it", async () => {
    const order: string[] = [];
    const allow = vi.fn(async () => { order.push("allow"); });
    const add = vi.fn(async (_name: string, _files: { photo: Uint8Array; movie: Uint8Array }) => { order.push("add"); });
    const livePhotoDialog = vi.fn();
    const saveFile = vi.fn();
    bridge({ livePhotoDialog, saveFile, livePhotoToPhotos: { allow, add } });
    const liveShare = await import("@/model/liveShare");
    const render_ = vi.spyOn(liveShare, "renderLivePhoto").mockImplementation(async (input) => {
      order.push("render");
      input.onProgress?.(input.frames.length, input.frames.length);
      return { photo: Uint8Array.from([1]), movie: Uint8Array.from([2, 2]) };
    });
    try {
      render(<App browser={browserWith()} />);
      fireEvent.contextMenu(await screen.findByText("IMG_2.JPG"));
      await userEvent.click(await screen.findByRole("menuitem", { name: "Make Live Photo…" }));
      const share = within(await screen.findByRole("dialog", { name: "Share photo" }));
      await waitFor(() => expect(share.getByRole("button", { name: "Save to Photos" })).toBeEnabled());
      // Saving the two files is still offered beside it.
      expect(share.getByRole("button", { name: "Save Live Photo…" })).toBeEnabled();
      expect(share.getByText(/^Save to Photos adds it to your Photos library as one Live Photo\./)).toBeInTheDocument();
      await userEvent.click(share.getByRole("button", { name: "Save to Photos" }));
      expect(await screen.findByText("Added the Live Photo to Photos.")).toBeInTheDocument();
      expect(order).toEqual(["allow", "render", "add"]);
      // Photos keeps the name the files would have had; nothing is written to a folder.
      expect(add.mock.calls).toEqual([["IMG_2_Still Bird.jpg", { photo: Uint8Array.from([1]), movie: Uint8Array.from([2, 2]) }]]);
      expect(render_.mock.calls[0][0]).toMatchObject({ key: 1, speed: 2, options: { style: "classic", frame: true } });
      expect(livePhotoDialog).not.toHaveBeenCalled();
      expect(saveFile).not.toHaveBeenCalled();

      // Without access nothing is drawn or added, and the dialog says why, in the window's language.
      act(() => setLanguage("zh-Hans"));
      allow.mockRejectedValueOnce(new Error(PHOTOS_ACCESS_NEEDED));
      await userEvent.click(share.getByRole("button", { name: "存入“照片”" }));
      expect(await share.findByRole("alert")).toHaveTextContent("Still Bird 需要访问系统相册的权限。请在“系统设置 › 隐私与安全性 › 照片”中允许，然后重试。");
      expect(render_).toHaveBeenCalledTimes(1);
      expect(add).toHaveBeenCalledTimes(1);
      expect(share.getByText(/^存入“照片”会把它作为一张实况照片直接加入图库。/)).toBeInTheDocument();

      // What Photos refuses is reported, and the dialog stays open to try again or save the files.
      add.mockRejectedValueOnce(new Error("Photos did not add the Live Photo."));
      await userEvent.click(share.getByRole("button", { name: "存入“照片”" }));
      await waitFor(() => expect(share.getByRole("alert")).toHaveTextContent("“照片”没有加入这张实况照片。"));
      expect(share.getByRole("button", { name: "存入“照片”" })).toBeEnabled();
      expect(share.getByRole("button", { name: "保存实况照片…" })).toBeEnabled();
    } finally {
      render_.mockRestore();
      act(() => setLanguage("en"));
    }
  });

  it("offers Photos only where there is a Photos library to save into", async () => {
    // Windows, or a bridge from before this button: the two files are the way out.
    bridge({ livePhotoDialog: vi.fn() });
    render(<App browser={browserWith()} />);
    fireEvent.contextMenu(await screen.findByText("IMG_2.JPG"));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Make Live Photo…" }));
    const share = within(await screen.findByRole("dialog", { name: "Share photo" }));
    await waitFor(() => expect(share.getByRole("button", { name: "Save Live Photo…" })).toBeEnabled());
    expect(share.queryByRole("button", { name: "Save to Photos" })).toBeNull();
    expect(share.getByText(/select both and import them into Photos on a Mac/)).toBeInTheDocument();
  });

  it("opens the Live Photo from a burst's own view, in Chinese too", async () => {
    bridge({ livePhotoDialog: vi.fn() });
    render(<App browser={browserWith()} />);
    await screen.findByText("IMG_2.JPG");
    fireEvent.click(within(screen.getByTestId("sidebar")).getByRole("button", { name: "Bursts" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Show the 3 frames of this burst" })[0]);
    act(() => setLanguage("zh-Hans"));
    await userEvent.click(await screen.findByRole("button", { name: "合成实况照片…" }));
    const share = within(await screen.findByRole("dialog", { name: "分享照片" }));
    expect(share.getByRole("radio", { name: "实况照片" })).toBeChecked();
    await waitFor(() => expect(share.getByTestId("live-status")).toHaveTextContent("3 个连拍帧 · 1.5 秒"));
    expect(share.getByRole("checkbox", { name: "带卡片相框" })).toBeChecked();
    expect(share.getByRole("button", { name: "保存实况照片…" })).toBeEnabled();
    expect(share.getByText(/两个文件在一起才是实况照片.*单独的视频只是一段普通视频。/)).toBeInTheDocument();
  });

  it("leaves Live Photos out where the window can't save one", async () => {
    // An older bridge without the Live Photo save panel.
    bridge();
    render(<App browser={browserWith()} />);
    fireEvent.contextMenu(await screen.findByText("IMG_2.JPG"));
    expect(await screen.findByRole("menuitem", { name: "Share…" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Make Live Photo…" })).toBeNull();
  });
});
