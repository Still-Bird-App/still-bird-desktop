// @vitest-environment node
import { mkdir, mkdtemp, writeFile, rm, open, truncate } from "node:fs/promises";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_LAN_PORT, MobileSharing } from "./mobileSharing";
import { DAY_MS, DEFAULT_SESSION_MS, HOUR_MS, mobileInvitation, type MobileStart, type MobileState } from "../shared/mobile";
import type { FieldGuide } from "../shared/fieldGuide";

const servers: MobileSharing[] = [];
afterEach(async () => { for (const server of servers.splice(0)) { server.stop(); await server.waitForClose(); } });
function fixture(count = 61, clock = Date.now, defaultPort = 0) {
  const call = vi.fn().mockImplementation(async (command) => command === "mobile_reviews" ? [] : { jpegBase64: Buffer.from([255, 216, 255, 217]).toString("base64") });
  const server = new MobileSharing(call, clock, (port) => [`http://127.0.0.1:${port}`], undefined, undefined, defaultPort);
  servers.push(server);
  server.setLibrary({ photos: [...Array.from({ length: count }, (_, i) => ({ path: `/photos/${i}.jpg`, name: `${i}.jpg`, width: 100, height: 80 })), { path: "/video.mov", name: "video.mov", media: "video" }] });
  return { server, call };
}
const pair = (state: MobileState, code = state.code) => fetch(`${state.addresses[0]}/v1/pair`, { method: "POST", body: JSON.stringify({ code }) });
async function authorize(state: MobileState) { return { Authorization: `Bearer ${(await (await pair(state)).json()).token}` }; }

