import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** Publish a complete executable on a new inode, preserving any running engine. */
export function installEngine(source, destination, { windows = process.platform === "win32" } = {}) {
  mkdirSync(dirname(destination), { recursive: true });
  const staging = mkdtempSync(join(dirname(destination), ".engine-"));
  try {
    const staged = join(staging, basename(destination));
    copyFileSync(source, staged);
    if (!windows) chmodSync(staged, 0o755);
    // Overwriting an executed Mach-O in place can leave macOS's cached code
    // signature attached to the old inode, causing SIGKILL despite valid bytes.
    renameSync(staged, destination);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
