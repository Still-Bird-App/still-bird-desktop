import { t } from "@/lib/i18n";
import type { MovieColor, MovieSample } from "./livePhoto";

/**
 * The moving half of a Live Photo made from a burst: which frames it uses, how
 * fast they play, and the H.264 encoder that turns drawn frames into samples.
 */

/** The movie's frame rate. Each burst frame is held for a whole number of these. */
export const LIVE_FRAME_RATE = 30;

/** Burst frames shown each second. */
export const LIVE_SPEEDS = [2, 5, 10, 15, 30] as const;
export type LiveSpeed = (typeof LIVE_SPEEDS)[number];

/** A longer burst uses this many frames around the key photo. */
export const LIVE_FRAME_LIMIT = 150;

/** The movie's longer side, in pixels, at most. */
export const LIVE_VIDEO_EDGE = 1920;

/** The fastest speed that still plays for a second and a half; a short burst plays slowest. */
export function defaultLiveSpeed(frames: number): LiveSpeed {
  for (let index = LIVE_SPEEDS.length - 1; index > 0; index -= 1) {
    if (frames / LIVE_SPEEDS[index] >= 1.5) return LIVE_SPEEDS[index];
  }
  return LIVE_SPEEDS[0];
}

export function liveSeconds(frames: number, speed: LiveSpeed): number {
  return frames / speed;
}

/**
 * The frames a Live Photo plays, in capture order, and the key photo's place
 * among them. A burst over the limit keeps the frames nearest the key photo.
 */
export function liveFrames(frames: readonly string[], key: string, limit = LIVE_FRAME_LIMIT): { paths: string[]; key: number } {
  const at = Math.max(0, frames.indexOf(key));
  if (frames.length <= limit) return { paths: frames.slice(), key: at };
  const start = Math.min(frames.length - limit, Math.max(0, at - Math.floor(limit / 2)));
  return { paths: frames.slice(start, start + limit), key: at - start };
}

/** The movie's pixel size for a card: the same shape, even sides, no larger than the limit. */
export function liveVideoSize(width: number, height: number, edge = LIVE_VIDEO_EDGE): { width: number; height: number } {
  const scale = Math.min(1, edge / Math.max(width, height));
  const even = (value: number) => Math.max(2, Math.round((value * scale) / 2) * 2);
  return { width: even(width), height: even(height) };
}

/** How large the dialog keeps each frame for its moving preview, so a long burst stays light. */
export function livePreviewEdge(frames: number): number {
  return frames <= 30 ? 1280 : frames <= 80 ? 800 : 560;
}

/** The part of a frame to draw so it fills `target` without stretching. */
export function coverCrop(source: { width: number; height: number }, target: { width: number; height: number }) {
  const scale = Math.max(target.width / source.width, target.height / source.height);
  const width = Math.min(source.width, target.width / scale);
  const height = Math.min(source.height, target.height / scale);
  return { x: (source.width - width) / 2, y: (source.height - height) / 2, width, height };
}

export type EncodedMovie = { samples: MovieSample[]; description: Uint8Array; color: MovieColor | null };

export type MovieEncoder = {
  /** Add `copies` consecutive movie frames showing `source`. */
  add(source: CanvasImageSource, copies: number): Promise<void>;
  finish(): Promise<EncodedMovie>;
  close(): void;
};

const PRIMARIES: Record<string, number> = { bt709: 1, bt470bg: 5, smpte170m: 6 };
const TRANSFERS: Record<string, number> = { bt709: 1, smpte170m: 6, "iec61966-2-1": 13 };
const MATRICES: Record<string, number> = { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6 };

/** QuickTime color numbers for what the encoder reports; null when it reports something else. */
export function movieColor(space: { primaries?: string | null; transfer?: string | null; matrix?: string | null } | null | undefined): MovieColor | null {
  const primaries = PRIMARIES[space?.primaries ?? ""];
  const transfer = TRANSFERS[space?.transfer ?? ""];
  const matrix = MATRICES[space?.matrix ?? ""];
  return primaries === undefined || transfer === undefined || matrix === undefined ? null : { primaries, transfer, matrix };
}

