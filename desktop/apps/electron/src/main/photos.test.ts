// @vitest-environment node
import { mkdtemp, readdir, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { PhotosImporter, parsePhotosReply } from "./photos";

const { exec } = vi.hoisted(() => ({ exec: vi.fn() }));
vi.mock("node:child_process", () => ({ execFile: exec }));
const roots: string[] = [];
afterEach(async () => { exec.mockReset(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function root() { const path = await mkdtemp(join(tmpdir(), "still-photos-test-")); roots.push(path); return path; }
function reply(value: unknown, crash = false) {
  exec.mockImplementation((_binary, [folder]: string[], _options, done) => {
    void writeFile(join(folder, "bird.jpg"), "original bytes").then(() => done(crash ? new Error("crash") : null, JSON.stringify(value)));
    return { kill: vi.fn() };
  });
}
it("keeps successful copies and reports partial failures", async () => {
  reply({ cancelled: false, imported: 1, failed: 2 });
  const result = await new PhotosImporter().open("picker", await root(), "en");
  expect(result).toMatchObject({ imported: 1, failed: 2 });
  expect(await readFile(join(result!.folder, "bird.jpg"), "utf8")).toBe("original bytes");
});
it("cleans cancelled imports including already copied files", async () => {
  const path = await root(); reply({ cancelled: true, imported: 1, failed: 0 });
  expect(await new PhotosImporter().open("picker", path, "en")).toBeNull();
  expect(await readdir(path)).toEqual([]);
});
it.each(["crash", "empty", "malformed"])("cleans %s imports and allows retry", async mode => {
  const path = await root(); const importer = new PhotosImporter();
  reply(mode === "malformed" ? {} : { cancelled: false, imported: 0, failed: 1 }, mode === "crash");
  await expect(importer.open("picker", path, "en")).rejects.toThrow();
  expect(await readdir(path)).toEqual([]);
  reply({ cancelled: false, imported: 1, failed: 0 });
  expect(await importer.open("picker", path, "en")).toMatchObject({ imported: 1 });
});
it("rejects duplicate requests while the picker is open", async () => {
  const path = await root(); const importer = new PhotosImporter();
  reply({ cancelled: true, imported: 0, failed: 0 });
  const first = importer.open("picker", path, "en");
  await expect(importer.open("picker", path, "en")).rejects.toThrow("already open");
  await first;
});
it("rejects invalid counts", () => {
  expect(() => parsePhotosReply('{"cancelled":false,"imported":-1,"failed":0}')).toThrow();
});
