// Builds crates/still-engine with cargo and copies the binary to
// resources/engine, where the Electron main process looks for it.
import { spawnSync } from "node:child_process";
import { copyFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { installEngine } from "./install-engine.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const app = resolve(here, "..");
const workspace = resolve(app, "../..");
const release = process.argv.includes("--release");
const targetIndex = process.argv.indexOf("--target");
const target = targetIndex > 0 ? process.argv[targetIndex + 1] : undefined;

const args = ["build", "--locked", "-p", "still-engine"];
if (release) args.push("--release");
if (target) args.push("--target", target);
const cargo = spawnSync("cargo", args, { cwd: workspace, stdio: "inherit", shell: process.platform === "win32" });
if (cargo.error) {
  console.error(`Could not start Cargo: ${cargo.error.message}`);
  console.error("Ensure Rust is installed and ~/.cargo/bin is on PATH.");
  process.exit(1);
}
if (cargo.status !== 0) process.exit(cargo.status ?? 1);

const windows = target ? target.includes("windows") : process.platform === "win32";
const name = windows ? "still-engine.exe" : "still-engine";
const profile = release ? "release" : "debug";
const built = target ? join(workspace, "target", target, profile, name) : join(workspace, "target", profile, name);
const destination = join(app, "resources", "engine", name);
installEngine(built, destination, { windows });
// ONNX Runtime's Windows build also emits DirectML.dll beside the engine.
// Keep native runtime DLLs alongside the executable in the packaged app.
if (windows) {
  const runtimeDirectories = [dirname(built), process.env.STILL_WINDOWS_RUNTIME_DIR].filter(Boolean);
  for (const directory of runtimeDirectories) {
    for (const file of readdirSync(directory)) {
      if (file.toLowerCase().endsWith(".dll")) {
        copyFileSync(join(directory, file), join(dirname(destination), file));
      }
    }
  }
}
console.log(`still-engine (${profile}) → ${destination}`);
