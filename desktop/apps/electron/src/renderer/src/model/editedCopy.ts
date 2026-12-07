import type { ExportFormat } from "./browse";

const INVALID_FILENAME = /[<>:"/\\|?*\u0000-\u001f]/;
const RESERVED_WINDOWS_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

export function exportExtension(format: ExportFormat): string {
  return format === "jpeg" ? "jpg" : format;
}

export function originalOverwriteFormat(pathOrName: string): ExportFormat | null {
  const match = /\.([^./\\]+)$/.exec(pathOrName.trim());
  if (!match) return null;
  const ext = match[1].toLowerCase();
  if (ext === "jpg" || ext === "jpeg") return "jpeg";
  if (ext === "png") return "png";
  if (ext === "tif" || ext === "tiff") return "tiff";
  return null;
}

export function editedCopyFilename(filename: string, format: ExportFormat): string {
  const name = filename.trim();
  if (!name || name === "." || name === ".." || INVALID_FILENAME.test(name) || /[. ]$/.test(name) || RESERVED_WINDOWS_NAME.test(name)) {
    throw new Error("Enter a valid filename without folder separators.");
  }
  const stem = name.replace(/\.(jpe?g|png|tiff?)$/i, "");
  return `${stem}.${exportExtension(format)}`;
}

export function editedCopyPath(source: string, filename: string, format: ExportFormat): string {
  const cut = Math.max(source.lastIndexOf("/"), source.lastIndexOf("\\"));
  if (cut < 0) throw new Error("The original photo could not be read.");
  return `${source.slice(0, cut + 1)}${editedCopyFilename(filename, format)}`;
}

function normalizePath(value: string): string {
  const replaced = value.replace(/\\/g, "/");
  return replaced.length > 1 ? replaced.replace(/\/+$/, "") : replaced;
}

export function isSamePath(a: string, b: string): boolean {
  return normalizePath(a) === normalizePath(b);
}

export function isInsideFolder(filePath: string, folderPath: string): boolean {
  const file = normalizePath(filePath);
  const folder = normalizePath(folderPath);
  if (!file || !folder || file === folder) return false;
  if (folder === "/") return file.startsWith("/");
  return file.startsWith(`${folder}/`);
}
