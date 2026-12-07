/**
 * The Mac's Photos library, opened in place. An album opens like a folder:
 * the window is given a folder path that stands for the album, and the main
 * process answers for it from PhotoKit instead of the disk.
 */

/** Folder in the app's data that holds everything kept for the Photos library. */
export const PHOTOS_FOLDER = "Apple Photos";
/** One folder per opened album, named for it. Originals fetched from any album sit beside these. */
export const PHOTOS_ALBUMS = "Albums";
export const PHOTOS_ORIGINALS = "Originals";

export type PhotosAlbumRole = "library" | "favorites" | "recentlyAdded" | "bursts" | "videos";

export type PhotosAlbum = {
  id: string;
  title: string;
  /** `smart` albums are the ones Photos keeps itself, such as Favorites. */
  kind: "smart" | "album";
  role?: PhotosAlbumRole;
  /** The folders an album sits in, such as "Trips / 2025". */
  folder?: string;
  /** Photos and videos; hidden items are not counted. */
  count: number;
};

/**
 * What macOS has decided about the Photos library. `notDetermined` means it has not asked
 * yet; `limited` means the person chose some photos, and only those can be seen.
 */
export type PhotosAccess = "notDetermined" | "authorized" | "limited" | "denied" | "restricted";

/** What organizing added to Photos, kept so Undo can take exactly that out again. */
export type PhotosOrganizeRecord = {
  folder: { id: string; title: string; created: boolean };
  /** Folders organizing made inside `folder`, each with how many folders deep it sits. */
  folders?: Array<{ id: string; title: string; depth: number }>;
  albums: Array<{ id: string; title: string; created: boolean; added: string[] }>;
};

/** Top-level folder in Photos for the albums Still Bird makes. */
export const PHOTOS_ORGANIZE_FOLDER = "Still Bird";

/** Whether a folder path stands for an album of the Photos library. */
export function isPhotosAlbumFolder(path: string | null | undefined): boolean {
  return typeof path === "string" && path.includes(`/${PHOTOS_FOLDER}/${PHOTOS_ALBUMS}/`);
}

/**
 * Shown when macOS has not given, or has taken away, access to Photos. Fixed
 * English text from the main process; the window translates it.
 */
export const PHOTOS_ACCESS_NEEDED =
  "Still Bird needs permission to use your Photos library. Allow it in System Settings › Privacy & Security › Photos, then try again.";
