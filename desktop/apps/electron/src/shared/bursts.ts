/**
 * Bursts: photos one camera took in quick succession, grouped from recorded
 * metadata alone, like `PhotoBurstDetector` in the Mac app. Frames share a
 * folder, camera, lens, file format, and pixel size, and follow each other
 * within one second. Videos and photos without a capture time or camera never
 * join a burst. RAW+JPEG pairs form two parallel bursts.
 */

export const MAXIMUM_FRAME_INTERVAL_MS = 1000;

export type BurstFrameInfo = {
  /** Where the frame was taken from, when that isn't the folder in its path. */
  folder?: string;
  path: string;
  name: string;
  extension: string;
  width?: number;
  height?: number;
  capturedAt?: string | null;
  camera?: string | null;
  lens?: string | null;
  media?: string;
};

export type Burst = {
  /** The first frame's path, unique among bursts. */
  id: string;
  /** At least two paths, earliest first. */
  frames: string[];
  startedAt: number;
};

/** A frame's technical rank. Any bird quality score ranks above a whole-frame score. */
export type FrameRank = {
  basis: "birdQuality" | "wholeFrame";
  score: number;
  focusScore: number;
  exposureScore: number;
  subjectSizeScore: number;
};

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function folderOf(path: string): string {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return cut >= 0 ? path.slice(0, cut) : "";
}

function formatOf(extension: string): string {
  const ext = extension.replace(/^\./, "").toLowerCase();
  if (ext === "jpg" || ext === "jpeg" || ext === "jpe") return "jpeg";
  if (ext === "tif" || ext === "tiff") return "tiff";
  if (ext === "heic" || ext === "heif") return "heic";
  return ext;
}

/** Capture time with fractions of a second, or null. */
export function captureTime(capturedAt: string | null | undefined): number | null {
  if (!capturedAt) return null;
  const time = Date.parse(capturedAt);
  return Number.isFinite(time) ? time : null;
}

/** Bursts newest first, like the grid's default order. */
export function detectBursts(photos: readonly BurstFrameInfo[]): Burst[] {
  const sequences = new Map<string, Array<{ path: string; name: string; time: number }>>();
  for (const photo of photos) {
    const time = captureTime(photo.capturedAt);
    if (photo.media === "video" || time === null || !photo.camera) continue;
    const long = Math.max(photo.width ?? 0, photo.height ?? 0);
    const short = Math.min(photo.width ?? 0, photo.height ?? 0);
    const key = [photo.folder ?? folderOf(photo.path), photo.camera, photo.lens ?? "", formatOf(photo.extension), long, short].join("\u0000");
    let sequence = sequences.get(key);
    if (!sequence) sequences.set(key, (sequence = []));
    sequence.push({ path: photo.path, name: photo.name, time });
  }
  const bursts: Burst[] = [];
  for (const sequence of sequences.values()) {
    if (sequence.length < 2) continue;
    // Cameras number files in sequence, which orders frames recorded within the same second.
    sequence.sort((a, b) => a.time - b.time || names.compare(a.name, b.name) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    let run: typeof sequence = [];
    const close = () => {
      if (run.length > 1) bursts.push({ id: run[0].path, frames: run.map((frame) => frame.path), startedAt: run[0].time });
      run = [];
    };
    for (const frame of sequence) {
      const previous = run[run.length - 1];
      if (previous && frame.time - previous.time > MAXIMUM_FRAME_INTERVAL_MS) close();
      run.push(frame);
    }
    close();
  }
  return bursts.sort((a, b) => b.startedAt - a.startedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function compareRanks(a: FrameRank, b: FrameRank): number {
  const basis = (rank: FrameRank) => (rank.basis === "birdQuality" ? 1 : 0);
  return (
    basis(a) - basis(b) ||
    a.score - b.score ||
    a.focusScore - b.focusScore ||
    a.exposureScore - b.exposureScore ||
    a.subjectSizeScore - b.subjectSizeScore
  );
}

/** The highest-ranked frame, or null while no frame has a rank. Earlier frames win ties. */
export function bestFrame(burst: Burst, rank: (path: string) => FrameRank | null): string | null {
  let best: { path: string; rank: FrameRank } | null = null;
  for (const path of burst.frames) {
    const frameRank = rank(path);
    if (!frameRank) continue;
    if (!best || compareRanks(frameRank, best.rank) > 0) best = { path, rank: frameRank };
  }
  return best?.path ?? null;
}

/** Whole-frame score from sharpness and exposure, as the Mac app weighs them. */
export function wholeFrameRank(focusScore: number, exposureScore: number): FrameRank {
  const score = Math.round(Math.min(100, Math.max(0, 0.7 * focusScore + 0.3 * exposureScore)));
  return { basis: "wholeFrame", score, focusScore, exposureScore, subjectSizeScore: 0 };
}

export type BurstIndex = {
  bursts: Burst[];
  /** Frame path to its burst. */
  byPath: Map<string, Burst>;
  /** Burst id to its best frame, once frames are ranked. */
  best: Map<string, string>;
  /** Burst id to the frame its collapsed card shows. */
  cover: Map<string, string>;
};

/**
 * Index bursts with their best frames and covers. Before frames are compared,
 * a burst's cover is a favorite frame, or its first frame.
 */
export function indexBursts(
  bursts: readonly Burst[],
  rank: (path: string) => FrameRank | null,
  favorite: (path: string) => boolean,
): BurstIndex {
  const byPath = new Map<string, Burst>();
  const best = new Map<string, string>();
  const cover = new Map<string, string>();
  for (const burst of bursts) {
    for (const path of burst.frames) byPath.set(path, burst);
    const top = bestFrame(burst, rank);
    if (top) best.set(burst.id, top);
    cover.set(burst.id, top ?? burst.frames.find(favorite) ?? burst.frames[0]);
  }
  return { bursts: bursts.slice(), byPath, best, cover };
}

/** Frames of one burst, best first; unranked frames follow in capture order. */
export function framesBestFirst(burst: Burst, rank: (path: string) => FrameRank | null): string[] {
  const order = new Map(burst.frames.map((path, index) => [path, index]));
  return burst.frames.slice().sort((a, b) => {
    const left = rank(a);
    const right = rank(b);
    if (left && right) return compareRanks(right, left) || order.get(a)! - order.get(b)!;
    if (left) return -1;
    if (right) return 1;
    return order.get(a)! - order.get(b)!;
  });
}

/**
 * Frames to mark for Trash: measured frames below each best frame. Best frames,
 * favorites, and rated photos stay unmarked.
 */
export function framesBelowBest(
  index: BurstIndex,
  rank: (path: string) => FrameRank | null,
  protectedPath: (path: string) => boolean,
): string[] {
  const marked: string[] = [];
  for (const burst of index.bursts) {
    const best = index.best.get(burst.id);
    if (!best) continue;
    for (const path of burst.frames) {
      if (path === best || protectedPath(path) || !rank(path)) continue;
      marked.push(path);
    }
  }
  return marked;
}
