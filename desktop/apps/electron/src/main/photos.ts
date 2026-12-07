import { execFile, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import type { PhotosImport } from "../shared/ipc";

export function parsePhotosReply(stdout: string): { cancelled: boolean; imported: number; failed: number } {
  const reply = JSON.parse(stdout);
  if (typeof reply?.cancelled !== "boolean" || !Number.isSafeInteger(reply.imported) || reply.imported < 0 ||
      !Number.isSafeInteger(reply.failed) || reply.failed < 0) throw new Error("Invalid response from Photos.");
  return reply;
}

/** One picker at a time; all filesystem destinations are owned by main. */
export class PhotosImporter {
  private running = false;
  private child: ChildProcess | null = null;
  stop() { this.child?.kill(); }

  async open(binary: string, root: string, language: string): Promise<PhotosImport | null> {
    if (this.running) throw new Error("A Photos import is already open.");
    this.running = true;
    let destination: string | undefined;
    let keep = false;
    try {
      await mkdir(root, { recursive: true });
      destination = await mkdtemp(join(root, "Photos-"));
      const folder = destination;
      const stdout = await new Promise<string>((resolve, reject) => {
        this.child = execFile(binary, [folder, language], { maxBuffer: 64 * 1024 }, (error, stdout) => {
          this.child = null;
          if (error) reject(new Error("Photos could not open or the import was interrupted. Please try again."));
          else resolve(stdout);
        });
      });
      const reply = parsePhotosReply(stdout);
      if (reply.cancelled) return null;
      if (reply.imported === 0) throw new Error("No photos could be imported. Download the selected items in Photos and try again.");
      keep = true;
      return { folder, imported: reply.imported, failed: reply.failed };
    } finally {
      try {
        if (destination && !keep) await rm(destination, { recursive: true, force: true });
      } finally { this.running = false; }
    }
  }
}
