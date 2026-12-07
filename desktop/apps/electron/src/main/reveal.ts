import { stat } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";

/**
 * Why a photo couldn't be shown in Finder or File Explorer. The window
 * translates these, so each is also a key in the Chinese table.
 */
export const REVEAL_ERRORS = {
  missing: "This photo is no longer in its folder. It may have been moved, renamed, or deleted. Reload the folder to update the list.",
  unavailable: "This photo’s folder is unavailable. Check that its drive or server is connected and the folder hasn’t been moved, then try again.",
  denied: "Still Bird doesn’t have permission to open this photo’s folder.",
  failed: "This photo’s folder couldn’t be opened.",
} as const;

/** A disconnected network share can leave a file check waiting for a long time. */
export const REVEAL_TIMEOUT_MS = 5000;

const DENIED = new Set(["EACCES", "EPERM"]);
const GONE = new Set(["ENOENT", "ENOTDIR"]);
const OFFLINE = new Set(["EIO", "ETIMEDOUT", "EHOSTDOWN", "EHOSTUNREACH", "ENETUNREACH", "ENOTCONN", "ESTALE", "ENXIO", "ENODEV"]);

export type RevealDeps = {
  /** Resolves when the path exists; rejects with the system error otherwise. Defaults to `fs.stat`. */
  check?: (path: string) => Promise<unknown>;
  /** Opens the file's folder in Finder or File Explorer with the file selected. */
  show: (path: string) => void;
  timeoutMs?: number;
};

class TimedOut extends Error {}

function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimedOut()), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

function code(error: unknown): string {
  return typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
}

/**
 * Show a photo in Finder or File Explorer. The file is checked first because
 * Electron's shell gives no answer when the file has gone: the folder would
 * simply not open. Each failure says what happened and what to do.
 */
export async function revealFile(path: unknown, { check = stat, show, timeoutMs = REVEAL_TIMEOUT_MS }: RevealDeps): Promise<void> {
  if (typeof path !== "string" || !path.trim() || !isAbsolute(path)) throw new Error(REVEAL_ERRORS.missing);
  try {
    await within(check(path), timeoutMs);
  } catch (error) {
    throw new Error(await explain(path, error, check, timeoutMs));
  }
  try {
    show(path);
  } catch {
    throw new Error(REVEAL_ERRORS.failed);
  }
}

async function explain(path: string, error: unknown, check: (path: string) => Promise<unknown>, timeoutMs: number): Promise<string> {
  if (error instanceof TimedOut) return REVEAL_ERRORS.unavailable;
  const reason = code(error);
  if (DENIED.has(reason)) return REVEAL_ERRORS.denied;
  if (OFFLINE.has(reason)) return REVEAL_ERRORS.unavailable;
  if (!GONE.has(reason)) return REVEAL_ERRORS.failed;
  // The file is gone. If its folder is gone too, the drive or server is likely disconnected, or the folder moved.
  try {
    await within(check(dirname(path)), timeoutMs);
    return REVEAL_ERRORS.missing;
  } catch (folderError) {
    return DENIED.has(code(folderError)) ? REVEAL_ERRORS.denied : REVEAL_ERRORS.unavailable;
  }
}
