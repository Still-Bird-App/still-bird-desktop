import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import packs from "../shared/region-packs.json";

type Pack = typeof packs[number];

/** Fixed English messages, so the renderer can translate them. */
export const REGION_DOWNLOAD_FAILED = "The bird region could not be downloaded. Check your connection and try again.";
export const REGION_VERIFICATION_FAILED = "The downloaded bird region failed verification. Please try again.";

const pending = new Map<string, Promise<void>>();

export function installRegion(cache: string, baseURL: string, region: unknown): Promise<void> {
  const pack = packs.find((item) => item.id === region);
  if (!pack) throw new Error("Unknown bird region.");
  const destination = join(cache, pack.id);
  const active = pending.get(destination);
  if (active) return active;
  const task = download(cache, baseURL, pack, destination).finally(() => pending.delete(destination));
  pending.set(destination, task);
  return task;
}

async function download(cache: string, baseURL: string, pack: Pack, destination: string) {
  // A folder save can fail after the pack was installed. A retry must also
  // work offline if the renderer still has its old list of installed regions.
  if (await installed(destination, pack)) return;
  await mkdir(cache, { recursive: true });
  const stage = await mkdtemp(join(cache, ".download-"));
  try {
    for (const file of pack.files) {
      const data = await fetchFile(new URL(pack.version + "/" + file.name, baseURL), file.bytes);
      if (!data || sha256(data) !== file.sha256) throw new Error(REGION_VERIFICATION_FAILED);
      await writeFile(join(stage, file.name), data);
    }
    // A damaged or partial earlier install is replaced only after every new file verifies.
    await rm(destination, { recursive: true, force: true });
    await rename(stage, destination);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

async function installed(destination: string, pack: Pack): Promise<boolean> {
  for (const file of pack.files) {
    const bytes = await readFile(join(destination, file.name)).catch(() => null);
    if (!bytes || bytes.length !== file.bytes || sha256(bytes) !== file.sha256) return false;
  }
  return true;
}

/** The file's bytes, or `null` when the server sent a different size. */
async function fetchFile(url: URL, size: number): Promise<Buffer | null> {
  const data = Buffer.alloc(size);
  let offset = 0;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!response.ok || !response.body) throw new Error("HTTP " + response.status);
    for await (const chunk of response.body) {
      if (offset + chunk.length > size) return null;
      data.set(chunk, offset);
      offset += chunk.length;
    }
  } catch (error) {
    console.warn("Bird region download failed:", url.href, error);
    throw new Error(REGION_DOWNLOAD_FAILED);
  }
  return offset === size ? data : null;
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}
