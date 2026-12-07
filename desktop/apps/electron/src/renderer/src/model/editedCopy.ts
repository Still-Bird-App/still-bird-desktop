import type { ExportFormat } from "./browse";

export function editedCopyPath(source: string, filename: string, format: ExportFormat): string {
  const name = filename.trim();
  if (!name || name === "." || name === ".." || /[<>:"/\\|?*\u0000-\u001f]/.test(name) || /[. ]$/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) {
    throw new Error("Enter a valid filename without folder separators.");
  }
  const cut = Math.max(source.lastIndexOf("/"), source.lastIndexOf("\\"));
  if (cut < 0) throw new Error("The original photo could not be read.");
  const extension = format === "jpeg" ? "jpg" : format;
  const stem = name.replace(/\.(jpe?g|png|tiff?)$/i, "");
  return `${source.slice(0, cut + 1)}${stem}.${extension}`;
}
