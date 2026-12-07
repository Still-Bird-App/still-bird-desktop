import { act, fireEvent, render, screen, waitFor, within } from "@/test-utils";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import { PhotosAlbumDialog } from "@/components/PhotosAlbumDialog";
import { WelcomeView } from "@/components/WelcomeView";
import { setLanguage } from "@/lib/i18n";
import { updateSettings } from "@/lib/settings";
import type { BirdInsight, FolderBrowser, FolderScan, ScannedPhoto } from "@/model/browse";
import { forgetRemoved, trashConfirmation, trashResultMessage } from "@/model/trash";
import type { MenuCommand } from "../../../shared/ipc";
import { PHOTOS_ACCESS_NEEDED, type PhotosAccess, type PhotosAlbum, type PhotosOrganizeRecord } from "../../../shared/photosLibrary";
import { scanTimeFilter } from "../../../shared/scanFilter";

// jsdom has no layout, so render every row the virtual grid would.
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    scrollToIndex() {},
    getTotalSize: () => count * 268,
    getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, key: index, start: index * 268 })),
  }),
}));

const ROOT = "/Users/me/Library/Application Support/Still Bird/Apple Photos";
const ALBUM_FOLDER = `${ROOT}/Albums/ALBUM-1~L0~040/Spring birds`;
const albums: PhotosAlbum[] = [
  { id: "LIB/L0/040", title: "Recents", kind: "smart", role: "library", count: 1280 },
  { id: "FAV/L0/040", title: "Favorites", kind: "smart", role: "favorites", count: 0 },
  { id: "ALBUM-1/L0/040", title: "Spring birds", kind: "album", folder: "Trips / 2026", count: 3 },
  { id: "ALBUM-2/L0/040", title: "Family", kind: "album", count: 12 },
];

function item(id: string, name: string, extra: Partial<ScannedPhoto> = {}): ScannedPhoto {
  return {
    name,
    relativePath: name,
    path: `${ROOT}/Originals/${id}/L0/001/${name}`,
    bytes: 1000,
    modifiedUnixMs: Date.UTC(2024, 4, 1, 7),
    extension: name.split(".").pop() ?? "jpg",
    width: 6000,
    height: 4000,
    capturedAt: null,
    rating: 0,
    mark: "none",
    camera: null,
    lens: null,
    media: "photo",
    ...extra,
  };
}

// Three frames a camera took within a second, then a video from another day.
const photos = [
  item("A", "IMG_1.HEIC", { capturedAt: "2024-05-01T07:00:00.100+08:00", mark: "keep" }),
  item("B", "IMG_2.HEIC", { capturedAt: "2024-05-01T07:00:00.400+08:00" }),
  item("C", "IMG_3.HEIC", { capturedAt: "2024-05-01T07:00:00.800+08:00" }),
  item("D", "clip.MOV", { capturedAt: "2024-05-02T09:00:00.000+08:00", media: "video", duration: 12.5 }),
];
const albumScan: FolderScan = { photos, reviewWarning: null, birds: [], library: "photos" };

function browserWith(overrides: Partial<FolderBrowser> = {}): FolderBrowser {
  return {
    startupFolder: async () => null,
    pickFolder: async () => null,
    scanFolder: async (path) => (path === ALBUM_FOLDER ? albumScan : { photos: [item("Z", "disk.jpg", { path: "/pics/disk.jpg" })], reviewWarning: null }),
    thumbnail: async () => ({ jpegBase64: "QUFB", width: 4, height: 2 }),
    preview: async () => ({ jpegBase64: "QUJD", width: 1600, height: 900 }),
    saveReview: async () => {},
    reveal: async () => {},
    copyText: async () => {},
    ...overrides,
  };
}

