import { createReadStream, realpathSync, statSync } from "node:fs";
import { extname, sep } from "node:path";
import { Readable } from "node:stream";
import { protocol } from "electron";
import { MEDIA_SCHEME } from "../shared/ipc";

/** Movie extensions the engine lists as videos. Only these are served. */
const VIDEO_TYPES: Record<string, string> = {
  ".mov": "video/quicktime",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".avi": "video/x-msvideo",
  ".mpg": "video/mpeg",
  ".mpeg": "video/mpeg",
  ".3gp": "video/3gpp",
  ".3g2": "video/3gpp2",
  ".mts": "video/mp2t",
  ".m2ts": "video/mp2t",
};

/** Folders the window opened. A video is served only from inside one of them. */
const roots = new Set<string>();
// Windows scans can return the same file as either a regular or verbatim path.
const resolveMediaPath = process.platform === "win32" ? realpathSync.native : realpathSync;

export function registerMediaScheme() {
  protocol.registerSchemesAsPrivileged([
    { scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } },
  ]);
}

export function allowMediaRoot(folder: string) {
  try {
    roots.add(resolveMediaPath(folder));
  } catch {
    // A folder that can't be resolved serves nothing.
  }
}

/** Answers the one folder whose JPEGs the window may show: the field guide's pictures. */
let pictureFolder: (() => string) | null = null;

export function servePicturesFrom(folder: () => string) {
  pictureFolder = folder;
}

/** The real path of a video inside an opened folder, or of a field guide picture, or null. */
export function servablePath(requested: string): string | null {
  const extension = extname(requested).toLowerCase();
  const type = VIDEO_TYPES[extension];
  if (!type && !(extension === ".jpg" && pictureFolder)) return null;
  let real: string;
  try {
    real = resolveMediaPath(requested);
  } catch {
    return null;
  }
  if (!type) {
    try {
      const root = resolveMediaPath(pictureFolder!());
      return real.startsWith(root.endsWith(sep) ? root : root + sep) ? real : null;
    } catch {
      return null;
    }
  }
  for (const root of roots) {
    if (real === root || real.startsWith(root.endsWith(sep) ? root : root + sep)) return real;
  }
  return null;
}

/** Parse one `bytes=` range. Videos seek with these. */
export function parseRange(header: string | null, size: number): { start: number; end: number } | null {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;
  const [, first, last] = match;
  let start: number;
  let end: number;
  if (first === "" && last === "") return null;
  if (first === "") {
    const suffix = Number(last);
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(first);
    end = last === "" ? size - 1 : Math.min(Number(last), size - 1);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return null;
  return { start, end };
}

/**
 * `prepare` runs before a path is looked up. A video in the Photos library is
 * fetched to its path here, the first time it is played.
 */
export function handleMediaRequests(prepare?: (path: string) => Promise<void>) {
  protocol.handle(MEDIA_SCHEME, async (request) => {
    const url = new URL(request.url);
    const requested = decodeURIComponent(url.pathname.replace(/^\//, ""));
    if (prepare) await prepare(requested).catch(() => {});
    const path = servablePath(requested);
    if (!path) return new Response("Not found", { status: 404 });
    const size = statSync(path).size;
    const extension = extname(path).toLowerCase();
    const type = VIDEO_TYPES[extension] ?? (extension === ".jpg" ? "image/jpeg" : "application/octet-stream");
    const range = parseRange(request.headers.get("range"), size);
    // The window reads poster frames into a canvas, which needs a CORS-clean response.
    const headers = { "Content-Type": type, "Accept-Ranges": "bytes", "Access-Control-Allow-Origin": "*" };
    if (!range) {
      const body = Readable.toWeb(createReadStream(path)) as ReadableStream;
      return new Response(body, { status: 200, headers: { ...headers, "Content-Length": String(size) } });
    }
    const body = Readable.toWeb(createReadStream(path, { start: range.start, end: range.end })) as ReadableStream;
    return new Response(body, {
      status: 206,
      headers: {
        ...headers,
        "Content-Length": String(range.end - range.start + 1),
        "Content-Range": `bytes ${range.start}-${range.end}/${size}`,
      },
    });
  });
}
