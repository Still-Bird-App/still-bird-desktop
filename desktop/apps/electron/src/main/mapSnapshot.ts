import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { MapSnapshotRequest } from "../shared/ipc";

/**
 * Apple Maps pictures for the inspector's capture location on a Mac. MapKit
 * draws them in the Photos helper: the system's own map, in the window's
 * language and appearance. One map shows at a time, so a newer request replaces
 * one still waiting. Pictures are kept for the session.
 */

/** Runs the helper with these arguments and returns what it wrote. */
export type DrawMap = (args: string[]) => Promise<Buffer>;

const CACHE_LIMIT = 32;
/** After a failure, such as no connection, the window shows OpenStreetMap for a while instead of retrying every photo. */
export const RETRY_AFTER_MS = 30_000;

export function parseMapRequest(value: unknown): MapSnapshotRequest | null {
  if (!value || typeof value !== "object") return null;
  const { latitude, longitude, width, height, dark, language } = value as Record<string, unknown>;
  if (typeof latitude !== "number" || typeof longitude !== "number" || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  const side = (size: unknown): size is number => Number.isInteger(size) && (size as number) >= 16 && (size as number) <= 1024;
  if (!side(width) || !side(height)) return null;
  return { latitude, longitude, width, height, dark: dark === true, language: language === "zh-Hans" ? "zh-Hans" : "en" };
}

export function mapSnapshotArgs(request: MapSnapshotRequest): string[] {
  return [
    "--map-snapshot",
    request.latitude.toFixed(6),
    request.longitude.toFixed(6),
    String(request.width),
    String(request.height),
    request.dark ? "dark" : "light",
    // Place names in the window's language.
    "-AppleLanguages",
    request.language === "zh-Hans" ? "(zh-Hans)" : "(en)",
  ];
}

function isJpeg(bytes: Buffer): boolean {
  return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

type Waiting = { key: string; request: MapSnapshotRequest; resolve: (url: string | null) => void };

export class MapSnapshots {
  private readonly drawn = new Map<string, string>();
  private readonly pending = new Map<string, Promise<string | null>>();
  private waiting: Waiting | null = null;
  private busy = false;
  private retryAt = 0;

  constructor(
    private readonly draw: DrawMap,
    private readonly now: () => number = Date.now,
  ) {}

  /** A JPEG data URL, or null when the map couldn't be drawn or a newer request replaced this one. */
  get(request: MapSnapshotRequest): Promise<string | null> {
    const key = mapSnapshotArgs(request).join(" ");
    const drawn = this.drawn.get(key);
    if (drawn) {
      // Keep recently shown places longest.
      this.drawn.delete(key);
      this.drawn.set(key, drawn);
      return Promise.resolve(drawn);
    }
    const pending = this.pending.get(key);
    if (pending) return pending;
    if (this.now() < this.retryAt) return Promise.resolve(null);
    const result = new Promise<string | null>((resolve) => {
      this.waiting?.resolve(null);
      this.waiting = { key, request, resolve };
    });
    this.pending.set(key, result);
    void result.then(() => {
      if (this.pending.get(key) === result) this.pending.delete(key);
    });
    void this.next();
    return result;
  }

  private async next() {
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.waiting) {
        const { key, request, resolve } = this.waiting;
        this.waiting = null;
        try {
          const jpeg = await this.draw(mapSnapshotArgs(request));
          if (!isJpeg(jpeg)) throw new Error("The map helper returned no picture.");
          const url = `data:image/jpeg;base64,${jpeg.toString("base64")}`;
          this.drawn.set(key, url);
          if (this.drawn.size > CACHE_LIMIT) this.drawn.delete(this.drawn.keys().next().value!);
          resolve(url);
        } catch {
          this.retryAt = this.now() + RETRY_AFTER_MS;
          resolve(null);
        }
      }
    } finally {
      this.busy = false;
    }
  }
}

/**
 * Whether the bundled helper draws maps: bundle version 2 or later. An older
 * helper would take the request for a folder and open the Photos picker.
 */
export function helperDrawsMaps(binary: string): boolean {
  try {
    const plist = readFileSync(join(dirname(dirname(binary)), "Info.plist"), "utf8");
    const version = /<key>CFBundleVersion<\/key>\s*<string>(\d+)<\/string>/.exec(plist)?.[1];
    return Number(version) >= 2 && existsSync(binary);
  } catch {
    return false;
  }
}

/** The Photos helper draws the map; it exits within seconds, or is stopped. */
export function helperMap(binary: string): DrawMap {
  return (args) =>
    new Promise((resolve, reject) => {
      execFile(binary, args, { encoding: "buffer", maxBuffer: 4 * 1024 * 1024, timeout: 15_000 }, (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout);
      });
    });
}