type Bridge = NonNullable<typeof window.still>;
type PhotosBridge = NonNullable<Bridge["photosLibrary"]>;
/** macOS has already allowed Photos unless `access` says otherwise. */
function bridge(photosLibrary: Omit<PhotosBridge, "access"> & Partial<Pick<PhotosBridge, "access">>): { send: (command: MenuCommand) => void } {
  let listener: ((command: MenuCommand) => void) | undefined;
  window.still = {
    platform: "darwin", chrome: "mac", track: vi.fn(), setLanguage: vi.fn(),
    windowState: async () => ({ maximized: false, fullscreen: false, focused: true }),
    onWindowState: () => () => {},
    onMenuCommand: (next: (command: MenuCommand) => void) => { listener = next; return () => {}; },
    openWith: vi.fn(async () => {}),
    photosLibrary: { access: async () => "authorized", ...photosLibrary },
  } as unknown as Bridge;
  return { send: (command) => listener?.(command) };
}

const gridCount = () => Number(screen.getByRole("grid").getAttribute("data-photo-count"));

/** Open the "Spring birds" album from the welcome view. */
async function openAlbum(browser: FolderBrowser, open = vi.fn(async () => ALBUM_FOLDER)) {
  bridge({ albums: async () => albums, open });
  render(<App browser={browser} />);
  fireEvent.click(await screen.findByRole("button", { name: "Open Photos library…" }));
  const dialog = await screen.findByRole("dialog", { name: "Open Photos Library" });
  fireEvent.click(await within(dialog).findByRole("button", { name: /Spring birds/ }));
  await waitFor(() => expect(gridCount()).toBe(4));
  return open;
}

afterEach(() => {
  setLanguage("en");
  delete (window as { still?: unknown }).still;
});

