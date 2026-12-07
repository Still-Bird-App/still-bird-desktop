import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { copyFile, cp, rm, writeFile } from "node:fs/promises";
import { basename, extname, join, resolve, sep } from "node:path";
import {
  FIELD_GUIDE_LIMIT,
  speciesKey,
  type FieldGuide,
  type FieldGuideAdd,
  type FieldGuidePhoto,
  type FieldGuideSpecies,
} from "../shared/fieldGuide";

/** The collection's own files inside the field guide folder: the index and the pictures the window shows. */
const DATA = ".still-bird";
const INDEX = "field-guide.json";
const PREVIEWS = "previews";

type StoredPhoto = Omit<FieldGuidePhoto, "filePath" | "previewPath">;
type StoredSpecies = Omit<FieldGuideSpecies, "photos"> & { folder: string; photos: StoredPhoto[] };
type Stored = { version: 1; species: StoredSpecies[] };

export type FieldGuideDeps = {
  /** Remembers which folder holds the collection. */
  settingsFile: string;
  /** Where the collection goes until another folder is chosen. */
  defaultFolder: string;
  /** Moves a file to the Trash or Recycle Bin. */
  trash?: (path: string) => Promise<void>;
};

/** Characters neither macOS nor Windows accepts in a name, and names Windows reserves. */
export function safeName(name: string): string {
  const cleaned = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().replace(/[. ]+$/, "");
  if (!cleaned) return "Bird";
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(cleaned) ? `${cleaned} bird` : cleaned.slice(0, 80);
}

/**
 * The field guide on disk: one folder per species holding copies of the collected photos,
 * and an index beside them. Each change is written before it is answered.
 */