describe("phone sharing over HTTP", () => {
  it("pairs once, paginates photos, serves engine images and never discloses paths", async () => {
    const { server, call } = fixture();
    const state = await server.start({ mode: "lan" });
    const base = state.addresses[0];
    expect((await fetch(`${base}/v1/photos`)).status).toBe(401);
    const headers = await authorize(state);
    // Only one phone can hold access at a time.
    expect((await pair(state)).status).toBe(409);
    const first = await (await fetch(`${base}/v1/photos`, { headers })).json();
    expect(first.photos).toHaveLength(60);
    expect(first.total).toBe(61);
    expect(first.nextOffset).toBe(60);
    expect(first.photos[0]).not.toHaveProperty("path");
    const last = await (await fetch(`${base}/v1/photos?offset=60`, { headers })).json();
    expect(last.photos).toHaveLength(1);
    expect(last.nextOffset).toBeNull();
    for (const kind of ["thumbnail", "preview"]) {
      const response = await fetch(`${base}/v1/photos/${first.photos[0].id}/${kind}`, { headers });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("image/jpeg");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect((await response.arrayBuffer()).byteLength).toBe(4);
    }
    expect(call).toHaveBeenLastCalledWith("photo_preview", { path: "/photos/0.jpg" });
    expect((await fetch(`${base}/v1/photos/%2Fetc%2Fpasswd/preview`, { headers })).status).toBe(404);
    expect((await fetch(`${base}/v1/photos?offset=-1`, { headers })).status).toBe(400);
    expect((await fetch(`${base}/v1/photos?offset=1&offset=2`, { headers })).status).toBe(400);
    expect((await fetch(`${base}/v1/photos`, { method: "DELETE", headers })).status).toBe(405);
  });
  it("serves authenticated original bytes by opaque ID without conversion", async () => {
    const dir = await mkdtemp(join(tmpdir(), "still-original-"));
    try {
      const path = join(dir, "bird.nef");
      const bytes = Buffer.from([0, 1, 2, 255]);
      await writeFile(path, bytes);
      const { server } = fixture(0);
      server.setLibrary({ photos: [{ path, name: "bird.nef", width: 100, height: 80 }] });
      const state = await server.start({ mode: "lan", port: 0 });
      const base = state.addresses[0];
      const headers = await authorize(state);
      const page = await (await fetch(base + "/v1/photos", { headers })).json();
      const url = base + "/v1/photos/" + page.photos[0].id + "/original";
      expect((await fetch(url)).status).toBe(401);
      const response = await fetch(url, { headers });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/octet-stream");
      expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
      expect((await fetch(base + "/v1/photos/%2Fetc%2Fpasswd/original", { headers })).status).toBe(404);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it("returns 404 for missing originals and directories, and 413 above the size cap", async () => {
    const dir = await mkdtemp(join(tmpdir(), "still-original-errors-"));
    try {
      const oversized = join(dir, "oversized.nef");
      const file = await open(oversized, "w");
      await file.truncate(128 * 1024 * 1024 + 1);
      await file.close();
      const { server } = fixture(0);
      server.setLibrary({ photos: [join(dir, "missing.nef"), dir, oversized].map(path => ({ path, name: "bird.nef" })) });
      const state = await server.start({ mode: "lan" });
      const headers = await authorize(state), base = state.addresses[0];
      const page = await (await fetch(base + "/v1/photos", { headers })).json();
      for (const [index, expected] of [404, 404, 413].entries()) {
        const response = await fetch(`${base}/v1/photos/${page.photos[index].id}/original`, { headers });
        expect(response.status).toBe(expected);
        expect(await response.text()).not.toContain(dir);
      }
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it("streams exactly 128 MiB through a pause longer than 15 seconds while reviews change", async () => {
    const dir = await mkdtemp(join(tmpdir(), "still-original-large-"));
    const size = 128 * 1024 * 1024;
    try {
      const path = join(dir, "large.nef");
      const file = await open(path, "w");
      await file.truncate(size);
      await file.write(Buffer.from([7]), 0, 1, size - 1);
      await file.close();
      const { server, call } = fixture(0);
      server.setLibrary({ photos: [{ path, name: "large.nef" }] });
      const state = await server.start({ mode: "lan" });
      const headers = await authorize(state), base = state.addresses[0];
      const page = await (await fetch(base + "/v1/photos", { headers })).json();
      await new Promise<void>((resolve, reject) => {
        const request = get(`${base}/v1/photos/${page.photos[0].id}/original`, { headers }, response => {
          expect(response.statusCode).toBe(200);
          expect(response.headers["content-length"]).toBe(String(size));
          expect(response.headers["cache-control"]).toBe("no-store");
          expect(response.headers["x-content-type-options"]).toBe("nosniff");
          response.pause();
          // Exercise socket backpressure beyond both former 15-second limits.
          const resume = setTimeout(() => response.resume(), 16_000);
          response.once("close", () => clearTimeout(resume));
          let received = 0, sum = 0;
          response.on("data", (chunk: Buffer) => {
            received += chunk.length;
            for (const byte of chunk) sum += byte;
          });
          response.on("error", reject);
          response.on("end", () => {
            try {
              expect(received).toBe(size);
              expect(sum).toBe(7);
              resolve();
            } catch (error) { reject(error); }
          });
          // A review refresh changes libraryVersion, but not snapshotVersion.
          call.mockImplementation(async (command) => command === "mobile_reviews"
            ? [{ path, rating: 5, favorite: true, revision: "a".repeat(32) }] : {});
          void fetch(base + "/v1/photos", { headers }).then(r => r.json()).then(updated => {
            expect(updated.libraryVersion).toBeGreaterThan(page.libraryVersion);
          }).catch(reject);
        });
        request.on("error", reject);
      });
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 30_000);

  it("releases original transfer slots after clients abort and serves empty files", async () => {
    const dir = await mkdtemp(join(tmpdir(), "still-original-abort-"));
    try {
      const path = join(dir, "bird.nef");
      await writeFile(path, Buffer.alloc(1024 * 1024));
      const { server } = fixture(0);
      server.setLibrary({ photos: [{ path, name: "bird.nef" }] });
      const state = await server.start({ mode: "lan" });
      const headers = await authorize(state), base = state.addresses[0];
      const page = await (await fetch(base + "/v1/photos", { headers })).json();
      const url = `${base}/v1/photos/${page.photos[0].id}/original`;
      for (let i = 0; i < 6; i++) {
        await new Promise<void>((resolve, reject) => {
          const request = get(url, { headers }, response => {
            expect(response.statusCode).toBe(200);
            response.destroy();
            resolve();
          });
          request.on("error", reject);
        });
      }
      await truncate(path, 0);
      const empty = await fetch(url, { headers });
      expect(empty.status).toBe(200);
      expect(empty.headers.get("content-length")).toBe("0");
      expect((await empty.arrayBuffer()).byteLength).toBe(0);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it("filters the full snapshot and returns safe details", async () => {
    const { server, call } = fixture();
    server.setLibrary({ photos: Array.from({ length: 75 }, (_, i) => ({
      path: `/photos/${i}.jpg`, name: `${i}.jpg`, width: 80, height: 100,
      rating: i < 70 ? 4 : 1, mark: i < 70 ? "keep" : "none", capturedAt: "2026-11-09T10:00:00+08:00",
    })), birds: Array.from({ length: 75 }, (_, i) => ({
      path: `/photos/${i}.jpg`, speciesCode: "bird", label: "Bird", confidence: .9, manual: true,
      birdBox: [.1, .2, .3, .4], candidates: [],
    })) });
    call.mockImplementation(async (command) => command === "mobile_reviews" ? [] : { species: [{ code: "bird", chineseName: "鸟" }] });
    const state = await server.start({ mode: "lan" });
    const result = await (await pair(state)).json();
    expect(result).toMatchObject({ protocolVersion: 2, capabilities: ["read_details", "server_filter", "write_review", "trash_mark", "quality_picks", "grouped_photos", "photo_sorting", "within_rating_sort",
      "delete_suggestions", "bird_filter", "within_quality_sort", "taxonomy"] });
    const headers = { Authorization: `Bearer ${result.token}` };
    const get = (path: string) => fetch(state.addresses[0] + path, { headers });
    const query = "/v1/photos?species=bird&favorite=true&min_rating=3&rating=4&date=2026-11-09";
    const first = await (await get(query)).json();
    expect(first.total).toBe(70);
    const last = await (await get(query + `&offset=60&version=${first.libraryVersion}`)).json();
    expect(last.photos).toHaveLength(10);
    expect(last.nextOffset).toBeNull();
    expect(new Set([...first.photos, ...last.photos].map(p => p.id)).size).toBe(70);
    expect((await get(query + "&version=999")).status).toBe(409);
    for (const q of ["rating=6", "min_rating=-1", "favorite=yes", "date=2026-02-30", "date=bad", "species=a&species=b"]) {
      expect((await get("/v1/photos?" + q)).status).toBe(400);
    }
    expect((await (await get("/v1/photos?favorite=false")).json()).total).toBe(5);
    expect((await (await get("/v1/photos?species=unknown")).json()).total).toBe(0);
    call.mockImplementation(async (command) => command === "mobile_reviews" ? [] : { metadataStatus: "read", camera: "Camera", iso: 400, latitude: 1, longitude: 103, path: "/private" });
    const path = `/v1/photos/${first.photos[0].id}/details`;
    const details = await (await get(path)).json();
    expect(details).toMatchObject({ rating: 4, favorite: true, exif: { camera: "Camera", iso: 400 },
      gps: { status: "read", latitude: 1, longitude: 103 },
      bird: { chineseName: "鸟", source: "manually_labeled", box: [.1, .2, .3, .4], coordinateSpace: "upright_normalized" } });
    expect(JSON.stringify(details)).not.toContain("/private");
    expect(JSON.stringify(details)).not.toContain("/photos");
    call.mockImplementation(async (command) => command === "mobile_reviews" ? [] : { metadataStatus: "missing" });
    expect((await (await get(path)).json()).gps.status).toBe("missing");
    call.mockImplementation(async (command) => { if (command === "mobile_reviews") return []; throw new Error("read failed"); });
    expect((await (await get(path)).json()).gps.status).toBe("unavailable");
  });
  it("groups the entire filtered snapshot across pages with exact counts and safe labels", async () => {
    const { server, call } = fixture();
    server.setLibrary({ photos: Array.from({ length: 125 }, (_, i) => ({
      path: `/photos/${i}.jpg`, name: `${i}.jpg`, width: 80, height: 100,
      capturedAt: i === 124 ? "2026-02-30T12:00:00" : i === 123 ? null :
        i % 2 ? "2026-11-10T00:30:00+14:00" : "2026-11-09T23:00:00-10:00",
      mark: i < 4 ? "keep" : "none",
    })), birds: Array.from({ length: 124 }, (_, i) => ({
      path: `/photos/${i}.jpg`, speciesCode: i % 2 ? "b" : "a", label: i % 2 ? "Bee" : "Auk",
    })) });
    call.mockImplementation(async (command) => command === "mobile_reviews" ? [] : { species: [{ code: "a", chineseName: "白鹭" }] });
    const state = await server.start({ mode: "lan" });
    const paired = await (await pair(state)).json();
    expect(paired.capabilities).toContain("grouped_photos");
    const headers = { Authorization: `Bearer ${paired.token}` };
    const get = async (query: string) => (await fetch(state.addresses[0] + "/v1/photos?" + query, { headers })).json();
    const first = await get("group_by=date");
    const second = await get(`group_by=date&offset=60&version=${first.libraryVersion}`);
    const third = await get(`group_by=date&offset=120&version=${first.libraryVersion}`);
    const all = [...first.photos, ...second.photos, ...third.photos];
    expect(new Set(all.map(p => p.id)).size).toBe(125);
    expect(all.slice(0, 61).every(p => p.group.id === "2026-11-10" && p.group.total === 61)).toBe(true);
    expect(all.slice(61, 123).every(p => p.group.id === "2026-11-09" && p.group.total === 62)).toBe(true);
    expect(all.slice(123).every(p => p.group.label === "未知拍摄日期" && p.group.total === 2)).toBe(true);
    expect(second.photos[0].group.id).toBe(first.photos[0].group.id);
    const birds = await get("group_by=species");
    const birds2 = await get("group_by=species&offset=60");
    const birds3 = await get("group_by=species&offset=120");
    const grouped = [...birds.photos, ...birds2.photos, ...birds3.photos];
    const auk = grouped.filter(p => p.group.id === "a");
    expect(auk).toHaveLength(62);
    expect(auk.every(p => p.group.label === "白鹭" && p.group.total === 62)).toBe(true);
    expect(grouped.at(-1).group).toEqual({ id: "", label: "未识别鸟种", total: 1 });
    const favorite = await get("group_by=species&favorite=true");
    expect(favorite.total).toBe(4);
    expect(favorite.photos.every(p => p.group.total === 2)).toBe(true);
    expect((await get("group_by=date&species=a")).photos.every(p => p.group.total === 62)).toBe(true);
    expect((await get("")).photos[0]).not.toHaveProperty("group");
    expect(JSON.stringify(grouped)).not.toContain("/photos/");
    for (const query of ["group_by=bad", "group_by=", "group_by=date&group_by=species"]) {
      expect((await fetch(state.addresses[0] + "/v1/photos?" + query, { headers })).status).toBe(400);
    }
  });
  it("groups photos by order, family and genus in taxonomic order, and places a photo's bird", async () => {
    const { server, call } = fixture();
    const birds = [
      { speciesCode: "blnori1", label: "Black-naped Oriole", level: "species", scientificName: "Oriolus chinensis" },
      { speciesCode: "colkin1", label: "Collared Kingfisher", level: "species", scientificName: "Todiramphus chloris" },
      { label: "Todiramphus sp.", level: "genus" },
      { label: "Kingfishers", level: "family" },
      { label: "Unknown bird", level: "unknown" },
    ];
    server.setLibrary({ photos: birds.map((_, i) => ({ path: `/photos/${i}.jpg`, name: `${i}.jpg`, width: 80, height: 100, capturedAt: null, mark: "none" })),
      birds: birds.map((bird, i) => ({ path: `/photos/${i}.jpg`, ...bird })) });
    call.mockImplementation(async (command) => command === "mobile_reviews" ? [] : { species: [] });
    const state = await server.start({ mode: "lan" });
    const paired = await (await pair(state)).json();
    expect(paired.capabilities).toContain("taxonomy");
    const headers = { Authorization: `Bearer ${paired.token}` };
    const get = async (query: string) => (await fetch(state.addresses[0] + "/v1/photos?" + query, { headers })).json();
    const groups = async (query: string) => (await get(query)).photos.map((p: { name: string; group: { label: string; total: number } }) => `${p.name}:${p.group.label}:${p.group.total}`);
    // Kingfishers (佛法僧目) come before orioles (雀形目) whatever the counts; unplaced birds go last.
    expect(await groups("group_by=order&group_sort=taxonomy")).toEqual(["1.jpg:佛法僧目:3", "2.jpg:佛法僧目:3", "3.jpg:佛法僧目:3", "0.jpg:雀形目:1", "4.jpg:未归类:1"]);
    expect((await groups("group_by=family")).slice(0, 4)).toEqual(["1.jpg:翠鸟科:3", "2.jpg:翠鸟科:3", "3.jpg:翠鸟科:3", "0.jpg:黄鹂科:1"]);
    expect(await groups("group_by=genus")).toEqual(["1.jpg:领翡翠属:2", "2.jpg:领翡翠属:2", "0.jpg:黄鹂属:1", "3.jpg:未归类:2", "4.jpg:未归类:2"]);
    expect((await fetch(state.addresses[0] + "/v1/photos?group_by=class", { headers })).status).toBe(400);

    const photos = (await get("")).photos as { id: string; name: string }[];
    const bird = async (name: string) => (await (await fetch(`${state.addresses[0]}/v1/photos/${photos.find(p => p.name === name)!.id}/details`, { headers })).json()).bird;
    const details = async (name: string) => (await bird(name)).taxonomy;
    expect(await details("1.jpg")).toMatchObject({ order: { name: "Coraciiformes", chineseName: "佛法僧目" }, family: { name: "Alcedinidae", chineseName: "翠鸟科" },
      genus: { name: "Todiramphus", chineseName: "领翡翠属" } });
    // A genus or family result is named by its group.
    expect((await bird("2.jpg")).chineseName).toBe("领翡翠属");
    expect((await bird("3.jpg")).chineseName).toBe("翠鸟科");
    expect((await bird("4.jpg")).chineseName).toBeNull();
    expect(await details("3.jpg")).toMatchObject({ family: { chineseName: "翠鸟科" }, genus: null, rank: null });
    expect(await details("4.jpg")).toBeNull();
  });
  it("sorts full filtered groups and their photos independently before paging", async () => {
    const { server, call } = fixture();
    const photos = Array.from({ length: 65 }, (_, i) => ({
      path: `/photos/${i}.jpg`, name: `${i}.jpg`, width: 80, height: 100,
      capturedAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), rating: i < 62 ? 5 : 1,
      mark: i % 2 ? "keep" : "none",
    }));
    server.setLibrary({ photos });
    call.mockImplementation(async () => []);
    const state = await server.start({ mode: "lan" });
    const paired = await (await pair(state)).json();
    expect(paired.capabilities).toContain("photo_sorting");
    const headers = { Authorization: `Bearer ${paired.token}` };
    const get = async (query: string) => (await fetch(state.addresses[0] + "/v1/photos?" + query, { headers })).json();
    expect((await get("photo_sort=date_asc")).photos[0].name).toBe("0.jpg");
    expect((await get("photo_sort=date_desc")).photos[0].name).toBe("64.jpg");
    const query = "group_by=rating&group_sort=count&group_direction=desc&within_direction=desc";
    const first = await get(query);
    const second = await get(`${query}&offset=60&version=${first.libraryVersion}`);
    const all = [...first.photos, ...second.photos];
    expect(all.map(p => p.name)).toEqual([...photos.slice(0, 62).reverse(), ...photos.slice(62).reverse()].map(p => p.name));
    expect(new Set(all.map(p => p.id)).size).toBe(65);
    expect(second.photos[0].group).toEqual({ id: "5", label: "5 星", total: 62 });
    for (const direction of ["asc", "desc"]) {
      const byStars = `group_by=date&group_sort=date&within_sort=rating&within_direction=${direction}`;
      const page1 = await get(byStars), page2 = await get(`${byStars}&offset=60&version=${page1.libraryVersion}`);
      const ordered = [...photos].sort((a, b) => (direction === "asc" ? 1 : -1) *
        (a.rating - b.rating || a.capturedAt.localeCompare(b.capturedAt)));
      expect([...page1.photos, ...page2.photos].map(p => p.name)).toEqual(ordered.map(p => p.name));
    }
    const rating = await get("group_by=date&group_sort=rating&within_direction=asc&favorite=true");
    expect(rating.photos[0].name).toBe("1.jpg");
    expect(rating.photos[0].group.total).toBe(32);
    expect((await get("group_by=rating&group_sort=date&group_direction=desc&within_direction=asc")).photos[0].name).toBe("0.jpg");
    expect((await get("group_by=rating&group_sort=rating&group_direction=asc&within_direction=asc")).photos[0].name).toBe("62.jpg");
    for (const query of ["within_sort=bad", "within_sort=date&within_sort=rating", "photo_sort=bad", "group_sort=bad", "group_direction=up", "within_direction=", "photo_sort=date_asc&photo_sort=date_desc", "group_sort=count&group_sort=date"]) {
      expect((await fetch(state.addresses[0] + "/v1/photos?" + query, { headers })).status).toBe(400);
    }
  });
  it("lists recommended shots and bursts the way the desktop albums do, without disclosing paths", async () => {
    const { server, call } = fixture();
    const frame = (i: number, capturedAt: string, extra: Record<string, unknown> = {}) => ({
      path: `/shoot/${i}.jpg`, name: `${i}.jpg`, extension: "jpg", width: 100, height: 80, camera: "Camera", lens: "Lens", capturedAt, ...extra });
    const bird = (i: number, qualityScore: number, recommended: boolean) => ({
      path: `/shoot/${i}.jpg`, speciesCode: "bird", label: "Bird", level: "species", confidence: .9, candidates: [],
      qualityScore, focusScore: qualityScore - 1, exposureScore: 70, subjectSizeScore: 50, recommended });
    server.setLibrary({ photos: [
      // One burst with measured frames: the second is best, the third also qualifies.
      frame(0, "2026-11-09T10:00:00.000+08:00"), frame(1, "2026-11-09T10:00:00.400+08:00"), frame(2, "2026-11-09T10:00:00.800+08:00"),
      // One unmeasured burst whose second frame is a favorite.
      frame(3, "2026-11-09T10:05:00.000+08:00"), frame(4, "2026-11-09T10:05:00.500+08:00", { mark: "keep" }),
      frame(5, "2026-11-09T10:15:00.000+08:00"), frame(6, "2026-11-09T10:25:00.000+08:00"),
      // Never grouped: no camera, and a video.
      { path: "/shoot/7.jpg", name: "7.jpg", extension: "jpg", capturedAt: "2026-11-09T10:25:00.200+08:00" },
      { path: "/shoot/8.mov", name: "8.mov", media: "video", camera: "Camera", capturedAt: "2026-11-09T10:25:00.400+08:00" },
    ], birds: [bird(0, 60, false), bird(1, 90, true), bird(2, 80, true), bird(5, 85, true)] });
    const state = await server.start({ mode: "lan" });
    const paired = await (await pair(state)).json();
    expect(paired.capabilities).toContain("quality_picks");
    const headers = { Authorization: `Bearer ${paired.token}` };
    const get = (path: string) => fetch(state.addresses[0] + path, { headers });
    const names = async (query: string) => (await (await get("/v1/photos?" + query)).json()).photos.map((p: { name: string }) => p.name);
    const all = await (await get("/v1/photos")).json();
    expect(all.total).toBe(8);
    const row = (name: string) => all.photos.find((p: { name: string }) => p.name === name);
    const measured = row("1.jpg").burst.id, unmeasured = row("4.jpg").burst.id;
    expect(measured).toMatch(/^[a-f0-9-]{36}$/);
    expect(measured).not.toBe(unmeasured);
    expect(row("0.jpg")).toMatchObject({ recommended: false, burst: { id: measured, size: 3, best: false, cover: false } });
    expect(row("1.jpg")).toMatchObject({ recommended: true, burst: { id: measured, size: 3, best: true, cover: true } });
    expect(row("2.jpg")).toMatchObject({ recommended: true, burst: { id: measured, size: 3, best: false, cover: false } });
    expect(row("3.jpg").burst).toEqual({ id: unmeasured, size: 2, best: false, cover: false });
    expect(row("4.jpg").burst).toEqual({ id: unmeasured, size: 2, best: false, cover: true });
    expect(row("5.jpg")).toMatchObject({ recommended: true, burst: null });
    expect(row("7.jpg")).toMatchObject({ recommended: false, burst: null });
    // Only the strongest qualifying frame of a burst is a recommended shot.
    expect(await names("recommended=true")).toEqual(["1.jpg", "5.jpg"]);
    expect(await names("recommended=false")).toEqual(["0.jpg", "3.jpg", "4.jpg", "6.jpg", "7.jpg"]);
    expect(await names("collapse_bursts=true")).toEqual(["1.jpg", "4.jpg", "5.jpg", "6.jpg", "7.jpg"]);
    expect(await names("collapse_bursts=false")).toHaveLength(8);
    // A burst lists its best frame first and is never collapsed.
    expect(await names(`burst=${measured}`)).toEqual(["1.jpg", "2.jpg", "0.jpg"]);
    expect(await names(`burst=${measured}&group_by=date`)).toEqual(["1.jpg", "2.jpg", "0.jpg"]);
    expect(await names(`burst=${measured}&photo_sort=date_asc&group_by=rating`)).toEqual(["0.jpg", "1.jpg", "2.jpg"]);
    expect(await names(`burst=${measured}&photo_sort=date_desc`)).toEqual(["2.jpg", "1.jpg", "0.jpg"]);
    expect(await names(`burst=${measured}&collapse_bursts=true`)).toEqual(["1.jpg", "2.jpg", "0.jpg"]);
    expect(await names(`burst=${unmeasured}`)).toEqual(["3.jpg", "4.jpg"]);
    expect(await names(`burst=${unmeasured}&favorite=true`)).toEqual(["4.jpg"]);
    expect((await (await get("/v1/photos?burst=00000000-0000-0000-0000-000000000000")).json()).total).toBe(0);
    for (const query of ["recommended=yes", "collapse_bursts=1", "burst=%2Fshoot%2F0.jpg", "recommended=true&recommended=false", `burst=${measured}&burst=${unmeasured}`]) {
      expect((await get("/v1/photos?" + query)).status).toBe(400);
    }
    call.mockImplementation(async (command) => command === "mobile_reviews" ? [] : { metadataStatus: "missing" });
    const best = await (await get(`/v1/photos/${row("1.jpg").id}/details`)).json();
    expect(best).toMatchObject({ recommended: true, quality: { score: 90, focus: 89, exposure: 70, subjectSize: 50 }, bird: { level: "species" },
      burst: { id: measured, size: 3, best: true, cover: true } });
    expect(await (await get(`/v1/photos/${row("6.jpg").id}/details`)).json()).toMatchObject({ recommended: false, quality: null, burst: null });
    expect(JSON.stringify([paired, all, best])).not.toContain("/shoot");
    // The cover of an unmeasured burst follows desktop favorites.
    call.mockImplementation(async (command) => command === "mobile_reviews" ? [
      { path: "/shoot/3.jpg", rating: 0, favorite: true, mark: "keep", revision: "a".repeat(32) },
      { path: "/shoot/4.jpg", rating: 0, favorite: false, mark: "none", revision: "b".repeat(32) },
    ] : {});
    expect(await names("collapse_bursts=true")).toEqual(["1.jpg", "3.jpg", "5.jpg", "6.jpg", "7.jpg"]);
  });
  it("lists deletion suggestions and bird detections as the desktop albums do, and orders groups by quality", async () => {
    const { server, call } = fixture();
    const frame = (i: number, capturedAt: string, extra: Record<string, unknown> = {}) => ({
      path: `/shoot/${i}.jpg`, name: `${i}.jpg`, extension: "jpg", width: 100, height: 80, camera: "Camera", lens: "Lens", capturedAt, ...extra });
    const bird = (i: number, extra: Record<string, unknown>) => ({ path: `/shoot/${i}.jpg`, label: "Bird", level: "species", speciesCode: "bird", confidence: .9, candidates: [],
      exposureScore: 70, subjectSizeScore: 50, recommended: false, recommendedDelete: false, deleteReasons: [], ...extra });
    server.setLibrary({ photos: [
      // A burst whose first two frames are suggested for deletion.
      frame(0, "2026-11-09T10:00:00.000+08:00"), frame(1, "2026-11-09T10:00:00.400+08:00"), frame(2, "2026-11-09T10:00:00.800+08:00"),
      frame(3, "2026-11-09T10:10:00.000+08:00", { mark: "keep" }), frame(4, "2026-11-09T10:20:00.000+08:00"),
      frame(5, "2026-11-09T10:30:00.000+08:00"), frame(6, "2026-11-09T10:40:00.000+08:00"),
    ], birds: [
      bird(0, { qualityScore: 40, focusScore: 30, recommendedDelete: true, deleteReasons: ["blurry", "lowQuality", "/shoot/0.jpg"], birdBox: [.1, .1, .2, .2] }),
      bird(1, { qualityScore: 45, focusScore: 80, recommendedDelete: true, deleteReasons: ["poorExposure"], birdBox: [.1, .1, .2, .2] }),
      bird(2, { qualityScore: 95, focusScore: 60, recommended: true, birdBox: [.1, .1, .2, .2] }),
      bird(3, { label: "No bird", level: "noBird", speciesCode: null, qualityScore: 20, focusScore: 20, recommendedDelete: true, deleteReasons: ["noBird", "blurry"] }),
      // A species the person chose, with no detection: a bird, but not a detected one.
      bird(4, { manual: true, qualityScore: 70, focusScore: 95 }),
      // Measured for quality only: no species yet.
      bird(5, { label: "", level: "unknown", speciesCode: null, speciesAnalyzed: false, qualityScore: 70, focusScore: 90 }),
    ] });
    const state = await server.start({ mode: "lan" });
    const paired = await (await pair(state)).json();
    expect(paired.capabilities).toEqual(expect.arrayContaining(["delete_suggestions", "bird_filter", "within_quality_sort"]));
    expect(paired.capabilities).not.toContain("field_guide");
    const headers = { Authorization: `Bearer ${paired.token}` };
    const get = (path: string) => fetch(state.addresses[0] + path, { headers });
    const names = async (query: string) => (await (await get("/v1/photos?" + query)).json()).photos.map((p: { name: string }) => p.name);
    const all = await (await get("/v1/photos")).json();
    const row = (name: string) => all.photos.find((p: { name: string }) => p.name === name);
    expect(all.photos.map((p: { recommendedDelete: boolean }) => p.recommendedDelete)).toEqual([true, true, false, true, false, false, false]);
    expect(row("0.jpg")).not.toHaveProperty("guide");
    expect(await names("recommended_delete=true")).toEqual(["0.jpg", "1.jpg", "3.jpg"]);
    expect(await names("recommended_delete=false")).toEqual(["2.jpg", "4.jpg", "5.jpg", "6.jpg"]);
    // Each suggested frame is judged on its own, so a collapsed burst still lists them.
    expect(await names("collapse_bursts=true")).toEqual(["2.jpg", "3.jpg", "4.jpg", "5.jpg", "6.jpg"]);
    expect(await names("recommended_delete=true&collapse_bursts=true")).toEqual(["0.jpg", "1.jpg", "3.jpg"]);
    expect(await names("recommended_delete=true&favorite=false")).toEqual(["0.jpg", "1.jpg"]);
    expect(await names("bird=none")).toEqual(["3.jpg"]);
    expect(await names("bird=detected")).toEqual(["0.jpg", "1.jpg", "2.jpg"]);
    // Highest first, and photos without a measurement last in both directions.
    expect(await names("group_by=date&within_sort=quality&within_direction=desc")).toEqual(["2.jpg", "4.jpg", "5.jpg", "1.jpg", "0.jpg", "3.jpg", "6.jpg"]);
    expect(await names("group_by=date&within_sort=sharpness&within_direction=desc")).toEqual(["4.jpg", "5.jpg", "1.jpg", "2.jpg", "0.jpg", "3.jpg", "6.jpg"]);
    expect(await names("group_by=date&within_sort=sharpness&within_direction=asc")).toEqual(["3.jpg", "0.jpg", "2.jpg", "1.jpg", "5.jpg", "4.jpg", "6.jpg"]);
    for (const query of ["recommended_delete=yes", "recommended_delete=true&recommended_delete=true", "bird=", "bird=some", "bird=none&bird=detected", "within_sort=qualityScore", "within_sort=focus"]) {
      expect((await get("/v1/photos?" + query)).status).toBe(400);
    }
    call.mockImplementation(async (command) => command === "mobile_reviews" ? [] : { metadataStatus: "missing" });
    const details = async (name: string) => (await get(`/v1/photos/${row(name).id}/details`)).json();
    // Only the reasons the phone knows leave the desktop.
    expect(await details("0.jpg")).toMatchObject({ recommendedDelete: true, deleteReasons: ["blurry", "lowQuality"] });
    expect(await details("3.jpg")).toMatchObject({ recommendedDelete: true, deleteReasons: ["noBird", "blurry"], bird: { level: "noBird" } });
    const kept = await details("2.jpg");
    expect(kept).toMatchObject({ recommendedDelete: false, deleteReasons: [] });
    expect(kept).not.toHaveProperty("guide");
    expect(await details("6.jpg")).toMatchObject({ recommendedDelete: false, deleteReasons: [], bird: null });
    expect(JSON.stringify([all, kept, await details("0.jpg")])).not.toContain("/shoot");
  });
  it("shows the field guide read-only, by opaque IDs and without disclosing where it is kept", async () => {
    const root = await mkdtemp(join(tmpdir(), "still-guide-"));
    try {
      const previews = join(root, ".still-bird", "previews");
      await mkdir(previews, { recursive: true });
      const ids = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"];
      await writeFile(join(previews, `${ids[0]}.jpg`), Buffer.from([255, 216, 1, 255, 217]));
      await writeFile(join(root, "secret.jpg"), "secret");
      const collected = (id: string, sourcePath: string, extra: Record<string, unknown> = {}) => ({ id, file: `Egret/${id}.jpg`, filePath: join(root, "Egret", `${id}.jpg`),
        previewPath: join(previews, `${id}.jpg`), sourcePath, name: basename(sourcePath), collectedAt: 1_700_000_000_000, capturedAt: "2026-11-09T10:00:00+08:00",
        width: 300, height: 200, qualityScore: 91, camera: "Camera", ...extra });
      let guide: FieldGuide = { folder: root, species: [
        { key: "litegr", code: "litegr", label: "Little Egret", chineseName: "旧名", scientificName: "Egretta garzetta", firstCollectedAt: 1_700_000_000_000,
          photos: [collected(ids[0], "/shoot/0.jpg"), collected(ids[1], "/elsewhere/old.jpg", { qualityScore: null, camera: null })] },
        { key: "label:Mystery", code: null, label: "Mystery", scientificName: null, firstCollectedAt: 1_700_000_100_000, photos: [collected(ids[2], "/elsewhere/m.jpg")] },
      ] };
      const call = vi.fn().mockImplementation(async (command) => command === "mobile_reviews" ? []
        : command === "bird_species_list" ? { species: [{ code: "litegr", chineseName: "白鹭" }, { code: "grnher", chineseName: "绿鹭" }, { code: "comkin" }, { code: "strher1", commonName: "Striated Heron" }] }
        : { metadataStatus: "missing" });
      const server = new MobileSharing(call, Date.now, (port) => [`http://127.0.0.1:${port}`], undefined, undefined, 0,
        () => ({ load: () => guide, previewFolder: () => previews }));
      servers.push(server);
      const bird = (i: number, extra: Record<string, unknown>) => ({ path: `/shoot/${i}.jpg`, level: "species", confidence: .9, candidates: [], ...extra });
      server.setLibrary({ photos: Array.from({ length: 5 }, (_, i) => ({ path: `/shoot/${i}.jpg`, name: `${i}.jpg`, width: 100, height: 80 })), birds: [
        bird(0, { label: "Little Egret", speciesCode: "litegr" }), bird(1, { label: "Little Egret", speciesCode: "litegr" }),
        bird(2, { label: "Striated Heron", speciesCode: "grnher" }), bird(3, { label: "No bird", level: "noBird" }),
      ] });
      const state = await server.start({ mode: "lan" });
      const base = state.addresses[0];
      expect((await fetch(`${base}/v1/field-guide`)).status).toBe(401);
      expect((await fetch(`${base}/v1/field-guide/photos/${ids[0]}/preview`)).status).toBe(401);
      const paired = await (await pair(state)).json();
      expect(paired.capabilities).toContain("field_guide");
      const headers = { Authorization: `Bearer ${paired.token}` };
      const get = (path: string) => fetch(base + path, { headers });
      const body = await (await get("/v1/field-guide")).json();
      expect(body).toEqual({ limit: 3, level: { index: 1, title: "First feather", progress: .25, next: { at: 5, remaining: 3 } },
        checklist: { total: 4, collected: 1 },
        // Only species in a region list are placed; the others' codes are made up.
        taxonomy: [{ name: "Pelecaniformes", chineseName: "鹈形目", rank: expect.any(Number), total: 2, collected: 1, families: [
          { name: "Ardeidae", chineseName: "鹭科", englishName: "Herons, Egrets, and Bitterns", rank: expect.any(Number), total: 2, collected: 1,
            missing: [{ code: "strher1", chineseName: null, label: "Striated Heron" }] },
        ] }],
        species: [
        { key: "litegr", code: "litegr", label: "Little Egret", chineseName: "白鹭", scientificName: "Egretta garzetta", firstCollectedAt: 1_700_000_000_000,
          taxonomy: { order: { name: "Pelecaniformes", chineseName: "鹈形目", rank: expect.any(Number) },
            family: { name: "Ardeidae", chineseName: "鹭科", englishName: "Herons, Egrets, and Bitterns", rank: expect.any(Number) },
            genus: { name: "Egretta", chineseName: "白鹭属", rank: expect.any(Number) }, rank: expect.any(Number) },
          photos: [
          { id: ids[0], name: "0.jpg", collectedAt: 1_700_000_000_000, capturedAt: "2026-11-09T10:00:00+08:00", width: 300, height: 200, qualityScore: 91, camera: "Camera" },
          { id: ids[1], name: "old.jpg", collectedAt: 1_700_000_000_000, capturedAt: "2026-11-09T10:00:00+08:00", width: 300, height: 200, qualityScore: null, camera: null },
        ] },
        { key: "label:Mystery", code: null, label: "Mystery", chineseName: null, scientificName: null, firstCollectedAt: 1_700_000_100_000, taxonomy: null, photos: [
          { id: ids[2], name: "m.jpg", collectedAt: 1_700_000_000_000, capturedAt: "2026-11-09T10:00:00+08:00", width: 300, height: 200, qualityScore: 91, camera: "Camera" },
        ] },
      ] });
      for (const hidden of [root, "/shoot", "/elsewhere", "Egret/"]) expect(JSON.stringify(body)).not.toContain(hidden);
      const picture = await get(`/v1/field-guide/photos/${ids[0]}/preview`);
      expect(picture.status).toBe(200);
      expect(picture.headers.get("content-type")).toBe("image/jpeg");
      expect(picture.headers.get("cache-control")).toBe("no-store");
      expect([...new Uint8Array(await picture.arrayBuffer())]).toEqual([255, 216, 1, 255, 217]);
      // A listed photo whose picture is gone, an unlisted ID, and anything that is not an ID.
      expect((await get(`/v1/field-guide/photos/${ids[1]}/preview`)).status).toBe(404);
      expect((await get("/v1/field-guide/photos/44444444-4444-4444-8444-444444444444/preview")).status).toBe(404);
      expect((await get("/v1/field-guide/photos/..%2F..%2Fsecret/preview")).status).toBe(404);
      expect((await get("/v1/field-guide/photos/secret/preview")).status).toBe(404);
      expect((await fetch(`${base}/v1/field-guide`, { method: "POST", headers })).status).toBe(405);
      expect((await fetch(`${base}/v1/field-guide/photos/${ids[0]}/preview`, { method: "DELETE", headers })).status).toBe(405);
      // Each photo says what it is to the guide: in it, a species it has, or one it lacks.
      const list = await (await get("/v1/photos")).json();
      expect(list.photos.map((p: { guide: string | null }) => p.guide)).toEqual(["collected", "known", "new", null, null]);
      const details = async (index: number) => (await (await get(`/v1/photos/${list.photos[index].id}/details`)).json()).guide;
      expect(await details(0)).toEqual({ status: "collected", key: "litegr", count: 2, number: 1, limit: 3 });
      expect(await details(1)).toEqual({ status: "known", key: "litegr", count: 2, number: 1, limit: 3 });
      expect(await details(2)).toEqual({ status: "new", key: "grnher", count: 0, number: null, limit: 3 });
      expect(await details(3)).toBeNull();
      // The desktop collects a photo while the phone is connected.
      guide = { folder: root, species: [...guide.species, { key: "grnher", code: "grnher", label: "Striated Heron", scientificName: null, firstCollectedAt: 1_700_000_200_000,
        photos: [collected("55555555-5555-4555-8555-555555555555", "/shoot/2.jpg")] }] };
      expect((await (await get("/v1/photos")).json()).photos[2].guide).toBe("collected");
      expect((await (await get("/v1/field-guide")).json()).checklist).toEqual({ total: 4, collected: 2 });
      // An unreadable guide is an empty one, not an error.
      guide = null as unknown as FieldGuide;
      expect(await (await get("/v1/field-guide")).json()).toMatchObject({ species: [], level: { index: 0, next: { at: 1, remaining: 1 } }, checklist: { total: 4, collected: 0 } });
      server.stop();
      await server.waitForClose();
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it("keeps reading details and images while a review changes on the desktop", async () => {
    const { server, call } = fixture(1);
    const state = await server.start({ mode: "lan" });
    const headers = await authorize(state);
    const get = (path: string) => fetch(state.addresses[0] + path, { headers });
    const page = await (await get("/v1/photos")).json();
    const id = page.photos[0].id;
    const changed = [{ path: "/photos/0.jpg", rating: 3, favorite: false, mark: "trash", revision: "c".repeat(32) }];
    // The first read after a desktop edit reports the new state instead of a version conflict.
    call.mockImplementation(async (command) => command === "mobile_reviews" ? changed : { metadataStatus: "missing" });
    const details = await get(`/v1/photos/${id}/details`);
    expect(details.status).toBe(200);
    expect(await details.json()).toMatchObject({ rating: 3, revision: "c".repeat(32) });
    // Paging still notices that the list moved.
    expect((await get(`/v1/photos?offset=0&version=${page.libraryVersion}`)).status).toBe(409);
    // A thumbnail already being decoded survives a review saved meanwhile.
    let release!: (value: unknown) => void;
    call.mockImplementation((command) => command === "photo_thumbnail" ? new Promise(resolve => { release = resolve; })
      : Promise.resolve(command === "mobile_reviews" ? [{ ...changed[0], rating: 5, revision: "d".repeat(32) }] : {}));
    const image = get(`/v1/photos/${id}/thumbnail`);
    await vi.waitFor(() => expect(call).toHaveBeenCalledWith("photo_thumbnail", { path: "/photos/0.jpg" }));
    expect((await (await get("/v1/photos")).json()).photos[0].rating).toBe(5);
    release({ jpegBase64: Buffer.from([255, 216, 255, 217]).toString("base64") });
    expect((await image).status).toBe(200);
  });
  it("switches only shared recent directories, preserves the desktop reader and rolls back failures", async () => {
    const desktop = vi.fn().mockResolvedValue({ jpegBase64: "aGk=" });
    const remote = vi.fn().mockResolvedValue({ jpegBase64: "aGk=" });
    const close = vi.fn();
    const open = vi.fn().mockResolvedValue({ result: { photos: [{ path: "/recent/b.jpg", name: "b.jpg", width: 2, height: 3 }] }, call: remote, close });
    const server = new MobileSharing(desktop, Date.now, port => [`http://127.0.0.1:${port}`], open, undefined, 0);
    servers.push(server);
    server.setLibrary({ photos: [{ path: "/current/a.jpg", name: "a.jpg" }] }, "/current");
    const state = await server.start({ mode: "lan", recentFolders: ["/recent", "/missing", "/current"] });
    const headers = await authorize(state);
    const base = state.addresses[0];
    const list = await (await fetch(base + "/v1/libraries", { headers })).json();
    expect(list.libraries.map((l: { name: string }) => l.name)).toEqual(["current", "recent", "missing"]);
    expect(JSON.stringify(list)).not.toContain("/recent");
    expect((await fetch(base + "/v1/libraries")).status).toBe(401);
    const old = await (await fetch(base + "/v1/photos", { headers })).json();
    const select = (id: string, authenticated = true) => fetch(base + `/v1/libraries/${id}/select`, { method: "POST", headers: authenticated ? headers : {} });
    expect((await select(list.libraries[1].id, false)).status).toBe(401);
    expect((await select("00000000-0000-0000-0000-000000000000")).status).toBe(404);
    expect((await select(encodeURIComponent("/etc"))).status).toBe(405);
    const result = await (await select(list.libraries[1].id)).json();
    expect(result.libraryName).toBe("recent");
    expect(result.capabilities).toContain("switch_library");
    expect(open).toHaveBeenCalledExactlyOnceWith("/recent");
    const page = await (await fetch(base + "/v1/photos", { headers })).json();
    expect(page.photos[0].name).toBe("b.jpg");
    expect(page.libraryVersion).toBeGreaterThan(old.libraryVersion);
    expect((await fetch(base + `/v1/photos?offset=60&version=${old.libraryVersion}`, { headers })).status).toBe(409);
    expect((await fetch(base + `/v1/photos/${old.photos[0].id}/preview`, { headers })).status).toBe(404);
    await fetch(base + `/v1/photos/${page.photos[0].id}/preview`, { headers });
    expect(remote).toHaveBeenCalledWith("photo_preview", { path: "/recent/b.jpg" });
    expect(desktop).not.toHaveBeenCalledWith("scan_folder", expect.anything());
    open.mockRejectedValueOnce(new Error("offline"));
    expect((await select(list.libraries[2].id)).status).toBe(503);
    expect((await (await fetch(base + "/v1/photos", { headers })).json()).photos[0].id).toBe(page.photos[0].id);
    expect(close).not.toHaveBeenCalled();
    const emptyClose = vi.fn();
    open.mockResolvedValueOnce({ result: { photos: [] }, call: remote, close: emptyClose });
    expect((await select(list.libraries[2].id)).status).toBe(200);
    expect((await (await fetch(base + "/v1/photos", { headers })).json()).total).toBe(0);
    expect(close).toHaveBeenCalledOnce();
    server.stop();
    expect(emptyClose).toHaveBeenCalledOnce();
    expect(server.snapshot().photoCount).toBe(1);
    const restarted = await server.start({ mode: "lan" });
    const restartedHeaders = await authorize(restarted);
    expect((await (await fetch(restarted.addresses[0] + "/v1/photos", { headers: restartedHeaders })).json()).photos[0].name).toBe("a.jpg");
  });

  it("discards a directory scan completed after pairing is revoked", async () => {
    let release!: (reader: unknown) => void;
    const close = vi.fn();
    const open = vi.fn(() => new Promise<any>(resolve => { release = resolve; }));
    const server = new MobileSharing(vi.fn().mockResolvedValue({}), Date.now, port => [`http://127.0.0.1:${port}`], open, undefined, 0);
    servers.push(server);
    server.setLibrary({ photos: [{ path: "/a/a.jpg", name: "a" }] }, "/a");
    const state = await server.start({ mode: "lan", recentFolders: ["/b"] });
    const headers = await authorize(state);
    const list = await (await fetch(state.addresses[0] + "/v1/libraries", { headers })).json();
    const pending = fetch(state.addresses[0] + `/v1/libraries/${list.libraries[1].id}/select`, { method: "POST", headers }).catch(() => null);
    await vi.waitFor(() => expect(open).toHaveBeenCalled());
    server.renew();
    release({ result: { photos: [] }, call: vi.fn(), close });
    await pending;
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(server.snapshot().photoCount).toBe(1);
  });

  it("revokes tokens on renewal, stop and library change", async () => {
    const { server } = fixture();
    let state = await server.start({ mode: "lan" });
    const headers = await authorize(state);
    server.renew();
    expect((await fetch(`${state.addresses[0]}/v1/photos`, { headers })).status).toBe(401);
    expect((await pair(state)).status).toBe(403);
    server.stop();
    state = await server.start({ mode: "lan" });
    expect((await fetch(`${state.addresses[0]}/v1/photos`, { headers })).status).toBe(401);
    server.setLibrary(null);
    expect(server.snapshot().running).toBe(false);
    expect(server.snapshot().photoCount).toBe(0);
    await expect(server.start({ mode: "lan" })).rejects.toThrow("Open a folder");
  });
  it("rejects expired invitations and sessions and locks out after five bad attempts", async () => {
    let now = Date.now();
    const { server } = fixture(1, () => now);
    let state = await server.start({ mode: "lan" });
    now += 300_001;
    expect((await pair(state)).status).toBe(403);
    state = server.renew();
    for (let i = 0; i < 5; i++) expect((await pair(state, "incorrect")).status).toBe(403);
    expect((await pair(state)).status).toBe(403);
    expect(server.snapshot().code).toBe("");
    state = server.renew();
    const headers = await authorize(state);
    now += 8 * 3600_000;
    expect((await fetch(`${state.addresses[0]}/v1/photos`, { headers })).status).toBe(401);
  });
  it("keeps a phone connected for the chosen length, up to 30 days", async () => {
    let now = Date.now();
    const { server } = fixture(1, () => now);
    let state = await server.start({ mode: "lan", sessionMs: 30 * DAY_MS });
    expect(state.sessionMs).toBe(30 * DAY_MS);
    const paired = await (await pair(state)).json();
    expect(paired.expiresAt).toBe(now + 30 * DAY_MS);
    const headers = { Authorization: `Bearer ${paired.token}` };
    now += 30 * DAY_MS - 1;
    expect((await fetch(`${state.addresses[0]}/v1/photos`, { headers })).status).toBe(200);
    now += 1;
    expect((await fetch(`${state.addresses[0]}/v1/photos`, { headers })).status).toBe(401);
    // A new length applies to the next phone that pairs; the connected phone keeps its own.
    state = server.renew();
    const second = await authorize(state);
    expect(server.setSessionLength(HOUR_MS).sessionMs).toBe(HOUR_MS);
    expect(server.snapshot().device?.expiresAt).toBe(now + 30 * DAY_MS);
    now += 2 * HOUR_MS;
    expect((await fetch(`${state.addresses[0]}/v1/photos`, { headers: second })).status).toBe(200);
    state = server.renew();
    await authorize(state);
    expect(server.snapshot().device?.expiresAt).toBe(now + HOUR_MS);
  });
  it.each([0, HOUR_MS / 2, 1.5 * HOUR_MS, 30 * DAY_MS + HOUR_MS, 31 * DAY_MS, "8", NaN])("rejects access length %s", async (sessionMs) => {
    const { server, call } = fixture(1);
    await expect(server.start({ mode: "lan", sessionMs } as unknown as MobileStart)).rejects.toThrow("Choose an access length from 1 hour to 30 days.");
    expect(server.snapshot().running).toBe(false);
    expect(call).not.toHaveBeenCalled();
    expect(() => server.setSessionLength(sessionMs)).toThrow("Choose an access length");
    expect(server.snapshot().sessionMs).toBe(DEFAULT_SESSION_MS);
  });
  it("shows the connected phone and allows only one at a time", async () => {
    let now = Date.now();
    const { server } = fixture(1, () => now);
    let state = await server.start({ mode: "lan" });
    expect(state.device).toBeNull();
    const connectedAt = now;
    const response = await fetch(`${state.addresses[0]}/v1/pair`, { method: "POST",
      body: JSON.stringify({ code: state.code, device: { name: "  Sam's\u0000 iPhone\n\u202e ", platform: "iOS 18.1" } }) });
    const headers = { Authorization: `Bearer ${(await response.json()).token}` };
    expect(server.snapshot()).toMatchObject({ paired: true, device: { name: "Sam's iPhone", platform: "iOS 18.1", address: "127.0.0.1",
      connectedAt, lastSeenAt: connectedAt, expiresAt: connectedAt + DEFAULT_SESSION_MS } });
    now += 5000;
    await fetch(`${state.addresses[0]}/v1/capabilities`, { headers });
    expect(server.snapshot().device?.lastSeenAt).toBe(now);
    // Another phone, even with the same invitation, is turned away while the first holds access.
    const other = await pair(state);
    expect(other.status).toBe(409);
    expect(server.snapshot().device?.name).toBe("Sam's iPhone");
    // Disconnecting frees the slot and offers a new invitation.
    state = server.disconnect();
    expect(state).toMatchObject({ paired: false, device: null, status: "Phone disconnected. Scan to pair a phone." });
    expect(state.code).not.toBe("");
    expect((await fetch(`${state.addresses[0]}/v1/photos`, { headers })).status).toBe(401);
    await pair(state);
    expect(server.snapshot().device).toMatchObject({ name: null, platform: null });
    state = server.renew();
    await fetch(`${state.addresses[0]}/v1/pair`, { method: "POST", body: JSON.stringify({ code: state.code, device: { name: "x".repeat(200), platform: 7 } }) });
    expect(server.snapshot().device).toMatchObject({ name: "x".repeat(64), platform: null });
    server.stop();
    expect(server.snapshot().device).toBeNull();
  });
  it("rejects malformed and oversized pairing requests", async () => {
    const { server } = fixture(1);
    const state = await server.start({ mode: "lan" });
    expect((await fetch(`${state.addresses[0]}/v1/pair`, { method: "POST", body: "not json" })).status).toBe(400);
    expect((await pair(state, "x".repeat(5000))).status).toBe(400);
    expect((await pair(state)).status).toBe(200);
  });
  it("does not serve an in-flight image after access is revoked", async () => {
    const { server, call } = fixture(1);
    let release!: (value: unknown) => void;
    const state = await server.start({ mode: "lan" });
    call.mockClear();
    const headers = await authorize(state);
    const page = await (await fetch(`${state.addresses[0]}/v1/photos`, { headers })).json();
    call.mockClear();
    call.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    const image = fetch(`${state.addresses[0]}/v1/photos/${page.photos[0].id}/preview`, { headers }).catch(() => null);
    await vi.waitFor(() => expect(call).toHaveBeenCalled());
    server.renew();
    release({ jpegBase64: "aGVsbG8=" });
    expect(await image).toBeNull();
  });
  it.each(["quickTunnel", "managedTunnel", "invalid"])("rejects unsupported mode %s before opening a server", async (mode) => {
    const { server, call } = fixture(1);
    await expect(server.start({ mode } as unknown as MobileStart)).rejects.toThrow("Only local Wi-Fi sharing is supported.");
    expect(server.snapshot().running).toBe(false);
    expect(server.snapshot().addresses).toEqual([]);
    expect(call).not.toHaveBeenCalled();
  });
  it("restricts review writes, returns conflicts, refreshes persisted state and notifies only after commit", async () => {
    let current = { path: "/photos/0.jpg", rating: 2, favorite: false, mark: "none" as const, revision: "0" };
    const notify = vi.fn();
    const call = vi.fn(async (command: string, args: Record<string, unknown>) => {
      if (command === "mobile_reviews") return [current];
      if (command === "patch_mobile_review") {
        if (args.revision !== current.revision) return { conflict: true, current };
        current = { ...current, rating: args.rating as number ?? current.rating,
          favorite: args.favorite as boolean ?? current.favorite, revision: "a".repeat(32) };
        return { conflict: false, current };
      }
      return {};
    });
    const server = new MobileSharing(call as never, Date.now, port => [`http://127.0.0.1:${port}`], undefined, notify, 0);
    servers.push(server);
    server.setLibrary({ photos: [{ path: current.path, name: "a.jpg" }] });
    const state = await server.start({ mode: "lan" });
    const headers = await authorize(state), base = state.addresses[0];
    const page = await (await fetch(base + "/v1/photos", { headers })).json();
    const path = `/v1/photos/${page.photos[0].id}/review`;
    const post = (body: unknown, auth = headers) => fetch(base + path, { method: "POST", headers: auth, body: JSON.stringify(body) });
    expect((await post({ revision: "0", rating: 5 }, {} as typeof headers)).status).toBe(401);
    for (const body of [null, [], {}, { revision: "0" }, { revision: "0", rating: 6 }, { revision: "0", rating: 1.5 },
      { revision: "0", favorite: 1 }, { revision: "0", rating: null }, { revision: "0", mark: "trash" },
      { revision: "0", rating: 3, path: "/etc/passwd" }, { revision: "0", favorite: true, trash: false }]) {
      expect((await post(body)).status).toBe(400);
    }
    expect(call.mock.calls.filter(([cmd]) => cmd === "patch_mobile_review")).toHaveLength(0);
    const saved = await post({ revision: "0", favorite: true });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ rating: 2, favorite: true, revision: "a".repeat(32) });
    expect(notify).toHaveBeenCalledOnce();
    expect(call).toHaveBeenLastCalledWith("patch_mobile_review", { path: current.path, revision: "0", favorite: true });
    const conflict = await post({ revision: "0", rating: 5 });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ rating: 2, favorite: true });
    expect(notify).toHaveBeenCalledOnce();
    current = { ...current, rating: 4, revision: "b".repeat(32) }; // Desktop edit.
    const refreshed = await (await fetch(base + "/v1/photos", { headers })).json();
    expect(refreshed.photos[0]).toMatchObject({ rating: 4, favorite: true, revision: current.revision });
    expect(refreshed.libraryVersion).toBeGreaterThan(page.libraryVersion);
    expect(JSON.stringify(refreshed)).not.toContain("/photos/");
    expect(call.mock.calls.some(([cmd]) => cmd === "save_review")).toBe(false);
    call.mockRejectedValueOnce(new Error("disk full"));
    expect((await post({ revision: current.revision, rating: 3 })).status).toBe(503);
    expect(notify).toHaveBeenCalledOnce();
  });
  it("keeps an invitation generated during a scan bound to that scan", async () => {
    const { server } = fixture(1);
    const old = server.beginScan("/old");
    const scan = server.beginScan("/new");
    const invitation = await server.start({ mode: "lan" });
    expect(mobileInvitation(invitation.addresses[0], invitation)).toBeTruthy();
    server.finishScan(old, { photos: [{ path: "/old/a.jpg", name: "old.jpg" }] });
    expect((await pair(invitation)).status).toBe(503);
    server.finishScan(scan, { photos: [{ path: "/new/b.jpg", name: "new.jpg" }] });
    const headers = await authorize(invitation);
    const page = await (await fetch(invitation.addresses[0] + "/v1/photos", { headers })).json();
    expect(page.photos.map((p: { name: string }) => p.name)).toEqual(["new.jpg"]);
    const failed = server.beginScan("/unavailable");
    await server.start({ mode: "lan" });
    server.finishScan(failed, null);
    expect(server.snapshot()).toMatchObject({ running: false, scanning: false, photoCount: 0 });
  });

  it("encodes the Swift-compatible QR format", async () => {
    const { server } = fixture(1);
    const state = await server.start({ mode: "lan" });
    const uri = new URL(mobileInvitation(state.addresses[0], state)!);
    expect(uri.protocol).toBe("still:");
    expect(uri.host).toBe("pair");
    expect(uri.searchParams.get("code")).toBe(state.code);
    expect(uri.searchParams.get("endpoint")).toBe(state.addresses[0]);
    expect(mobileInvitation("https://unrelated.example", state)).toBeNull();
  });
  it("binds to the fixed LAN port 47831 by default", async () => {
    expect(DEFAULT_LAN_PORT).toBe(47831);
    const { server } = fixture(1, Date.now, DEFAULT_LAN_PORT);
    try {
      const state = await server.start({ mode: "lan" });
      expect(state.addresses[0]).toBe("http://127.0.0.1:47831");
    } catch (error) {
      // Another local Still Bird instance may already hold 47831; that collision still proves 47831 was targeted.
      expect(error).toEqual(new Error("Port 47831 is already in use. Please check for another running instance."));
    }
  });
  it("allows port override via options.port", async () => {
    const { server } = fixture(1, Date.now, DEFAULT_LAN_PORT);
    const state = await server.start({ mode: "lan", port: 0 });
    const port = Number(new URL(state.addresses[0]).port);
    expect(port).toBeGreaterThan(0);
    expect(port).not.toBe(47831);
  });
  it("fails with a clear error when the port is already in use", async () => {
    const first = fixture(1).server;
    const state = await first.start({ mode: "lan", port: 0 });
    const port = Number(new URL(state.addresses[0]).port);
    const second = fixture(1, Date.now, port).server;
    await expect(second.start({ mode: "lan" })).rejects.toThrow(`Port ${port} is already in use. Please check for another running instance.`);
  });
});