describe("choosing an album", () => {
  it("is offered only on a Mac, beside importing copies", () => {
    const openPhotos = vi.fn();
    const { rerender } = render(<WelcomeView canOpen onOpen={() => {}} onImportPhotos={() => {}} />);
    expect(screen.queryByRole("button", { name: "Open Photos library…" })).toBeNull();
    rerender(<WelcomeView canOpen onOpen={() => {}} onImportPhotos={() => {}} onOpenPhotos={openPhotos} />);
    fireEvent.click(screen.getByRole("button", { name: "Open Photos library…" }));
    expect(openPhotos).toHaveBeenCalledOnce();
    rerender(<WelcomeView canOpen={false} onOpen={() => {}} onOpenPhotos={openPhotos} />);
    expect(screen.getByRole("button", { name: "Open Photos library…" })).toBeDisabled();
  });

  it("lists Photos' own albums and the person's, with counts and folders, and filters them", async () => {
    const onOpen = vi.fn();
    render(<PhotosAlbumDialog state={{ status: "ready", albums }} onOpen={onOpen} onAllow={() => {}} onRetry={() => {}} onClose={() => {}} />);
    const own = screen.getByRole("region", { name: "Kept by Photos" });
    expect(within(own).getByRole("button", { name: /Recents/ })).toHaveTextContent("1,280 photos");
    // Nothing to browse in an empty album.
    expect(within(own).getByRole("button", { name: /Favorites/ })).toBeDisabled();
    const mine = screen.getByRole("region", { name: "My Albums" });
    expect(within(mine).getByRole("button", { name: /Spring birds/ })).toHaveTextContent("Trips / 2026");
    await userEvent.type(screen.getByRole("searchbox", { name: "Search albums" }), "2026 spring");
    expect(screen.getAllByRole("button", { name: /photos?$/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: /Spring birds/ }));
    expect(onOpen).toHaveBeenCalledWith(albums[2]);
    await userEvent.clear(screen.getByRole("searchbox", { name: "Search albums" }));
    await userEvent.type(screen.getByRole("searchbox", { name: "Search albums" }), "penguins");
    expect(screen.getByRole("status")).toHaveTextContent("No albums match your search.");
  });

  it("narrows an album by capture or modification date only, and says why there is no file creation date", async () => {
    const onOpen = vi.fn();
    const picker = <PhotosAlbumDialog state={{ status: "ready", albums }} onOpen={onOpen} onAllow={() => {}} onRetry={() => {}} onClose={() => {}} />;
    const { rerender } = render(picker);
    const toggle = screen.getByRole("checkbox", { name: /Filter by time/ });
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    // An album waits until there is a day to open it by.
    expect(screen.getByRole("button", { name: /Spring birds/ })).toBeDisabled();
    expect(screen.getByText("Choose a start date, an end date, or both.")).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole("combobox", { name: "Filter by" }));
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Capture date", "Modification date"]);
    await user.click(screen.getByRole("option", { name: "Capture date" }));
    expect(screen.getByText("Photos finds these items itself, so the rest of the library is not read.")).toBeInTheDocument();
    expect(screen.getByText("Photos keeps no separate file creation date, so that filter is for folders only.")).toBeInTheDocument();
    await user.click(screen.getByRole("combobox", { name: "Filter by" }));
    await user.click(screen.getByRole("option", { name: "Modification date" }));
    expect(screen.getByText(/The date an item last changed in Photos\. Editing it, marking it a favorite, or changing its details all count/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2024-05-01" } });
    fireEvent.click(screen.getByRole("button", { name: /Spring birds/ }));
    expect(onOpen).toHaveBeenCalledWith(albums[2], scanTimeFilter("modified", "2024-05-01", null));

    setLanguage("zh-Hans");
    rerender(<PhotosAlbumDialog state={{ status: "ready", albums }} onOpen={onOpen} onAllow={() => {}} onRetry={() => {}} onClose={() => {}} />);
    expect(screen.getByRole("checkbox", { name: /按时间过滤扫描/ })).toBeChecked();
    expect(screen.getByRole("combobox", { name: "过滤依据" })).toHaveTextContent("修改时间");
    expect(screen.getByText("系统相册没有独立的文件创建时间，该选项仅适用于文件夹。")).toBeInTheDocument();
  });

  it("opens an album by the chosen dates, shows them, offers the same two dates to change them, and starts the next album without", async () => {
    const scanFolder = vi.fn<FolderBrowser["scanFolder"]>(async () => albumScan);
    const menu = bridge({ albums: async () => albums, open: async () => ALBUM_FOLDER });
    render(<App browser={browserWith({ scanFolder })} />);
    fireEvent.click(await screen.findByRole("button", { name: "Open Photos library…" }));
    let dialog = await screen.findByRole("dialog", { name: "Open Photos Library" });
    fireEvent.click(await within(dialog).findByRole("checkbox", { name: /Filter by time/ }));
    fireEvent.change(within(dialog).getByLabelText("From"), { target: { value: "2024-05-01" } });
    fireEvent.change(within(dialog).getByLabelText("To"), { target: { value: "2024-05-02" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /Spring birds/ }));
    await waitFor(() => expect(gridCount()).toBe(4));
    const filter = scanTimeFilter("captured", "2024-05-01", "2024-05-02");
    expect(scanFolder.mock.calls).toEqual([[ALBUM_FOLDER, expect.any(Function), undefined, filter]]);
    const status = screen.getByRole("group", { name: "Scan filter" });
    expect(status).toHaveTextContent("Scan filter: Capture date, 2024-05-01 to 2024-05-02");

    // Changing the dates of an open album offers what Photos can search by, and nothing else.
    fireEvent.click(within(status).getByRole("button", { name: "Change" }));
    const change = await screen.findByRole("dialog", { name: "Scan by time" });
    expect(change).toHaveTextContent("Photos keeps no separate file creation date, so that filter is for folders only.");
    const user = userEvent.setup();
    await user.click(within(change).getByRole("combobox", { name: "Filter by" }));
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Capture date", "Modification date"]);
    await user.click(screen.getByRole("option", { name: "Modification date" }));
    fireEvent.click(within(change).getByRole("button", { name: "Scan" }));
    await waitFor(() => expect(scanFolder).toHaveBeenLastCalledWith(ALBUM_FOLDER, expect.any(Function), undefined, scanTimeFilter("modified", "2024-05-01", "2024-05-02")));
    await waitFor(() => expect(screen.getByRole("group", { name: "Scan filter" })).toHaveTextContent("Scan filter: Modification date, 2024-05-01 to 2024-05-02"));

    // The album list opens with the filter off again, and an album opened that way is whole.
    await act(async () => menu.send("open-photos"));
    dialog = await screen.findByRole("dialog", { name: "Open Photos Library" });
    expect(await within(dialog).findByRole("checkbox", { name: /Filter by time/ })).not.toBeChecked();
    fireEvent.click(within(dialog).getByRole("button", { name: /Spring birds/ }));
    await waitFor(() => expect(scanFolder.mock.calls.at(-1)).toEqual([ALBUM_FOLDER, expect.any(Function)]));
    await waitFor(() => expect(screen.queryByRole("group", { name: "Scan filter" })).toBeNull());
  });

  it("says what macOS is about to ask, and that photos stay on this Mac, before it asks", async () => {
    let access: PhotosAccess = "notDetermined";
    const listAlbums = vi.fn(async () => { access = "authorized"; return albums; });
    bridge({ access: async () => access, albums: listAlbums, open: async () => ALBUM_FOLDER });
    render(<App browser={browserWith()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Open Photos library…" }));
    const dialog = await screen.findByRole("dialog", { name: "Open Photos Library" });
    const note = await within(dialog).findByRole("region", { name: "Allow full access to Photos" });
    expect(note).toHaveTextContent("Choose “Allow Full Access”, so every album and photo can be browsed and organized here.");
    expect(note).toHaveTextContent("Your photos stay on this Mac. Still Bird never uploads them.");
    // Nothing has asked macOS yet, and leaving here never does.
    expect(listAlbums).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Open Photos Library" })).toBeNull());
    expect(listAlbums).not.toHaveBeenCalled();

    // The note comes back until macOS has an answer, in the window's language.
    act(() => setLanguage("zh-Hans"));
    fireEvent.click(screen.getByRole("button", { name: "打开系统相册…" }));
    const again = await screen.findByRole("region", { name: "请允许完全访问系统相册" });
    expect(again).toHaveTextContent("请选择“允许完全访问”");
    expect(again).toHaveTextContent("照片始终留在这台 Mac 上，Still Bird 不会上传。");
    fireEvent.click(screen.getByRole("button", { name: "继续" }));
    expect(await screen.findByRole("button", { name: /Spring birds/ })).toBeInTheDocument();
    expect(listAlbums).toHaveBeenCalledOnce();
    expect(screen.queryByRole("region", { name: "请允许完全访问系统相册" })).toBeNull();
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("reminds the person to choose Allow Full Access while macOS waits for an answer", async () => {
    let answer!: (list: PhotosAlbum[]) => void;
    const listAlbums = vi.fn(() => new Promise<PhotosAlbum[]>((resolve) => { answer = resolve; }));
    let access: PhotosAccess = "notDetermined";
    bridge({ access: async () => access, albums: listAlbums, open: async () => ALBUM_FOLDER });
    render(<App browser={browserWith()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Open Photos library…" }));
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("status")).toHaveTextContent("macOS is asking about your Photos library. Choose “Allow Full Access”.");
    // The person selected some photos instead: the list says why it is short and where to change that.
    access = "limited";
    await act(async () => answer(albums));
    expect(await screen.findByRole("note")).toHaveTextContent("Still Bird can see only the photos you selected.");
    expect(screen.getByRole("note")).toHaveTextContent("choose Full Access for Still Bird in System Settings › Privacy & Security › Photos");
    act(() => setLanguage("zh-Hans"));
    expect(screen.getByRole("note")).toHaveTextContent("请在“系统设置 › 隐私与安全性 › 照片”中为 Still Bird 选择“完全访问”");
  });

  it("goes straight to the albums once macOS has allowed access, without the note or the reminder", async () => {
    let answer!: (list: PhotosAlbum[]) => void;
    const listAlbums = vi.fn(() => new Promise<PhotosAlbum[]>((resolve) => { answer = resolve; }));
    bridge({ albums: listAlbums, open: async () => ALBUM_FOLDER });
    render(<App browser={browserWith()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Open Photos library…" }));
    await waitFor(() => expect(listAlbums).toHaveBeenCalledOnce());
    expect(screen.getByRole("status")).toHaveTextContent("Reading your albums from Photos…");
    expect(screen.getByRole("status")).not.toHaveTextContent("Allow Full Access");
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
    await act(async () => answer(albums));
    expect(await screen.findByRole("button", { name: /Spring birds/ })).toBeInTheDocument();
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("says how to allow access when macOS refuses, in the window's language, and tries again", async () => {
    const listAlbums = vi.fn<() => Promise<PhotosAlbum[]>>().mockRejectedValueOnce(new Error(PHOTOS_ACCESS_NEEDED)).mockResolvedValue(albums);
    bridge({ albums: listAlbums, open: async () => ALBUM_FOLDER });
    render(<App browser={browserWith()} />);
    act(() => setLanguage("zh-Hans"));
    fireEvent.click(await screen.findByRole("button", { name: "打开系统相册…" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("请在“系统设置 › 隐私与安全性 › 照片”中允许");
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("button", { name: /Spring birds/ })).toBeInTheDocument();
    expect(listAlbums).toHaveBeenCalledTimes(2);
  });

  it("opens from the Mac's File menu too", async () => {
    const menu = bridge({ albums: async () => albums, open: async () => ALBUM_FOLDER });
    render(<App browser={browserWith()} />);
    await screen.findByRole("button", { name: "Open Photos library…" });
    await act(async () => menu.send("open-photos"));
    expect(await screen.findByRole("dialog", { name: "Open Photos Library" })).toBeInTheDocument();
  });
});

describe("an album open in place", () => {
  it("opens like a folder, is remembered, and says where its photos live", async () => {
    const scanFolder = vi.fn(browserWith().scanFolder);
    const open = await openAlbum(browserWith({ scanFolder }));
    expect(open).toHaveBeenCalledWith({ id: "ALBUM-1/L0/040", title: "Spring birds" });
    expect(scanFolder).toHaveBeenCalledWith(ALBUM_FOLDER, expect.any(Function));
    expect(screen.queryByRole("dialog", { name: "Open Photos Library" })).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Spring birds" })).toBeInTheDocument();
    expect(screen.getByText("Photos library")).toBeInTheDocument();
    // Favorites in Photos arrive as Favorite marks.
    expect(screen.getByRole("button", { name: "Remove IMG_1.HEIC from Favorites" })).toBeInTheDocument();
    // In the recent list it reads as an album, not as a path inside the app's data.
    fireEvent.click(screen.getByRole("button", { name: "Back to home" }));
    const recent = within(screen.getByRole("region", { name: "Recent folders" }));
    expect(recent.getByRole("button", { name: /^Spring birds/ })).toHaveTextContent("Photos library");
    expect(recent.queryByText(ALBUM_FOLDER)).toBeNull();
  });

  it("takes a video's poster from Photos instead of fetching the movie", async () => {
    const thumbnail = vi.fn(async () => ({ jpegBase64: "QUFB", width: 4, height: 2 }));
    await openAlbum(browserWith({ thumbnail }));
    await waitFor(() => expect(thumbnail).toHaveBeenCalledWith(photos[3].path));
    // Photos knows the length; the movie is never opened to measure it.
    expect(screen.getByTestId("video-badge")).toHaveTextContent("0:13");
  });

  it("groups frames taken within a second into a burst, though Photos doesn't name the camera", async () => {
    await openAlbum(browserWith());
    fireEvent.click(screen.getByRole("button", { name: "Collapse bursts" }));
    expect(screen.getByRole("button", { name: "Show the 3 frames of this burst" })).toBeInTheDocument();
    expect(gridCount()).toBe(2);
  });

  it("leaves out what needs a file of the person's own", async () => {
    await openAlbum(browserWith());
    fireEvent.click(within(screen.getByRole("grid")).getByText("IMG_2.HEIC"));
    const panel = await screen.findByRole("complementary", { name: "Bird details" });
    expect(within(panel).queryByRole("button", { name: "Show in Finder" })).toBeNull();
    expect(within(panel).queryByRole("button", { name: "Open in external editor" })).toBeNull();
    expect(within(panel).getByRole("button", { name: /Share/ })).toBeInTheDocument();
    // A folder on disk opened next has them again.
    updateSettings({ recentFolders: ["/pics"] });
    fireEvent.click(screen.getByRole("button", { name: "Back to home" }));
    fireEvent.click(within(screen.getByRole("region", { name: "Recent folders" })).getByRole("button", { name: /^pics/ }));
    await waitFor(() => expect(gridCount()).toBe(1));
    expect(screen.queryByText("Photos library")).toBeNull();
    fireEvent.click(within(screen.getByRole("grid")).getByText("disk.jpg"));
    expect(within(await screen.findByRole("complementary", { name: "Bird details" })).getByRole("button", { name: "Show in Finder" })).toBeInTheDocument();
  });

  it("deletes through Photos after saying it can't be undone here", async () => {
    const commitTrash = vi.fn(async (files: Array<{ path: string }>) => ({
      moved: [], deleted: files.map((file) => file.path), missing: [], failures: [], library: "photos" as const,
    }));
    await openAlbum(browserWith({
      planTrash: async (files) => ({ trashLabel: "Recently Deleted", local: files, permanent: [], library: "photos" }),
      commitTrash,
    }));
    fireEvent.click(screen.getByRole("button", { name: "Mark IMG_2.HEIC for Trash" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete marked from Photos" }));
    const confirm = await screen.findByRole("alertdialog", { name: "Delete 1 item from Photos?" });
    expect(confirm).toHaveTextContent("Recently Deleted");
    expect(confirm).toHaveTextContent("Undo in Still Bird can't bring them back");
    fireEvent.click(within(confirm).getByRole("button", { name: "Delete from Photos" }));
    await waitFor(() => expect(gridCount()).toBe(3));
    expect(commitTrash).toHaveBeenCalledWith([{ path: photos[1].path, bytes: 1000, modifiedUnixMs: photos[1].modifiedUnixMs, permanent: false }]);
    expect(screen.getByRole("status")).toHaveTextContent("1 item moved to Recently Deleted in Photos. Restore from the Photos app if you change your mind.");
    // Nothing for Undo to bring back.
    expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
  });

  it("keeps everything when the person declines macOS's confirmation", async () => {
    await openAlbum(browserWith({
      planTrash: async (files) => ({ trashLabel: "Recently Deleted", local: files, permanent: [], library: "photos" }),
      commitTrash: async () => ({ moved: [], deleted: [], missing: [], failures: [], library: "photos", cancelled: true }),
    }));
    fireEvent.click(screen.getByRole("button", { name: "Mark IMG_2.HEIC for Trash" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete marked from Photos" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete from Photos" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(gridCount()).toBe(4);
    expect(screen.getByRole("status")).toHaveTextContent("Nothing was deleted from Photos.");
    expect(screen.getByRole("button", { name: "Unmark IMG_2.HEIC for Trash" })).toBeInTheDocument();
  });

  it("organizes by date into albums, without rescanning, and Undo takes the items out again", async () => {
    const record: PhotosOrganizeRecord = {
      folder: { id: "F", title: "Still Bird", created: true },
      albums: [{ id: "D1", title: "2024-05-01", created: true, added: ["A", "B", "C"] }, { id: "D2", title: "2024-05-02", created: true, added: ["D"] }],
    };
    const moved = photos.map((photo) => ({ from: photo.path, to: photo.path, bytes: 1000, modifiedUnixMs: photo.modifiedUnixMs }));
    const organizeByDate = vi.fn(async () => ({ moved, failures: [], createdFolders: ["2024-05-01", "2024-05-02"], library: "photos" as const, record }));
    const restoreOrganize = vi.fn(async () => ({ moved, failures: [], createdFolders: [] }));
    const scanFolder = vi.fn(browserWith().scanFolder);
    await openAlbum(browserWith({ scanFolder, organizeByDate, restoreOrganize }));
    fireEvent.click(within(screen.getByTestId("sidebar")).getByRole("button", { name: "Organize by date…" }));
    const confirm = await screen.findByRole("alertdialog", { name: "Add 4 items to date albums in Photos?" });
    expect(confirm).toHaveTextContent("2 albums in all");
    expect(confirm).toHaveTextContent("nothing is moved, copied, or deleted");
    fireEvent.click(within(confirm).getByRole("button", { name: "Organize" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Added 4 items to their date albums in Photos."));
    // Photos are filed under the day on this computer's clock, which the capture times above
    // put on different dates in different time zones.
    const localDay = (captured: string) => {
      const date = new Date(captured);
      return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
    };
    expect(organizeByDate).toHaveBeenCalledWith(photos.map((photo) => expect.objectContaining({ path: photo.path, day: localDay(photo.capturedAt!) })));
    expect(scanFolder).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Took 4 items out of their date albums in Photos."));
    expect(restoreOrganize).toHaveBeenCalledWith(moved, ["2024-05-01", "2024-05-02"], record);
    expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
    expect(scanFolder).toHaveBeenCalledTimes(1);
  });
});

describe("organizing an album by taxonomy", () => {
  const egret = (path: string): BirdInsight => ({
    path, label: "Little Egret", level: "species", speciesCode: "litegr", scientificName: "Egretta garzetta", confidence: 0.9, detectorScore: 0.9,
    qualityScore: 70, focusScore: 70, exposureScore: 70, subjectSizeScore: 70, recommended: false,
  });
  const scan: FolderScan = { ...albumScan, birds: [egret(photos[0].path), egret(photos[2].path)] };

  it("adds identified birds to albums inside folders in Photos, without rescanning, and Undo takes them out", async () => {
    const record: PhotosOrganizeRecord = {
      folder: { id: "F", title: "Still Bird", created: true },
      folders: [{ id: "O", title: "Pelecaniformes", depth: 1 }],
      albums: [{ id: "E", title: "Herons, Egrets, and Bitterns", created: true, added: ["C", "A"] }],
    };
    const moved = [photos[0], photos[2]].map((photo) => ({ from: photo.path, to: photo.path, bytes: 1000, modifiedUnixMs: photo.modifiedUnixMs }));
    const organizeIntoFolders = vi.fn(async () => ({ moved, failures: [], createdFolders: ["Herons, Egrets, and Bitterns"], library: "photos" as const, record }));
    const restoreOrganize = vi.fn(async () => ({ moved, failures: [], createdFolders: [] }));
    const scanFolder = vi.fn(async () => scan);
    await openAlbum(browserWith({ scanFolder, organizeIntoFolders, restoreOrganize }));
    fireEvent.click(within(screen.getByTestId("sidebar")).getByRole("button", { name: "Organize by taxonomy…" }));
    const confirm = await screen.findByRole("alertdialog", { name: "Add 2 items to taxonomy albums in Photos?" });
    expect(confirm).toHaveTextContent("nothing is moved, copied, or deleted");
    // The example starts at Still Bird's folder in Photos and ends at the album.
    expect(within(confirm).getByTestId("organize-taxonomy-example")).toHaveTextContent(/^For exampleStill BirdPelecaniformesHerons, Egrets, and BitternsEgrettaLittle Egret$/);
    expect(confirm).toHaveTextContent("1 album will hold the items.");
    expect(confirm).toHaveTextContent("2 items without an identified bird are left out.");
    fireEvent.click(within(confirm).getByRole("radio", { name: "Family" }));
    expect(within(confirm).getByTestId("organize-taxonomy-example")).toHaveTextContent(/^For exampleStill BirdPelecaniformesHerons, Egrets, and Bitterns$/);
    fireEvent.click(within(confirm).getByRole("button", { name: "Organize" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Added 2 items to their taxonomy albums in Photos. Find the albums in the Still Bird folder in Photos."));
    expect(organizeIntoFolders).toHaveBeenCalledWith([photos[2], photos[0]].map((photo) => expect.objectContaining({ path: photo.path, folder: ["Pelecaniformes", "Herons, Egrets, and Bitterns"] })));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(gridCount()).toBe(4);
    expect(scanFolder).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Took 2 items out of their taxonomy albums in Photos."));
    expect(restoreOrganize).toHaveBeenCalledWith(moved, ["Herons, Egrets, and Bitterns"], record);
    expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
    expect(scanFolder).toHaveBeenCalledTimes(1);
  });

  it("says so when every item was already in its album, and asks in Chinese", async () => {
    const record: PhotosOrganizeRecord = { folder: { id: "F", title: "Still Bird", created: false }, folders: [], albums: [{ id: "E", title: "Little Egret", created: false, added: [] }] };
    const organizeIntoFolders = vi.fn(async () => ({ moved: [], failures: [], createdFolders: [], library: "photos" as const, record }));
    await openAlbum(browserWith({ scanFolder: async () => scan, organizeIntoFolders }));
    act(() => setLanguage("zh-Hans"));
    fireEvent.click(within(screen.getByTestId("sidebar")).getByRole("button", { name: "按分类整理…" }));
    const confirm = await screen.findByRole("alertdialog", { name: "将 2 项加入系统相册的分类相簿？" });
    expect(confirm).toHaveTextContent("这些项目将加入 1 个相簿。");
    expect(within(confirm).getByRole("combobox", { name: "分组排序" })).toHaveTextContent("分类顺序");
    expect(within(confirm).getByRole("combobox", { name: "组内照片排序" })).toHaveTextContent("拍摄时间：从新到旧");
    expect(within(confirm).getByTestId("organize-taxonomy-example")).toHaveTextContent("Still Bird鹈形目 Pelecaniformes鹭科 Ardeidae");
    act(() => setLanguage("en"));
    fireEvent.click(within(confirm).getByRole("button", { name: "Organize" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Every item is already in its taxonomy album in Photos."));
    // Nothing was added, so there is nothing for Undo to take out.
    expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
  });

  it("has nothing to add while no bird is identified", async () => {
    await openAlbum(browserWith({ organizeIntoFolders: vi.fn() }));
    fireEvent.click(within(screen.getByTestId("sidebar")).getByRole("button", { name: "Organize by taxonomy…" }));
    const confirm = await screen.findByRole("alertdialog", { name: "Organize by taxonomy" });
    expect(confirm).toHaveTextContent("4 items without an identified bird are left out.");
    expect(confirm).toHaveTextContent("There's nothing to add at this level.");
    expect(within(confirm).getByRole("button", { name: "Organize" })).toBeDisabled();
  });
});

describe("deleting from Photos, in words", () => {
  const file = { path: "/a", bytes: 1, modifiedUnixMs: 1 };

  it("asks in Photos' terms and in Chinese", () => {
    const plan = { trashLabel: "Recently Deleted", local: [file, file], permanent: [], library: "photos" as const };
    expect(trashConfirmation(plan)).toMatchObject({ title: "Delete 2 items from Photos?", action: "Delete from Photos" });
    setLanguage("zh-Hans");
    expect(trashConfirmation(plan)).toMatchObject({ title: "从系统相册删除 2 项？", action: "从系统相册删除" });
    expect(trashConfirmation(plan)?.message).toContain("最近删除");
  });

  it("reports what Photos did, including items that were already gone", () => {
    const base = { moved: [], failures: [], library: "photos" as const };
    expect(trashResultMessage({ ...base, deleted: ["/a"], missing: ["/b", "/c"] }, "Recently Deleted")).toBe(
      "1 item moved to Recently Deleted in Photos. Restore from the Photos app if you change your mind. 2 items were already gone from Photos and removed from this view.",
    );
    expect(trashResultMessage({ ...base, deleted: [], missing: [] }, "Recently Deleted")).toBeNull();
  });

  it("forgets the review steps of deleted items and keeps the rest", () => {
    const stack = forgetRemoved([
      { kind: "review", path: "/a", index: 0, rating: 0, mark: "none" },
      { kind: "review", path: "/b", index: 1, rating: 3, mark: "keep" },
      { kind: "marks", changes: [{ path: "/a", mark: "none" }, { path: "/c", mark: "keep" }] },
      { kind: "reviews", changes: [{ path: "/a", rating: 1, mark: "none" }] },
      { kind: "organize", moved: [], createdFolders: [] },
    ], ["/a"]);
    expect(stack).toEqual([
      { kind: "review", path: "/b", index: 1, rating: 3, mark: "keep" },
      { kind: "marks", changes: [{ path: "/c", mark: "keep" }] },
      { kind: "organize", moved: [], createdFolders: [] },
    ]);
  });
});
