import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkManifests, inventory, sha512 } from "./release-files.mjs";

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "still-release-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = "Still-Bird-0.2.0-mac-arm64.zip";
  await writeFile(join(directory, filename), "package");
  await writeFile(join(directory, `${filename}.blockmap`), "blockmap");
  const checksum = await sha512(join(directory, filename));
  const info = { version: "0.2.0", files: [{ url: filename, size: 7, sha512: checksum }], path: filename, sha512: checksum };
  const save = () => writeFile(join(directory, "latest-mac.yml"), JSON.stringify(info));
  await save();
  return { directory, filename, info, save };
}

test("checks payloads and blockmaps against the update manifest", async (t) => {
  const { directory, filename } = await fixture(t);
  const checked = await checkManifests(directory, ["latest-mac.yml"]);
  assert.deepEqual(checked.map((entry) => entry.name), [filename, `${filename}.blockmap`, "latest-mac.yml"]);
});

test("rejects corrupt or missing payloads", async (t) => {
  const { directory, filename } = await fixture(t);
  await writeFile(join(directory, filename), "corrupt");
  await assert.rejects(checkManifests(directory, ["latest-mac.yml"]), /SHA-512 mismatch/);
  await rm(join(directory, filename));
  await assert.rejects(checkManifests(directory, ["latest-mac.yml"]), /ENOENT/);
});

test("rejects paths, prereleases, missing ZIPs and inconsistent legacy checksums", async (t) => {
  const { directory, info, save } = await fixture(t);
  await assert.rejects(checkManifests(directory, ["../latest-mac.yml"]), /Specify/);
  info.sha512 = "wrong"; await save();
  await assert.rejects(checkManifests(directory, ["latest-mac.yml"]), /legacy/);
  info.files[0].url = "../payload.zip"; await save();
  await assert.rejects(checkManifests(directory, ["latest-mac.yml"]), /artifact/);
  info.files[0].url = "Still-Bird-0.2.0-mac-arm64.dmg"; await save();
  await assert.rejects(checkManifests(directory, ["latest-mac.yml"]), /ZIP/);
  info.version = "0.2.0-beta.1"; await save();
  await assert.rejects(checkManifests(directory, ["latest-mac.yml"]), /stable Electron/);
});

test("the inventory needs both platforms, both blockmaps and the DMG", async (t) => {
  const { directory, filename, info } = await fixture(t);
  const exe = "Still-Bird-0.2.0-win-x64.exe";
  const makeInventory = () => inventory(directory, info.version, "a".repeat(40));
  await assert.rejects(makeInventory(), /latest.yml/);
  await writeFile(join(directory, "latest.yml"), JSON.stringify({ ...info, path: exe, files: [{ ...info.files[0], url: exe }] }));
  await writeFile(join(directory, exe), "package");
  await assert.rejects(makeInventory(), /blockmap/);
  await writeFile(join(directory, `${exe}.blockmap`), "map");
  await assert.rejects(makeInventory(), /ENOENT/);
  await writeFile(join(directory, filename.replace(/\.zip$/, ".dmg")), "installer");
  const result = await makeInventory();
  assert.deepEqual(Object.keys(result), ["version", "commit", "minimumSystemVersion", "files"]);
  assert.deepEqual(result.files.map((file) => file.name), [
    filename, `${filename}.blockmap`, "latest-mac.yml", exe, `${exe}.blockmap`, "latest.yml", "Still-Bird-0.2.0-mac-arm64.dmg",
  ]);
  await assert.rejects(inventory(directory, info.version, "main"), /source commit/);
  await writeFile(join(directory, exe), "changed");
  await assert.rejects(makeInventory(), /SHA-512 mismatch/);
});