export class FieldGuideStore {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: FieldGuideDeps) {}

  folder(): string {
    try {
      const saved = JSON.parse(readFileSync(this.deps.settingsFile, "utf8")) as { folder?: unknown };
      if (typeof saved.folder === "string" && saved.folder.trim()) return saved.folder;
    } catch {
      // Nothing chosen yet.
    }
    return this.deps.defaultFolder;
  }

  /** Paths of the folders the window may show pictures from. */
  previewFolder(): string {
    return join(this.folder(), DATA, PREVIEWS);
  }

  load(): FieldGuide {
    return this.present(this.read());
  }

  /** Changes run one at a time, so two additions can't write over each other. */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work);
    this.queue = result.catch(() => {});
    return result;
  }

  add(photos: FieldGuideAdd[]): Promise<FieldGuide> {
    return this.serial(async () => {
      const stored = this.read();
      const root = this.folder();
      for (const photo of photos) {
        if (typeof photo.sourcePath !== "string" || typeof photo.label !== "string" || !photo.label.trim() || !(photo.preview instanceof Uint8Array)) {
          throw new Error("This photo could not be added to the field guide.");
        }
        const key = speciesKey(photo.code, photo.label);
        let species = stored.species.find((item) => item.key === key);
        if (!species) {
          const taken = new Set(stored.species.map((item) => item.folder.toLowerCase()));
          const wanted = safeName(typeof photo.folderName === "string" && photo.folderName.trim() ? photo.folderName : photo.label);
          let folder = wanted;
          for (let n = 2; taken.has(folder.toLowerCase()); n += 1) folder = `${wanted} ${n}`;
          species = {
            key,
            code: photo.code ?? null,
            label: photo.label,
            chineseName: photo.chineseName ?? null,
            scientificName: photo.scientificName ?? null,
            firstCollectedAt: Date.now(),
            folder,
            photos: [],
          };
          stored.species.push(species);
        }
        if (species.photos.some((item) => item.sourcePath === photo.sourcePath && item.id !== photo.replace)) continue;
        const replaced = photo.replace ? species.photos.findIndex((item) => item.id === photo.replace) : -1;
        if (replaced < 0 && species.photos.length >= FIELD_GUIDE_LIMIT) {
          throw new Error("This species already has three photos. Choose one to replace.");
        }
        const id = randomUUID();
        const directory = join(root, species.folder);
        mkdirSync(directory, { recursive: true });
        mkdirSync(join(root, DATA, PREVIEWS), { recursive: true });
        // An item still in the Photos library has no file of its own; its picture is kept instead.
        const original = existsSync(photo.sourcePath);
        const sourceName = basename(photo.sourcePath);
        const wanted = original ? sourceName : `${sourceName.slice(0, sourceName.length - extname(sourceName).length) || "Photo"}.jpg`;
        const stem = wanted.slice(0, wanted.length - extname(wanted).length);
        let name = wanted;
        for (let n = 2; existsSync(join(directory, name)); n += 1) name = `${stem} ${n}${extname(wanted)}`;
        if (original) await copyFile(photo.sourcePath, join(directory, name));
        else await writeFile(join(directory, name), photo.preview);
        await writeFile(join(root, DATA, PREVIEWS, `${id}.jpg`), photo.preview);
        const entry: StoredPhoto = {
          id,
          file: join(species.folder, name),
          sourcePath: photo.sourcePath,
          name: sourceName,
          collectedAt: Date.now(),
          capturedAt: photo.capturedAt ?? null,
          width: photo.width,
          height: photo.height,
          qualityScore: photo.qualityScore ?? null,
          camera: photo.camera ?? null,
        };
        if (replaced >= 0) {
          const old = species.photos[replaced];
          species.photos[replaced] = entry;
          await this.discard(root, old);
        } else species.photos.push(entry);
        this.write(stored);
      }
      return this.present(stored);
    });
  }

  remove(key: string, photo: string): Promise<FieldGuide> {
    return this.serial(async () => {
      const stored = this.read();
      const species = stored.species.find((item) => item.key === key);
      const index = species?.photos.findIndex((item) => item.id === photo) ?? -1;
      if (!species || index < 0) return this.present(stored);
      const [old] = species.photos.splice(index, 1);
      if (species.photos.length === 0) stored.species = stored.species.filter((item) => item !== species);
      this.write(stored);
      await this.discard(this.folder(), old);
      return this.present(stored);
    });
  }

  cover(key: string, photo: string): Promise<FieldGuide> {
    return this.serial(async () => {
      const stored = this.read();
      const species = stored.species.find((item) => item.key === key);
      const index = species?.photos.findIndex((item) => item.id === photo) ?? -1;
      if (species && index > 0) {
        const [chosen] = species.photos.splice(index, 1);
        species.photos.unshift(chosen);
        this.write(stored);
      }
      return this.present(stored);
    });
  }

  /** The path Finder or File Explorer should show: a photo, a species folder, or the whole guide. */
  revealPath(key?: string, photo?: string): string {
    const root = this.folder();
    mkdirSync(root, { recursive: true });
    const species = key ? this.read().species.find((item) => item.key === key) : undefined;
    if (!species) return root;
    const entry = photo ? species.photos.find((item) => item.id === photo) : undefined;
    return this.inside(root, entry ? entry.file : species.folder) ?? root;
  }

  /** Copy the collection into another folder and use it from now on. The old folder is left as it is. */
  moveTo(folder: string): Promise<FieldGuide> {
    return this.serial(async () => {
      const from = this.folder();
      const to = resolve(folder);
      if (to !== resolve(from)) {
        if (to.startsWith(resolve(from) + sep) || resolve(from).startsWith(to + sep)) {
          throw new Error("Choose a folder outside the current field guide folder.");
        }
        mkdirSync(to, { recursive: true });
        // A folder that already holds a field guide is opened as it is.
        if (!existsSync(join(to, DATA, INDEX)) && existsSync(join(from, DATA, INDEX))) {
          await cp(from, to, { recursive: true, errorOnExist: false, force: false });
        }
        mkdirSync(join(this.deps.settingsFile, ".."), { recursive: true });
        writeFileSync(this.deps.settingsFile, JSON.stringify({ folder: to }));
      }
      return this.present(this.read());
    });
  }

  private inside(root: string, relative: string): string | null {
    const path = resolve(root, relative);
    return path.startsWith(resolve(root) + sep) ? path : null;
  }

  /** Remove a collected copy and its picture. The copy goes to the Trash where there is one. */
  private async discard(root: string, photo: StoredPhoto) {
    const file = this.inside(root, photo.file);
    if (file && existsSync(file)) {
      try {
        if (this.deps.trash) await this.deps.trash(file);
        else await rm(file, { force: true });
      } catch {
        await rm(file, { force: true }).catch(() => {});
      }
    }
    await rm(join(root, DATA, PREVIEWS, `${photo.id}.jpg`), { force: true }).catch(() => {});
  }

  private read(): Stored {
    try {
      const value = JSON.parse(readFileSync(join(this.folder(), DATA, INDEX), "utf8")) as Partial<Stored>;
      if (!Array.isArray(value.species)) return { version: 1, species: [] };
      const species = value.species.filter((item): item is StoredSpecies =>
        Boolean(item) && typeof item.key === "string" && typeof item.label === "string" && typeof item.folder === "string" && Array.isArray(item.photos));
      for (const item of species) {
        item.photos = item.photos.filter((photo) => photo && /^[0-9a-f-]{36}$/i.test(String(photo.id)) && typeof photo.file === "string");
      }
      return { version: 1, species: species.filter((item) => item.photos.length > 0) };
    } catch {
      return { version: 1, species: [] };
    }
  }

  private write(stored: Stored) {
    const directory = join(this.folder(), DATA);
    mkdirSync(directory, { recursive: true });
    const file = join(directory, INDEX);
    // Written beside the index and renamed, so a crash never leaves half a file.
    writeFileSync(`${file}.tmp`, JSON.stringify(stored, null, 2));
    renameSync(`${file}.tmp`, file);
  }

  private present(stored: Stored): FieldGuide {
    const root = this.folder();
    return {
      folder: root,
      species: stored.species.map(({ folder: _folder, ...species }) => ({
        ...species,
        photos: species.photos.map((photo) => ({
          ...photo,
          filePath: join(root, photo.file),
          previewPath: join(root, DATA, PREVIEWS, `${photo.id}.jpg`),
        })),
      })),
    };
  }
}