/** H.264 profiles to ask for, best first: High, Main, then Constrained Baseline. */
function codecs(width: number, height: number): string[] {
  const blocks = Math.ceil(width / 16) * Math.ceil(height / 16);
  // Level 4 holds 1080p at 30 frames a second; larger cards need 5.1.
  const level = blocks <= 8192 ? "28" : "33";
  return [`avc1.6400${level}`, `avc1.4d00${level}`, `avc1.42e0${level}`];
}

export function liveVideoAvailable(): boolean {
  return typeof VideoEncoder !== "undefined" && typeof VideoFrame !== "undefined" && typeof createImageBitmap !== "undefined";
}

/** An H.264 encoder for frames of this size, using the computer's hardware encoder when it has one. */
export async function openMovieEncoder(width: number, height: number): Promise<MovieEncoder> {
  if (!liveVideoAvailable()) throw new Error(t("This computer can't make Live Photo video."));
  let config: VideoEncoderConfig | null = null;
  search: for (const hardwareAcceleration of ["no-preference", "prefer-software"] as const) {
    for (const codec of codecs(width, height)) {
      const candidate: VideoEncoderConfig = {
        codec,
        width,
        height,
        // About a tenth of a bit for each pixel of each frame, like a phone's Live Photo.
        bitrate: Math.round(width * height * LIVE_FRAME_RATE * 0.12),
        framerate: LIVE_FRAME_RATE,
        avc: { format: "avc" },
        hardwareAcceleration,
        latencyMode: "quality",
      };
      if ((await VideoEncoder.isConfigSupported(candidate)).supported) {
        config = candidate;
        break search;
      }
    }
  }
  if (!config) throw new Error(t("This computer can't make Live Photo video."));

  const samples: Array<MovieSample & { time: number }> = [];
  let description: Uint8Array | null = null;
  let color: MovieColor | null = null;
  let failure: Error | null = null;
  const encoder = new VideoEncoder({
    output(chunk, metadata) {
      const record = metadata?.decoderConfig?.description;
      if (record && !description) {
        description = ArrayBuffer.isView(record) ? new Uint8Array(record.buffer, record.byteOffset, record.byteLength).slice() : new Uint8Array(record).slice();
        color = movieColor(metadata?.decoderConfig?.colorSpace);
      }
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      samples.push({ data, key: chunk.type === "key", time: chunk.timestamp });
    },
    error(error) {
      failure = error;
    },
  });
  encoder.configure(config);
  let count = 0;

  return {
    async add(source, copies) {
      for (let copy = 0; copy < copies; copy += 1) {
        if (failure) throw failure;
        const frame = new VideoFrame(source, {
          timestamp: Math.round((count * 1_000_000) / LIVE_FRAME_RATE),
          duration: Math.round(1_000_000 / LIVE_FRAME_RATE),
        });
        try {
          // A key frame each second keeps seeking and trimming quick.
          encoder.encode(frame, { keyFrame: count % LIVE_FRAME_RATE === 0 });
        } finally {
          frame.close();
        }
        count += 1;
      }
      // Let the encoder catch up instead of queueing a whole burst of frames.
      while (encoder.encodeQueueSize > 4 && !failure) {
        await new Promise<void>((resolve) => {
          // An encoder that fails stops dequeueing, so the wait also ends on a timer.
          const timer = setTimeout(resolve, 100);
          encoder.addEventListener("dequeue", () => { clearTimeout(timer); resolve(); }, { once: true });
        });
      }
    },
    async finish() {
      await encoder.flush();
      if (failure) throw failure;
      if (!description || samples.length !== count) throw new Error(t("The Live Photo video could not be made."));
      // The movie index assumes display order, which holds while the encoder makes no B-frames.
      for (let index = 1; index < samples.length; index += 1) {
        if (samples[index].time <= samples[index - 1].time) throw new Error(t("The Live Photo video could not be made."));
      }
      return { samples: samples.map(({ data, key }) => ({ data, key })), description, color };
    },
    close() {
      if (encoder.state !== "closed") encoder.close();
    },
  };
}
