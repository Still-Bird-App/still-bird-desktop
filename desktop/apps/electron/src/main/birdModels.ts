import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readdir, rename, rm, stat, statfs } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import bundled from "../shared/bird-models.json";
import type { BirdModelFile, BirdModelSet, BirdModelsProgress, BirdModelsStatus } from "../shared/birdModels";

/** Fixed English messages, so the renderer can translate them. */
export const MODELS_DOWNLOAD_FAILED = "The bird recognition models could not be downloaded. Check your connection and try again.";
export const MODELS_VERIFICATION_FAILED = "The downloaded bird recognition models failed verification. Please try again.";
export const MODELS_NEED_SPACE = "There is not enough free disk space for the bird recognition models.";
export const MODELS_CANCELLED = "The download was cancelled.";

/** A download that sends nothing for this long is treated as failed. */
const STALLED_MS = 60_000;

type Options = {
  /** The folder the engine reads the models from. */
  directory: string;
  baseURL: string;
  models?: BirdModelSet;
  signal?: AbortSignal;
  onProgress?: (progress: BirdModelsProgress) => void;
};

const partial = (directory: string, file: BirdModelFile) => join(directory, file.name + ".gz.part");

async function size(path: string): Promise<number | null> {
  return (await stat(path).catch(() => null))?.size ?? null;
}

/** Installed models were verified before they were moved into place, so their size is enough here. */
export async function modelsStatus(directory: string, models: BirdModelSet = bundled): Promise<BirdModelsStatus> {
  const sizes = await Promise.all(models.files.map((file) => size(join(directory, file.name))));
  return {
    installed: models.files.every((file, index) => sizes[index] === file.bytes),
    downloadBytes: models.files.reduce((sum, file) => sum + file.downloadBytes, 0),
    installedBytes: models.files.reduce((sum, file) => sum + file.bytes, 0),
  };
}

let pending: Promise<void> | null = null;

/**
 * Download the models that are missing. An interrupted download keeps what it received and
 * continues from there the next time.
 */
export function installModels(options: Options): Promise<void> {
  pending ??= install(options).finally(() => { pending = null; });
  return pending;
}

async function install({ directory, baseURL, models = bundled, signal, onProgress }: Options) {
  await mkdir(directory, { recursive: true });
  const missing: Array<{ file: BirdModelFile; received: number }> = [];
  for (const file of models.files) {
    if (await size(join(directory, file.name)) !== file.bytes) missing.push({ file, received: await size(partial(directory, file)) ?? 0 });
  }
  const { bavail, bsize } = await statfs(directory);
  const needed = missing.reduce((sum, { file, received }) => sum + file.bytes + Math.max(0, file.downloadBytes - received), 0);
  if (bavail * bsize < needed) throw new Error(MODELS_NEED_SPACE);

  const totalBytes = missing.reduce((sum, { file }) => sum + file.downloadBytes, 0);
  let lastReport = 0;
  const report = (phase: BirdModelsProgress["phase"], force = false) => {
    if (!force && Date.now() - lastReport < 200) return;
    lastReport = Date.now();
    const receivedBytes = Math.min(totalBytes, missing.reduce((sum, item) => sum + item.received, 0));
    onProgress?.({ phase, receivedBytes, totalBytes });
  };
  for (const item of missing) {
    const { file } = item;
    report("downloading", true);
    await download(new URL(`${models.version}/${file.name}.gz`, baseURL), partial(directory, file), signal, (received) => {
      item.received = received;
      report("downloading");
    });
    report("installing", true);
    await unpack(directory, file, signal);
  }
}

/**
 * Delete the model versions beside `directory`, which an app update left behind. Only for the
 * folder the app manages, where every sibling is a model version.
 */
export async function removeOtherVersions(directory: string) {
  for (const entry of await readdir(dirname(directory), { withFileTypes: true }).catch(() => [])) {
    const other = join(dirname(directory), entry.name);
    if (entry.isDirectory() && other !== directory) await rm(other, { recursive: true, force: true });
  }
}

/** Fetch `url` into `path`, continuing after the bytes that are already there. */
async function download(url: URL, path: string, signal: AbortSignal | undefined, onReceived: (bytes: number) => void) {
  let received = await size(path) ?? 0;
  const stalled = new AbortController();
  let timer = setTimeout(() => stalled.abort(), STALLED_MS);
  try {
    const response = await fetch(url, {
      headers: received ? { Range: `bytes=${received}-` } : undefined,
      signal: signal ? AbortSignal.any([signal, stalled.signal]) : stalled.signal,
    });
    // 416: nothing lies beyond what was saved, so the file is complete.
    if (response.status === 416) return;
    if (!response.ok || !response.body) throw new Error("HTTP " + response.status);
    // A server that ignores Range sends the whole file again.
    if (response.status !== 206) received = 0;
    const count = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        clearTimeout(timer);
        timer = setTimeout(() => stalled.abort(), STALLED_MS);
        received += chunk.length;
        onReceived(received);
        done(null, chunk);
      },
    });
    await pipeline(response.body, count, createWriteStream(path, { flags: received ? "a" : "w" }));
  } catch (error) {
    if (signal?.aborted) throw new Error(MODELS_CANCELLED);
    console.warn("Bird model download failed:", url.href, error);
    throw new Error(MODELS_DOWNLOAD_FAILED);
  } finally {
    clearTimeout(timer);
  }
}

/** Unpack a downloaded model, and keep it only when it is byte for byte the published one. */
async function unpack(directory: string, file: BirdModelFile, signal: AbortSignal | undefined) {
  const packed = partial(directory, file);
  const unpacked = join(directory, file.name + ".tmp");
  const hash = createHash("sha256");
  let bytes = 0;
  try {
    const measure = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        bytes += chunk.length;
        hash.update(chunk);
        done(null, chunk);
      },
    });
    await pipeline(createReadStream(packed), createGunzip(), measure, createWriteStream(unpacked), { signal });
    if (bytes !== file.bytes || hash.digest("hex") !== file.sha256) throw new Error(MODELS_VERIFICATION_FAILED);
    await rename(unpacked, join(directory, file.name));
    await rm(packed, { force: true });
  } catch (error) {
    await rm(unpacked, { force: true });
    if (signal?.aborted) throw new Error(MODELS_CANCELLED);
    // What was downloaded cannot become the model, so the next attempt starts over.
    await rm(packed, { force: true });
    console.warn("Bird model verification failed:", file.name, error);
    throw new Error(MODELS_VERIFICATION_FAILED);
  }
}
