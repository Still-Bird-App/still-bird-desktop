import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FieldGuideStore, safeName } from "./fieldGuide";
import type { FieldGuideAdd } from "../shared/fieldGuide";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function sandbox() {
  const root = mkdtempSync(join(tmpdir(), "still-field-guide-"));
  roots.push(root);
  const photos = join(root, "photos");
  mkdirSync(photos);
  const store = new FieldGuideStore({ settingsFile: join(root, "data", "field-guide.json"), defaultFolder: join(root, "guide") });
  const photo = (name: string, extra: Partial<FieldGuideAdd> = {}): FieldGuideAdd => {
    const sourcePath = join(photos, name);
    if (!existsSync(sourcePath)) writeFileSync(sourcePath, `original ${name}`);
    return { sourcePath, code: "colkin1", label: "Collared Kingfisher", chineseName: "白领翡翠", folderName: "白领翡翠 Collared Kingfisher", scientificName: "Todiramphus chloris", preview: new Uint8Array([1, 2, 3]), ...extra };
  };
  return { root, photos, store, photo };
}

describe("field guide store", () => {
  it("copies a collected photo into a folder named for its species and remembers it", async () => {
    const { root, store, photo } = sandbox();
    const guide = await store.add([photo("a.jpg", { qualityScore: 88 })]);
    expect(guide.folder).toBe(join(root, "guide"));
    expect(guide.species).toHaveLength(1);
    const [species] = guide.species;
    expect(species).toMatchObject({ key: "colkin1", label: "Collared Kingfisher", chineseName: "白领翡翠" });
    const [collected] = species.photos;
    expect(collected.filePath).toBe(join(root, "guide", "白领翡翠 Collared Kingfisher", "a.jpg"));
    expect(readFileSync(collected.filePath, "utf8")).toBe("original a.jpg");
    expect([...readFileSync(collected.previewPath)]).toEqual([1, 2, 3]);
    expect(collected.previewPath.startsWith(store.previewFolder())).toBe(true);
    // A new store reads the same guide back from disk.
    const again = new FieldGuideStore({ settingsFile: join(root, "data", "field-guide.json"), defaultFolder: join(root, "guide") });
    expect(again.load()).toEqual(guide);
  });

  it("holds three photos of a species, and a fourth must replace one", async () => {
    const { store, photo } = sandbox();
    let guide = await store.add([photo("a.jpg"), photo("b.jpg"), photo("c.jpg")]);
    expect(guide.species[0].photos.map((item) => item.name)).toEqual(["a.jpg", "b.jpg", "c.jpg"]);
    await expect(store.add([photo("d.jpg")])).rejects.toThrow("already has three photos");
    expect(store.load().species[0].photos).toHaveLength(3);

    const replaced = guide.species[0].photos[1];
    guide = await store.add([photo("d.jpg", { replace: replaced.id })]);
    expect(guide.species[0].photos.map((item) => item.name)).toEqual(["a.jpg", "d.jpg", "c.jpg"]);
    expect(existsSync(replaced.filePath)).toBe(false);
    expect(existsSync(replaced.previewPath)).toBe(false);
  });

  it("does not collect the same photo twice, and keeps two files with one name apart", async () => {
    const { root, store, photo } = sandbox();
    await store.add([photo("a.jpg")]);
    let guide = await store.add([photo("a.jpg")]);
    expect(guide.species[0].photos).toHaveLength(1);
    const other = join(root, "elsewhere");
    mkdirSync(other);
    writeFileSync(join(other, "a.jpg"), "another");
    guide = await store.add([{ ...photo("a.jpg"), sourcePath: join(other, "a.jpg") }]);
    expect(guide.species[0].photos.map((item) => basename(item.filePath))).toEqual(["a.jpg", "a 2.jpg"]);
    expect(readFileSync(guide.species[0].photos[1].filePath, "utf8")).toBe("another");
  });

  it("keeps the picture when the original has no file, as in the Photos library", async () => {
    const { root, store } = sandbox();
    const guide = await store.add([{ sourcePath: join(root, "photos-library", "IMG_1.HEIC"), code: null, label: "Olive-backed Sunbird", scientificName: null, preview: new Uint8Array([9]) }]);
    const [collected] = guide.species[0].photos;
    expect(guide.species[0].key).toBe("label:Olive-backed Sunbird");
    expect(collected.file).toBe(join("Olive-backed Sunbird", "IMG_1.jpg"));
    expect(basename(collected.filePath)).toBe("IMG_1.jpg");
    expect([...readFileSync(collected.filePath)]).toEqual([9]);
  });

  it("changes the cover and removes photos, dropping a species with its last photo", async () => {
    const { store, photo } = sandbox();
    let guide = await store.add([photo("a.jpg"), photo("b.jpg")]);
    const [first, second] = guide.species[0].photos;
    guide = await store.cover("colkin1", second.id);
    expect(guide.species[0].photos.map((item) => item.name)).toEqual(["b.jpg", "a.jpg"]);
    guide = await store.remove("colkin1", second.id);
    expect(guide.species[0].photos.map((item) => item.name)).toEqual(["a.jpg"]);
    expect(existsSync(second.filePath)).toBe(false);
    guide = await store.remove("colkin1", first.id);
    expect(guide.species).toEqual([]);
    // The originals were never touched.
    expect(readFileSync(first.sourcePath, "utf8")).toBe("original a.jpg");
  });

  it("sends removed copies to the Trash when there is one", async () => {
    const { root, photo } = sandbox();
    const trashed: string[] = [];
    const store = new FieldGuideStore({ settingsFile: join(root, "data", "field-guide.json"), defaultFolder: join(root, "guide"), trash: async (path) => { trashed.push(path); } });
    const guide = await store.add([photo("a.jpg")]);
    await store.remove("colkin1", guide.species[0].photos[0].id);
    expect(trashed).toEqual([guide.species[0].photos[0].filePath]);
  });

  it("copies the collection to a newly chosen folder and uses it from then on", async () => {
    const { root, store, photo } = sandbox();
    await store.add([photo("a.jpg")]);
    const next = join(root, "elsewhere", "My guide");
    const guide = await store.moveTo(next);
    expect(guide.folder).toBe(next);
    expect(guide.species[0].photos[0].filePath).toBe(join(next, "白领翡翠 Collared Kingfisher", "a.jpg"));
    expect(existsSync(guide.species[0].photos[0].filePath)).toBe(true);
    expect(store.folder()).toBe(next);
    // The old folder is left as it was.
    expect(readdirSync(join(root, "guide"))).toContain("白领翡翠 Collared Kingfisher");
    await expect(store.moveTo(join(next, "inside"))).rejects.toThrow("outside the current field guide folder");
  });

  it("reveals a photo, its species folder, or the guide itself", async () => {
    const { root, store, photo } = sandbox();
    const guide = await store.add([photo("a.jpg")]);
    const [collected] = guide.species[0].photos;
    expect(store.revealPath("colkin1", collected.id)).toBe(collected.filePath);
    expect(store.revealPath("colkin1")).toBe(join(root, "guide", "白领翡翠 Collared Kingfisher"));
    expect(store.revealPath()).toBe(join(root, "guide"));
    expect(store.revealPath("unknown")).toBe(join(root, "guide"));
  });

  it("makes folder names both systems accept", () => {
    expect(safeName('Grey/Blue: "Heron"?')).toBe("Grey Blue Heron");
    expect(safeName("  ...  ")).toBe("Bird");
    expect(safeName("CON")).toBe("CON bird");
    expect(safeName("Bulbul.")).toBe("Bulbul");
  });
});
