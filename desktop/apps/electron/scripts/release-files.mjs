// Checks the files of a release against electron-builder's update manifests and records them
// in release-files.json, the inventory a distributor verifies before serving the release.
//
//   node scripts/release-files.mjs <directory> latest-mac.yml [latest.yml]
//   node scripts/release-files.mjs <directory> inventory <version> <commit>
//   node scripts/release-files.mjs <directory> verify <version> <commit>
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { load } from "js-yaml";

const manifests = new Set(["latest-mac.yml", "latest.yml"]);
const artifactPattern = /^Still-Bird-\d+\.\d+\.\d+-(mac|win)-(arm64|x64)\.(zip|dmg|exe)$/;

async function digest(file, algorithm, format) {
  const hash = createHash(algorithm);
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest(format);
}

export const sha512 = (file) => digest(file, "sha512", "base64");

/** Verify every file referenced by the original builder manifests. */
export async function checkManifests(directory, names) {
  if (!names.length || names.some((name) => !manifests.has(name)) || new Set(names).size !== names.length) {
    throw new Error("Specify latest-mac.yml and/or latest.yml from one electron-builder release.");
  }
  const artifacts = new Map();
  const metadata = [];
  let version;
  for (const name of names) {
    const manifestPath = resolve(directory, name);
    const info = load(await readFile(manifestPath, "utf8"));
    if (!/^\d+\.\d+\.\d+$/.test(info?.version) || (version && version !== info.version) || !Array.isArray(info?.files) || !info.files.length) {
      throw new Error("Expected a stable Electron version and non-empty files list.");
    }
    version = info.version;
    const platform = name === "latest-mac.yml" ? "mac" : "win";
    if (!info.files.some((file) => typeof file.url === "string" && file.url.endsWith(platform === "mac" ? ".zip" : ".exe"))) {
      throw new Error("Missing the ZIP/NSIS payload required for automatic updates.");
    }
    for (const entry of info.files) {
      const filename = entry.url;
      if (typeof filename !== "string" || basename(filename) !== filename || !artifactPattern.test(filename) ||
          !filename.startsWith(`Still-Bird-${version}-${platform}-`)) throw new Error("Invalid Electron artifact name.");
      const file = resolve(directory, filename);
      const details = await stat(file);
      if (!details.isFile() || details.size !== entry.size || await sha512(file) !== entry.sha512) {
        throw new Error(`Size or SHA-512 mismatch: ${filename}`);
      }
      artifacts.set(filename, { name: filename, size: details.size });
      const blockmap = `${file}.blockmap`;
      try {
        const blockDetails = await stat(blockmap);
        if (!blockDetails.isFile()) throw new Error("Blockmap is not a file.");
        artifacts.set(`${filename}.blockmap`, { name: `${filename}.blockmap`, size: blockDetails.size });
      } catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    // Older updater clients also consume the top-level path and checksum.
    if (!info.files.some((file) => file.url === info.path && file.sha512 === info.sha512)) throw new Error("Inconsistent legacy update path/checksum.");
    metadata.push({ name, size: (await stat(manifestPath)).size });
  }
  return [...artifacts.values(), ...metadata];
}

// The DMG is notarized and stapled after packaging. Only the ZIP takes part in the
// update manifest, so stapling never invalidates updater metadata.
export async function inventory(directory, version, commit) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version) || !/^[a-f0-9]{40}$/.test(commit)) {
    throw new Error("Expected stable release version and source commit.");
  }
  const mac = `Still-Bird-${version}-mac-arm64`;
  const exe = `Still-Bird-${version}-win-x64.exe`;
  const expected = [`${mac}.zip`, `${mac}.zip.blockmap`, "latest-mac.yml", exe, `${exe}.blockmap`, "latest.yml"];
  const checked = await checkManifests(directory, ["latest-mac.yml", "latest.yml"]);
  if (checked.length !== expected.length || expected.some((name) => !checked.some((entry) => entry.name === name))) {
    throw new Error("Missing or unexpected update payload, blockmap or manifest.");
  }
  const files = [];
  for (const name of [...expected, `${mac}.dmg`]) {
    const file = resolve(directory, name);
    const details = await stat(file);
    if (!details.isFile() || !details.size) throw new Error(`Missing release file: ${name}`);
    files.push({ name, size: details.size, sha256: await digest(file, "sha256", "hex") });
  }
  return { version, commit, minimumSystemVersion: "13.0", files };
}

async function main() {
  const [directory, mode, ...args] = process.argv.slice(2);
  if (mode === "inventory" || mode === "verify") {
    const path = resolve(directory, "release-files.json");
    const current = JSON.stringify(await inventory(directory, args[0], args[1]), null, 2) + "\n";
    if (mode === "inventory") await writeFile(path, current);
    else if (await readFile(path, "utf8") !== current) throw new Error("Release inventory mismatch.");
  } else {
    for (const entry of await checkManifests(directory, [mode, ...args])) console.log(`Verified ${entry.name} (${entry.size} bytes)`);
  }
}

// Runs as a command, not when a test imports it. Comparing file URLs would skip the checks silently behind a symlinked path.
if (basename(process.argv[1] ?? "") === "release-files.mjs") {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
