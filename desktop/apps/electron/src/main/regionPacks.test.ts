// @vitest-environment node
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import packs from "../shared/region-packs.json";
import { installRegion, REGION_DOWNLOAD_FAILED, REGION_VERIFICATION_FAILED } from "./regionPacks";

const published = fileURLToPath(new URL("../../../../region-packs/", import.meta.url));
const pack = packs.find((item) => item.id === "southeast-asia")!;

let cache: string;
let server: Server;
let baseURL: string;
let respond: (name: string, data: Buffer, res: import("node:http").ServerResponse) => void;
const requests: string[] = [];

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  cache = await mkdtemp(join(tmpdir(), "still-regions-"));
  requests.length = 0;
  respond = (_name, data, res) => res.end(data);
  server = createServer(async (req, res) => {
    const name = decodeURIComponent(req.url ?? "").split("/").pop() ?? "";
    requests.push(name);
    const data = await readFile(join(published, pack.version, name)).catch(() => null);
    if (!data) return res.writeHead(404).end();
    respond(name, data, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseURL = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/";
});

afterEach(async () => {
  vi.restoreAllMocks();
  await new Promise((resolve) => server.close(resolve));
  await rm(cache, { recursive: true, force: true });
});

const leftovers = async () => (await readdir(cache)).filter((name) => name.startsWith("."));

it("reports an HTTP failure as a translatable download error and keeps nothing", async () => {
  respond = (_name, _data, res) => res.writeHead(503).end();
  await expect(installRegion(cache, baseURL, pack.id)).rejects.toThrow(REGION_DOWNLOAD_FAILED);
  expect(await readdir(cache)).toEqual([]);
});

it("reports a damaged file as a translatable verification error", async () => {
  respond = (name, data, res) => res.end(name.endsWith(".bin") ? Buffer.alloc(data.length) : data);
  await expect(installRegion(cache, baseURL, pack.id)).rejects.toThrow(REGION_VERIFICATION_FAILED);
  expect(await readdir(cache)).toEqual([]);
});

it("replaces a damaged earlier install once the new files verify", async () => {
  const destination = join(cache, pack.id);
  await mkdir(destination, { recursive: true });
  await writeFile(join(destination, pack.files[0].name), "{}");
  await installRegion(cache, baseURL, pack.id);
  for (const file of pack.files) {
    expect(await readFile(join(destination, file.name))).toEqual(await readFile(join(published, pack.version, file.name)));
  }
  expect(await leftovers()).toEqual([]);
});

it("reuses a verified install without the network", async () => {
  await installRegion(cache, baseURL, pack.id);
  requests.length = 0;
  await installRegion(cache, baseURL, pack.id);
  expect(requests).toEqual([]);
});
