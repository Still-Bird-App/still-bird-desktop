import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { installEngine } from "./install-engine.mjs";

test("a failed engine install preserves the previous executable and cleans staging", (t) => {
  const root = mkdtempSync(join(tmpdir(), "still-engine-install-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const destination = join(root, "engine");
  writeFileSync(destination, "previous engine");
  assert.throws(() => installEngine(join(root, "missing"), destination), { code: "ENOENT" });
  assert.equal(readFileSync(destination, "utf8"), "previous engine");
  assert.deepEqual(readdirSync(root), ["engine"]);
});

test("replacing an engine preserves the file held by an existing process", (t) => {
  const root = mkdtempSync(join(tmpdir(), "still-engine-replace-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, "built");
  const destination = join(root, "engine");
  writeFileSync(destination, "previous engine");
  writeFileSync(source, "rebuilt engine");
  const previous = openSync(destination, "r");
  try {
    installEngine(source, destination);
    assert.equal(readFileSync(destination, "utf8"), "rebuilt engine");
    assert.equal(readFileSync(previous, "utf8"), "previous engine");
    assert.deepEqual(readdirSync(root).sort(), ["built", "engine"]);
  } finally {
    closeSync(previous);
  }
});

test("macOS can launch a replacement after caching the previous engine's signature", {
  skip: process.platform !== "darwin",
}, (t) => {
  const root = mkdtempSync(join(tmpdir(), "still-engine-signature-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const destination = join(root, "engine");
  for (const version of [1, 2]) {
    const source = join(root, `v${version}.c`);
    const binary = join(root, `v${version}`);
    writeFileSync(source, `int main(void) { return ${version}; }\n`);
    const compiled = spawnSync("clang", [source, "-o", binary], { encoding: "utf8" });
    assert.ifError(compiled.error);
    assert.equal(compiled.status, 0, compiled.stderr);
    installEngine(binary, destination);
    const launched = spawnSync(destination, [], { encoding: "utf8" });
    assert.ifError(launched.error);
    assert.equal(launched.signal, null, launched.stderr);
    assert.equal(launched.status, version);
  }
});
