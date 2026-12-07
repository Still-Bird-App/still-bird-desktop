// @vitest-environment node
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BirdModelSet, BirdModelsProgress } from "../shared/birdModels";
import {
  installModels, modelsStatus, removeOtherVersions, MODELS_CANCELLED, MODELS_DOWNLOAD_FAILED, MODELS_VERIFICATION_FAILED,
} from "./birdModels";

// Two stand-in models. The second does not compress, so its download arrives in many chunks.
const contents = { "BirdDetector.onnx": Buffer.from("detector ".repeat(2_000)), "BirdEncoder.onnx": randomBytes(3_000_000) };
const packed = Object.fromEntries(Object.entries(contents).map(([name, data]) => [name + ".gz", gzipSync(data, { level: 1 })]));
const models: BirdModelSet = {
  version: "v9",
  files: Object.entries(contents).map(([name, data]) => ({
    name, bytes: data.length, sha256: createHash("sha256").update(data).digest("hex"), downloadBytes: packed[name + ".gz"].length,
  })),
};

let root: string;
let directory: string;
let server: Server;
let baseURL: string;
/** Requests as `name` or `name@offset` for a ranged one. */
const requests: string[] = [];
/** What the server holds. A test can swap in a wrong file. */
let objects: Record<string, Buffer>;
/** After sending this much of the encoder, the server calls this instead of finishing. */
let interrupt: { after: number; then: (res: import("node:http").ServerResponse) => void } | null;

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  root = await mkdtemp(join(tmpdir(), "still-models-"));
  directory = join(root, models.version);
  requests.length = 0;
  objects = { ...packed };
  interrupt = null;
  server = createServer((req, res) => {
    const name = decodeURIComponent(req.url ?? "").split("/").pop() ?? "";
    const data = req.url?.startsWith("/v9/") ? objects[name] : undefined;
    if (!data) return res.writeHead(404).end();
    const start = Number(/^bytes=(\d+)-$/.exec(req.headers.range ?? "")?.[1] ?? 0);
    requests.push(start ? `${name}@${start}` : name);
    if (start >= data.length) return res.writeHead(416, { "Content-Range": `bytes */${data.length}` }).end();
    const body = data.subarray(start);
    res.writeHead(start ? 206 : 200, { "Content-Length": body.length, ...(start && { "Content-Range": `bytes ${start}-${data.length - 1}/${data.length}` }) });
    if (!interrupt || !name.startsWith("BirdEncoder")) return res.end(body);
    const { after, then } = interrupt;
    // Give the client time to save what it received before the connection ends.
    res.write(body.subarray(0, after), () => setTimeout(() => then(res), 200));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseURL = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/";
});

afterEach(async () => {
  vi.restoreAllMocks();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(root, { recursive: true, force: true });
});

const install = (extra: Partial<Parameters<typeof installModels>[0]> = {}) => installModels({ directory, baseURL, models, ...extra });

it("downloads, unpacks and verifies both models, reporting progress up to the whole download", async () => {
  expect(await modelsStatus(directory, models)).toMatchObject({ installed: false, installedBytes: 3_018_000 });
  const progress: BirdModelsProgress[] = [];
  await install({ onProgress: (step) => progress.push(step) });
  for (const [name, data] of Object.entries(contents)) expect(await readFile(join(directory, name))).toEqual(data);
  expect((await readdir(directory)).sort()).toEqual(Object.keys(contents));
  expect((await modelsStatus(directory, models)).installed).toBe(true);
  const total = packed["BirdDetector.onnx.gz"].length + packed["BirdEncoder.onnx.gz"].length;
  expect(progress.every((step) => step.totalBytes === total)).toBe(true);
  expect(progress.map((step) => step.receivedBytes)).toEqual([...progress.map((step) => step.receivedBytes)].sort((a, b) => a - b));
  expect(progress.at(-1)).toEqual({ phase: "installing", receivedBytes: total, totalBytes: total });
  requests.length = 0;
  await install();
  expect(requests).toEqual([]);
});

it("continues an interrupted download from the bytes it already has", async () => {
  interrupt = { after: 1_000_000, then: (res) => res.destroy() };
  await expect(install()).rejects.toThrow(MODELS_DOWNLOAD_FAILED);
  // The detector is finished; only the encoder's first part is kept.
  expect((await readdir(directory)).sort()).toEqual(["BirdDetector.onnx", "BirdEncoder.onnx.gz.part"]);
  const kept = (await readFile(join(directory, "BirdEncoder.onnx.gz.part"))).length;
  expect(kept).toBe(1_000_000);
  interrupt = null;
  requests.length = 0;
  const progress: BirdModelsProgress[] = [];
  await install({ onProgress: (step) => progress.push(step) });
  expect(requests).toEqual([`BirdEncoder.onnx.gz@${kept}`]);
  expect(progress[0]).toEqual({ phase: "downloading", receivedBytes: kept, totalBytes: packed["BirdEncoder.onnx.gz"].length });
  expect(await readFile(join(directory, "BirdEncoder.onnx"))).toEqual(contents["BirdEncoder.onnx"]);
});

it("unpacks a download that was complete when the app last quit", async () => {
  await mkdir(directory, { recursive: true });
  for (const [name, data] of Object.entries(packed)) await writeFile(join(directory, name + ".part"), data);
  await install();
  expect(requests).toEqual(Object.keys(packed).map((name) => `${name}@${packed[name].length}`));
  expect((await modelsStatus(directory, models)).installed).toBe(true);
});

it("rejects a model that is not the published one and starts over next time", async () => {
  objects["BirdEncoder.onnx.gz"] = gzipSync(Buffer.alloc(contents["BirdEncoder.onnx"].length, "x"));
  await expect(install()).rejects.toThrow(MODELS_VERIFICATION_FAILED);
  expect(await readdir(directory)).toEqual(["BirdDetector.onnx"]);
  // A file that is not gzip at all fails the same way.
  objects["BirdEncoder.onnx.gz"] = Buffer.from("not a gzip file");
  await expect(install()).rejects.toThrow(MODELS_VERIFICATION_FAILED);
  expect(await readdir(directory)).toEqual(["BirdDetector.onnx"]);
  expect((await modelsStatus(directory, models)).installed).toBe(false);
});

it("reports an unreachable server as a download error", async () => {
  await expect(install({ baseURL: baseURL + "missing/" })).rejects.toThrow(MODELS_DOWNLOAD_FAILED);
  expect(await readdir(directory)).toEqual([]);
});

it("stops when cancelled and keeps what it received", async () => {
  const cancel = new AbortController();
  interrupt = { after: 1_000_000, then: () => cancel.abort() };
  await expect(install({ signal: cancel.signal })).rejects.toThrow(MODELS_CANCELLED);
  expect((await readdir(directory)).sort()).toEqual(["BirdDetector.onnx", "BirdEncoder.onnx.gz.part"]);
  expect((await readFile(join(directory, "BirdEncoder.onnx.gz.part"))).length).toBe(1_000_000);
});

it("removes the model versions an app update left behind", async () => {
  await mkdir(join(root, "v8"), { recursive: true });
  await writeFile(join(root, "v8", "BirdEncoder.onnx"), "old");
  await install();
  expect((await readdir(root)).sort()).toEqual(["v8", "v9"]);
  await removeOtherVersions(directory);
  expect(await readdir(root)).toEqual(["v9"]);
});
