import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { open } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { basename, join } from "node:path";
import { hostname, networkInterfaces } from "node:os";
import type { Socket } from "node:net";
import { DEFAULT_SESSION_MS, validSessionMs, type MobileStart, type MobileState } from "../shared/mobile";
import { bestFrame, compareRanks, detectBursts, type FrameRank } from "../shared/bursts";

import { captureTime, captureDayKey, comparePhoto, groupPhotos, type Direction, type GroupSort, type WithinSort, type PhotoGrouping } from "../shared/photoOrder";
import { FIELD_GUIDE_LIMIT, fieldGuideLevel, speciesKey, type FieldGuide } from "../shared/fieldGuide";
import { placeBird, taxonGroup, taxonOf, type BirdPlacement, type TaxonFamily } from "../shared/birdTaxonomy";

type Bird = { label?: string; level?: string; speciesCode?: string; scientificName?: string; confidence?: number; manual?: boolean; birdBox?: number[]; candidates?: { code: string; label: string; scientificName: string; probability: number }[];
  qualityScore?: number | null; focusScore?: number | null; exposureScore?: number | null; subjectSizeScore?: number | null; recommended?: boolean;
  speciesAnalyzed?: boolean; recommendedDelete?: boolean; deleteReasons?: unknown };
/** Why the desktop suggests deleting a photo. Anything else the engine may add later stays on the desktop. */
const DELETE_REASONS = ["noBird", "blurry", "poorExposure", "lowQuality"];
/** The phone's names for the within-group quality orders. */
const WITHIN_SORTS: Record<string, WithinSort> = { date: "date", rating: "rating", quality: "qualityScore", sharpness: "focusScore" };
/** The desktop's field guide, as the phone may read it. The phone never changes it. */
export type GuideReader = { load: () => FieldGuide; previewFolder: () => string };
/** The desktop grid's "Birds detected": a detection box, or a species the model found itself. */
const birdDetected = (bird: Bird | null) =>
  Boolean(bird && (bird.birdBox || (bird.speciesAnalyzed !== false && bird.level !== "noBird" && bird.label?.trim() && !bird.manual)));
/** A photo can be in the field guide once it carries a species, as on the desktop. */
const guideKey = (bird: Bird | null) =>
  bird && bird.speciesAnalyzed !== false && bird.level === "species" && bird.label?.trim() ? speciesKey(bird.speciesCode, bird.label) : null;
/** Frames one camera took in quick succession. `id` is opaque: the desktop keys bursts by a file path, which never leaves this process. */
type BurstGroup = { id: string; frames: Photo[]; best: Photo | null };
type Photo = { id: string; path: string; name: string; width: number; height: number; rating: number; favorite: boolean; trashed: boolean; revision: string; capturedAt: string | null; modifiedUnixMs?: number; bird: Bird | null;
  /** The saved bird quality measurement, when the desktop has identified this photo. */
  rank: FrameRank | null; recommended: boolean; burst: BurstGroup | null };
export type ReviewUpdate = { path: string; rating: number; favorite: boolean; mark: "none" | "keep" | "trash"; revision: string };
type EngineCall = <T>(command: string, args: Record<string, unknown>) => Promise<T>;
type LibraryReader = { result: unknown; call: EngineCall; close: () => void };
type OpenLibrary = (path: string) => Promise<LibraryReader>;
const INVITATION_MS = 5 * 60_000;
const secret = () => randomBytes(32).toString("base64url");
/** Text a phone reported about itself, made safe to show: one line, no control characters, bounded. */
const deviceText = (value: unknown, max = 64) => {
  if (typeof value !== "string") return null;
  const text = value.replace(/[\p{Cc}\p{Cf}]/gu, "").replace(/\s+/g, " ").trim();
  return text ? [...text].slice(0, max).join("") : null;
};
const matches = (a: string, b: string) => {
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};

function libraryIdentifier(key?: string): string {
  if (!key) return randomUUID();
  const digest = createHash("sha1").update("still-bird-library:" + key).digest("hex");
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-5${digest.slice(13, 16)}-${((parseInt(digest[16], 16) & 3) | 8).toString(16)}${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
}

export const DEFAULT_LAN_PORT = 47831;

export function lanAddresses(port: number): string[] {
  return [...new Set(Object.values(networkInterfaces()).flatMap((entries) => (entries ?? [])
    .filter((entry) => entry.family === "IPv4" && !entry.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(entry.address))
    .map((entry) => `http://${entry.address}:${port}`)))].sort();
}

/** Restricted HTTP API. Only opaque IDs from an engine scan can resolve to files. */
export class MobileSharing {
  private server: Server | null = null;
  private serverClosing: Promise<void> | null = null;
  private sockets = new Set<Socket>();
  private photos: Photo[] = [];
  private libraryId: string = randomUUID();
  private libraryVersion = 0;
  /** Counts photo-set replacements only. `libraryVersion` also moves when a review changes, which must not fail a read already in flight. */
  private snapshotVersion = 0;
  private scan: symbol | null = null;
  private desktopPhotoCount = 0;
  private desktopLibrary: unknown = null;
  private libraryKey: string | undefined;
  private libraries: { id: string; name: string; path: string }[] = [];
  private reader: LibraryReader | null = null;
  private switching = false;
  private readCall: EngineCall = (command, args) => this.call(command, args);
  private names: Record<string, string> = {};
  /** English names of the region's species, for the ones without a Chinese name. */
  private commonNames: Record<string, string> = {};
  private capabilities() {
    return { protocolVersion: 2, libraryId: this.libraryId, libraryVersion: this.libraryVersion,
      libraries: this.openLibrary ? this.libraries.map(({ id, name }) => ({ id, name })) : [],
      libraryName: this.libraries.find(l => l.id === this.libraryId)?.name ?? null,
      capabilities: ["read_details", "server_filter", "write_review", "trash_mark", "quality_picks", "grouped_photos", "photo_sorting", "within_rating_sort",
        "delete_suggestions", "bird_filter", "within_quality_sort", "taxonomy", ...(this.guide ? ["field_guide"] : []), ...(this.openLibrary ? ["switch_library"] : [])], species: [...new Map(this.photos.filter(p => p.bird?.speciesCode)
        .map(p => [p.bird!.speciesCode, { code: p.bird!.speciesCode, label: p.bird!.label }])).values()] };
  }
  private token = "";
  private tokenExpires = 0;
  private failures = 0;
  private generation = 0;
  private imageJobs = 0;
  private requests = 0;
  private renewal: ReturnType<typeof setInterval> | null = null;
  private state: MobileState = {
    running: false, mode: "lan", status: "Sharing is off.", addresses: [], code: "", expiresAt: 0, paired: false, photoCount: 0,
    sessionMs: DEFAULT_SESSION_MS, device: null,
  };

  constructor(
    private readonly call: EngineCall,
    private readonly now = Date.now,
    private readonly addresses = lanAddresses,
    private readonly openLibrary?: OpenLibrary,
    private readonly onReview = (_review: ReviewUpdate) => {},
    private readonly defaultPort: number = DEFAULT_LAN_PORT,
    /** Answers null until the desktop has its field guide ready. */
    private readonly guide?: () => GuideReader | null,
  ) {}

  /** The field guide as it is on disk now: the desktop may collect a photo at any moment. */
  private readGuide() {
    const reader = this.guide?.() ?? null;
    let guide: FieldGuide | null = null;
    try { guide = reader?.load() ?? null; } catch { guide = null; }
    const species = (guide?.species ?? []).filter(item => item && typeof item.key === "string" && Array.isArray(item.photos));
    return { reader, species, counts: new Map(species.map((item, index) => [item.key, { count: item.photos.length, number: index + 1 }])),
      sources: new Set(species.flatMap(item => item.photos.map(photo => photo.sourcePath))) };
  }

  /** What a photo is to the field guide: in it, a species it lacks, or one it has. Null when it has no species. */
  /** Where a saved result places the bird: an uncertain species or a photo without a bird has no place. */
  private static placement(bird: Bird | null | undefined): BirdPlacement | undefined {
    return bird && bird.speciesAnalyzed !== false && typeof bird.label === "string" ? placeBird({ ...bird, label: bird.label }) : undefined;
  }

  /**
   * Orders and families of the region's checklist and the collected species, in taxonomic
   * order, with how many species each holds and how many are collected, and the region's
   * species each family still lacks.
   */
  private static guideTree(species: FieldGuide["species"], checklist: string[], name: (code: string) => { chineseName: string | null; label: string }) {
    const collected = new Set<string>();
    const families = new Map<string, { family: TaxonFamily; total: Set<string>; collected: Set<string>; missing: { code: string; rank: number }[] }>();
    const count = (placement: BirdPlacement | undefined, key: string, found: boolean) => {
      if (!placement) return;
      const entry = families.get(placement.family.name) ?? { family: placement.family, total: new Set<string>(), collected: new Set<string>(), missing: [] };
      families.set(placement.family.name, entry);
      if (!found && !entry.total.has(key)) entry.missing.push({ code: key, rank: placement.species?.rank ?? Infinity });
      entry.total.add(key);
      if (found) entry.collected.add(key);
    };
    for (const item of species) {
      collected.add(item.key);
      count(placeBird({ level: "species", label: item.label, speciesCode: item.code, scientificName: item.scientificName }), item.key, true);
    }
    for (const code of checklist) count(placeBird({ level: "species", label: code, speciesCode: code }), code, collected.has(code));
    type Missing = { code: string; chineseName: string | null; label: string };
    const orders = new Map<string, { name: string; chineseName: string; rank: number; total: number; collected: number; families: { name: string; chineseName: string; englishName: string; rank: number; total: number; collected: number; missing: Missing[] }[] }>();
    for (const { family, total, collected: found, missing } of [...families.values()].sort((a, b) => a.family.index - b.family.index)) {
      const order = orders.get(family.order.name) ?? { name: family.order.name, chineseName: family.order.zh, rank: family.order.index, total: 0, collected: 0, families: [] };
      orders.set(family.order.name, order);
      order.total += total.size;
      order.collected += found.size;
      order.families.push({ name: family.name, chineseName: family.zh, englishName: family.english, rank: family.index, total: total.size, collected: found.size,
        missing: missing.sort((a, b) => a.rank - b.rank).map(({ code }) => ({ code, ...name(code) })) });
    }
    return [...orders.values()].sort((a, b) => a.rank - b.rank);
  }

  /** The Chinese name of a genus or family result, such as 白鹭属 for `Egretta sp.`. */
  private static groupName(bird: Bird): string | null {
    if (bird.level !== "genus" && bird.level !== "family") return null;
    const placement = MobileSharing.placement(bird);
    return (bird.level === "genus" ? placement?.genus?.zh : placement?.family.zh) ?? null;
  }

  /** A bird's order, family and genus for the phone, with the names it shows. */
  private static taxonomy(placement: BirdPlacement | undefined) {
    return placement ? {
      order: { name: placement.order.name, chineseName: placement.order.zh, rank: placement.order.index },
      family: { name: placement.family.name, chineseName: placement.family.zh, englishName: placement.family.english, rank: placement.family.index },
      genus: placement.genus ? { name: placement.genus.name, chineseName: placement.genus.zh ?? null, rank: placement.genus.index } : null,
      rank: placement.species?.rank ?? null,
    } : null;
  }

  private static guideStatus(photo: Photo, guide: { counts: Map<string, unknown>; sources: Set<string> }) {
    const key = guideKey(photo.bird);
    if (!key) return null;
    return guide.sources.has(photo.path) ? "collected" : guide.counts.has(key) ? "known" : "new";
  }

  waitForClose(): Promise<void> { return this.serverClosing ?? Promise.resolve(); }

  snapshot(): MobileState {
    return { ...this.state, scanning: this.scan !== null, addresses: [...this.state.addresses], device: this.state.device ? { ...this.state.device } : null };
  }

  /** Access length for the next phone that pairs. A phone already connected keeps the length it paired with. */
  setSessionLength(ms: unknown): MobileState {
    if (!validSessionMs(ms)) throw new Error("Choose an access length from 1 hour to 30 days.");
    this.state.sessionMs = ms;
    return this.snapshot();
  }

  beginScan(path: string): symbol {
    this.setLibrary(null, path);
    this.scan = Symbol();
    return this.scan;
  }

  finishScan(scan: symbol, result: unknown) {
    if (scan !== this.scan) return;
    this.scan = null;
    this.desktopLibrary = result;
    this.applyLibrary(result, this.libraryKey);
    this.desktopPhotoCount = this.photos.length;
    if (!this.photos.length) this.stop();
  }

  /** Called with engine output, never with paths supplied by a phone or renderer. */
  setLibrary(result: unknown, libraryKey?: string) {
    this.stop();
    this.scan = null;
    this.desktopLibrary = result;
    this.libraryKey = libraryKey;
    this.applyLibrary(result, libraryKey);
    this.desktopPhotoCount = this.photos.length;
  }

  private applyLibrary(result: unknown, libraryKey?: string, id?: string) {
    this.libraryId = libraryIdentifier(libraryKey);
    if (id) this.libraryId = id;
    this.libraryVersion++;
    this.snapshotVersion++;
    const library = result as { photos?: unknown[]; birds?: (Bird & { path: string })[] } | null;
    const rows = library?.photos;
    const birds = new Map((library?.birds ?? []).map(bird => [bird.path, bird]));
    const text = (value: unknown) => typeof value === "string" ? value : null;
    const frames: { photo: Photo; extension: string; camera: string | null; lens: string | null }[] = [];
    this.photos = Array.isArray(rows) ? rows.flatMap((row) => {
      const p = row as Record<string, unknown>;
      if (!p || p.media === "video" || typeof p.path !== "string" || typeof p.name !== "string") return [];
      const bird = birds.get(p.path) ?? null;
      const photo: Photo = { id: randomUUID(), path: p.path, name: p.name,
        width: typeof p.width === "number" ? p.width : 0, height: typeof p.height === "number" ? p.height : 0,
        revision: "0", rating: typeof p.rating === "number" ? p.rating : 0, favorite: p.mark === "keep", trashed: p.mark === "trash",
        capturedAt: text(p.capturedAt), modifiedUnixMs: typeof p.modifiedUnixMs === "number" ? p.modifiedUnixMs : undefined, bird,
        // Whole-frame measurements from "Pick best frames" live in the desktop window, so only saved bird quality ranks here.
        rank: bird && typeof bird.qualityScore === "number" && typeof bird.focusScore === "number" && typeof bird.exposureScore === "number"
          ? { basis: "birdQuality", score: bird.qualityScore, focusScore: bird.focusScore, exposureScore: bird.exposureScore,
              subjectSizeScore: typeof bird.subjectSizeScore === "number" ? bird.subjectSizeScore : 0 }
          : null,
        recommended: bird?.recommended === true, burst: null };
      frames.push({ photo, extension: text(p.extension) ?? "", camera: text(p.camera), lens: text(p.lens) });
      return [photo];
    }) : [];
    const byPath = new Map(this.photos.map(photo => [photo.path, photo]));
    const detected = detectBursts(frames.map(({ photo, extension, camera, lens }) => ({ path: photo.path, name: photo.name, extension,
      width: photo.width, height: photo.height, capturedAt: photo.capturedAt, camera, lens })));
    for (const burst of detected) {
      const best = bestFrame(burst, path => byPath.get(path)?.rank ?? null);
      const group: BurstGroup = { id: randomUUID(), frames: burst.frames.map(path => byPath.get(path)!), best: best ? byPath.get(best)! : null };
      for (const frame of group.frames) frame.burst = group;
    }
    this.state.photoCount = this.photos.length;
  }

  /** The frame a collapsed burst shows: its best frame, else a favorite, else the first, like the desktop grid. */
  private static cover(burst: BurstGroup): Photo {
    return burst.best ?? burst.frames.find(frame => frame.favorite) ?? burst.frames[0];
  }

  /** Recommended shots keep only the strongest qualifying frame of each burst, as the desktop's album does. */
  private static strongest(photo: Photo): boolean {
    const { burst, rank } = photo;
    if (!burst || !rank) return true;
    return !burst.frames.some((other, index) => {
      if (other === photo || !other.recommended || !other.rank) return false;
      const order = compareRanks(other.rank, rank);
      return order > 0 || (order === 0 && index < burst.frames.indexOf(photo));
    });
  }

  private static burstSummary(photo: Photo) {
    const burst = photo.burst;
    return burst ? { id: burst.id, size: burst.frames.length, best: burst.best === photo, cover: MobileSharing.cover(burst) === photo } : null;
  }

  private applyReview(review: ReviewUpdate) {
    const photo = this.photos.find(p => p.path === review.path);
    if (!photo) return;
    if (photo.revision !== review.revision || photo.rating !== review.rating || photo.favorite !== review.favorite) {
      this.libraryVersion++;
    }
    Object.assign(photo, { rating: review.rating, favorite: review.favorite, trashed: review.mark === "trash", revision: review.revision });
  }

  private async refreshReviews(generation: number) {
    const reviews = await this.readCall<ReviewUpdate[]>("mobile_reviews", {}).catch(() => []);
    if (generation !== this.generation || !Array.isArray(reviews)) return;
    for (const review of reviews) this.applyReview(review);
  }

  async start(options: MobileStart): Promise<MobileState> {
    this.stop();
    const generation = this.generation;
    if (this.serverClosing) {
      await this.serverClosing;
      if (generation !== this.generation) return this.snapshot();
      this.serverClosing = null;
    }
    if (!options || options.mode !== "lan") throw new Error("Only local Wi-Fi sharing is supported.");
    if (options.sessionMs !== undefined) this.setSessionLength(options.sessionMs);
    this.applyLibrary(this.desktopLibrary, this.libraryKey);
    if (!this.scan && !this.photos.length) throw new Error("Open a folder containing photos first.");
    const folders = Array.isArray(options.recentFolders) ? options.recentFolders.filter((p): p is string => typeof p === "string" && !!p.trim()).slice(0, 8) : [];
    this.libraries = [...new Set([...(this.libraryKey ? [this.libraryKey] : []), ...folders])]
      .map(path => ({ id: libraryIdentifier(path), name: basename(path) || path, path }));
    const loadNames = async () => {
      const catalog = await this.call<{ species: { code: string; chineseName?: string; commonName?: string }[] }>("bird_species_list", {});
      if (generation !== this.generation) return;
      this.names = Object.fromEntries((catalog.species ?? []).map(s => [s.code, s.chineseName ?? ""]));
      this.commonNames = Object.fromEntries((catalog.species ?? []).flatMap(s => s.commonName ? [[s.code, s.commonName]] : []));
    };
    this.names = {};
    this.commonNames = {};
    const namesReady = loadNames().catch(() => {});
    if (!this.scan) await namesReady;
    if (generation !== this.generation) return this.snapshot();
    this.state.mode = options.mode;
    const server = createServer({ maxHeaderSize: 8192 }, (req, res) => { void this.handle(req, res, generation); });
    this.server = server;
    server.requestTimeout = 15_000;
    server.headersTimeout = 10_000;
    server.keepAliveTimeout = 1000;
    server.maxConnections = 12;
    server.on("connection", (socket) => {
      this.sockets.add(socket);
      socket.setTimeout(15_000, () => socket.destroy());
      socket.once("close", () => this.sockets.delete(socket));
    });
    const envPort = process.env.STILL_PORT ? Number(process.env.STILL_PORT) : undefined;
    const targetPort = options.port ?? (typeof envPort === "number" && Number.isFinite(envPort) && envPort >= 0 ? envPort : this.defaultPort);
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => reject(error);
        server.once("error", onError);
        server.listen(targetPort, "0.0.0.0", () => {
          server.removeListener("error", onError);
          resolve();
        });
      });
      if (generation !== this.generation) { server.close(); return this.snapshot(); }
      server.on("error", () => { if (this.server === server) this.stop("Sharing stopped. Please try again."); });
      const bound = server.address();
      if (!bound || typeof bound === "string") throw new Error("Sharing could not start.");
      this.state.running = true;
      this.state.addresses = this.addresses(bound.port);
      this.renew();
      if (!this.state.addresses.length) throw new Error("Connect this computer to a private Wi-Fi or Ethernet network.");
      this.renewal = setInterval(() => {
        if (this.state.code && this.now() >= this.state.expiresAt) this.renew();
        if (this.token && this.now() >= this.tokenExpires) this.renew("The phone's access expired. Scan to pair again.");
      }, 1000);
      this.renewal.unref();
      return this.snapshot();
    } catch (error) {
      if (generation === this.generation) this.stop();
      if ((error as NodeJS.ErrnoException)?.code === "EADDRINUSE") {
        throw new Error(`Port ${targetPort} is already in use. Please check for another running instance.`);
      }
      throw error;
    }
  }

  /** Revokes the connected phone and shows a fresh invitation, so another phone can pair. */
  disconnect(): MobileState {
    return this.renew(this.token ? "Phone disconnected. Scan to pair a phone." : undefined);
  }

  renew(status = "Scan to pair. The invitation expires in five minutes."): MobileState {
    if (!this.state.running || !this.state.addresses.length) return this.snapshot();
    for (const socket of this.sockets) socket.destroy();
    this.token = ""; this.tokenExpires = 0; this.failures = 0;
    this.state.code = secret();
    this.state.expiresAt = this.now() + INVITATION_MS;
    this.state.paired = false;
    this.state.device = null;
    this.state.status = status;
    return this.snapshot();
  }

  stop(status = "Sharing is off. Phone access has been revoked."): MobileState {
    this.generation++;
    this.reader?.close(); this.reader = null;
    this.readCall = (command, args) => this.call(command, args);
    if (this.renewal) clearInterval(this.renewal);
    this.renewal = null;
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    const serverToClose = this.server;
    this.server = null;
    if (serverToClose) {
      this.serverClosing = new Promise<void>((resolve) => {
        serverToClose.close(() => resolve());
      });
    }
    this.token = ""; this.tokenExpires = 0;
    this.state = { ...this.state, photoCount: this.desktopPhotoCount, running: false, status, addresses: [], code: "", expiresAt: 0, paired: false, device: null };
    return this.snapshot();
  }

  private async handle(req: IncomingMessage, res: ServerResponse, generation: number) {
    const finish = (status: number, body: unknown = {}, contentType = "image/jpeg") => {
      if (res.destroyed) return;
      if (res.headersSent) { res.destroy(); return; }
      const image = Buffer.isBuffer(body);
      const bytes = image ? body : Buffer.from(JSON.stringify(body));
      res.writeHead(status, { "Content-Type": image ? contentType : "application/json", "Content-Length": bytes.length,
        "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", Connection: "close" });
      res.end(bytes);
    };
    if (!this.state.running || generation !== this.generation) { finish(503); return; }
    if (this.requests >= 12) { finish(429); return; }
    this.requests++;
    let deadline = setTimeout(() => req.destroy(), 15_000);
    deadline.unref();
    res.once("close", () => clearTimeout(deadline));
    try {
      if (!req.url?.startsWith("/") || req.url.startsWith("//")) { finish(400); return; }
      const url = new URL(req.url, "http://localhost");
      if (req.method === "POST" && url.pathname === "/v1/pair") {
        if (this.scan) { finish(503, { error: "The desktop is scanning photos. Try pairing again after the scan." }); return; }
        // One phone at a time: the desktop user disconnects it before another can pair.
        if (this.token && this.now() < this.tokenExpires) { finish(409, { error: "Another phone is connected to this computer." }); return; }
        if (!this.state.code || this.now() >= this.state.expiresAt || this.failures >= 5) { finish(403); return; }
        if (req.headers["transfer-encoding"] || Number(req.headers["content-length"] ?? 0) > 4096) { finish(400); return; }
        const chunks: Buffer[] = []; let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 4096) { finish(400); return; }
          chunks.push(Buffer.from(chunk));
        }
        // A new invitation may have replaced this one while the body was arriving.
        if (generation !== this.generation || !this.state.code || this.now() >= this.state.expiresAt) { finish(403); return; }
        let code: unknown, device: unknown;
        try { ({ code, device } = JSON.parse(Buffer.concat(chunks).toString("utf8")) ?? {}); } catch { finish(400); return; }
        if (typeof code !== "string" || !matches(code, this.state.code)) {
          if (++this.failures >= 5) { this.state.code = ""; this.state.status = "Too many pairing attempts. Generate a new invitation."; }
          finish(403); return;
        }
        const now = this.now();
        this.token = secret(); this.tokenExpires = now + this.state.sessionMs;
        const about = device && typeof device === "object" ? device as Record<string, unknown> : {};
        this.state.device = { name: deviceText(about.name), platform: deviceText(about.platform, 32),
          address: req.socket.remoteAddress?.replace(/^::ffff:/, "") ?? null, connectedAt: now, lastSeenAt: now, expiresAt: this.tokenExpires };
        this.state.code = ""; this.state.paired = true;
        this.state.status = "Phone connected. Stop sharing to revoke access.";
        finish(200, { token: this.token, name: hostname(), expiresAt: this.tokenExpires, ...this.capabilities() }); return;
      }
      if (!this.token || this.now() >= this.tokenExpires || !matches(req.headers.authorization ?? "", `Bearer ${this.token}`)) { finish(401); return; }
      if (this.state.device) this.state.device.lastSeenAt = this.now();
      if (req.method === "GET" && url.pathname === "/v1/libraries" && this.openLibrary) {
        finish(200, { libraries: this.libraries.map(({ id, name }) => ({ id, name })), currentId: this.libraryId }); return;
      }
      const selection = /^\/v1\/libraries\/([a-f0-9-]{36})\/select$/.exec(url.pathname);
      if (req.method === "POST" && selection && this.openLibrary) {
        const library = this.libraries.find(l => l.id === selection[1]);
        if (!library) { finish(404); return; }
        if (this.switching) { finish(409); return; }
        if (req.headers["transfer-encoding"] || Number(req.headers["content-length"] ?? 0) !== 0) { finish(400); return; }
        if (library.id === this.libraryId) { finish(200, this.capabilities()); return; }
        this.switching = true;
        const token = this.token;
        try {
          const reader = await this.openLibrary(library.path);
          if (generation !== this.generation || token !== this.token || this.now() >= this.tokenExpires || res.destroyed) {
            reader.close(); return;
          }
          const previous = this.reader;
          this.applyLibrary(reader.result, library.path, library.id);
          this.reader = reader;
          this.readCall = reader.call;
          previous?.close();
          finish(200, this.capabilities());
        } catch { finish(503, { error: "Folder unavailable. Reconnect its drive or share on the desktop." }); }
        finally { this.switching = false; }
        return;
      }
      const reviewMatch = /^\/v1\/photos\/([a-f0-9-]{36})\/review$/.exec(url.pathname);
      if (req.method === "POST" && reviewMatch) {
        const photo = this.photos.find(p => p.id === reviewMatch[1]);
        if (!photo) { finish(404); return; }
        const token = this.token;
        if (req.headers["transfer-encoding"] || Number(req.headers["content-length"] ?? 0) > 4096) { finish(400); return; }
        const chunks: Buffer[] = []; let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 4096) { finish(400); return; }
          chunks.push(Buffer.from(chunk));
        }
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!body || typeof body !== "object" || Array.isArray(body) ||
            Object.keys(body).some(key => !["revision", "rating", "favorite", "trashed"].includes(key)) ||
            typeof body.revision !== "string" || !/^(0|[a-f0-9]{32})$/.test(body.revision) ||
            (!("rating" in body) && !("favorite" in body) && !("trashed" in body)) ||
            ("rating" in body && (!Number.isInteger(body.rating) || body.rating < 0 || body.rating > 5)) ||
            ("trashed" in body && (typeof body.trashed !== "boolean" || "favorite" in body)) ||
            ("favorite" in body && typeof body.favorite !== "boolean")) { finish(400); return; }
        // Recheck authorization after streaming the request, before any write.
        if (generation !== this.generation || token !== this.token || this.now() >= this.tokenExpires) { finish(401); return; }
        let result: { conflict: boolean; current: ReviewUpdate };
        try { result = await this.readCall("patch_mobile_review", { path: photo.path, ...body }); }
        catch { finish(503); return; }
        if (generation !== this.generation) return;
        this.applyReview(result.current);
        if (!result.conflict) this.onReview(result.current);
        if (token !== this.token || this.now() >= this.tokenExpires) return;
        finish(result.conflict ? 409 : 200, { id: photo.id, rating: photo.rating, favorite: photo.favorite, trashed: photo.trashed, revision: photo.revision });
        return;
      }
      if (req.method !== "GET") { finish(405); return; }
      if (this.switching) { finish(409); return; }
      const version = this.snapshotVersion;
      if (url.pathname === "/v1/capabilities") { finish(200, this.capabilities()); return; }
      if (url.pathname === "/v1/photos" || url.pathname.endsWith("/details")) {
        const token = this.token;
        try { await this.refreshReviews(generation); } catch { finish(503); return; }
        if (generation !== this.generation || token !== this.token || this.now() >= this.tokenExpires) return;
      }
      if (url.pathname === "/v1/photos") {
        const offsets = url.searchParams.getAll("offset");
        const offset = Number(offsets[0] ?? "0");
        if (offsets.length > 1 || !/^\d+$/.test(offsets[0] ?? "0") || !Number.isSafeInteger(offset)) { finish(400); return; }
        const q = url.searchParams;
        for (const key of ["species", "favorite", "rating", "min_rating", "date", "version", "recommended", "recommended_delete", "bird", "burst", "collapse_bursts", "group_by", "photo_sort", "group_sort", "group_direction", "within_sort", "within_direction"]) {
          if (q.getAll(key).length > 1) { finish(400); return; }
        }
        for (const key of ["recommended", "recommended_delete", "collapse_bursts"]) {
          if (q.has(key) && !["true", "false"].includes(q.get(key)!)) { finish(400); return; }
        }
        if (q.has("group_by") && !["date", "species", "rating", "order", "family", "genus"].includes(q.get("group_by")!)) { finish(400); return; }
        for (const [key, values] of Object.entries({ photo_sort: ["date_asc", "date_desc"],
          group_sort: ["default", "rating", "date", "count", "taxonomy"], group_direction: ["asc", "desc"], within_sort: Object.keys(WITHIN_SORTS), within_direction: ["asc", "desc"],
          bird: ["none", "detected"] })) {
          if (q.has(key) && !values.includes(q.get(key)!)) { finish(400); return; }
        }
        if (q.has("burst") && !/^[a-f0-9-]{36}$/.test(q.get("burst")!)) { finish(400); return; }
        for (const key of ["rating", "min_rating"]) {
          if (q.has(key) && !/^[0-5]$/.test(q.get(key)!)) { finish(400); return; }
        }
        if (q.has("favorite") && !["true", "false"].includes(q.get("favorite")!)) { finish(400); return; }
        const date = q.get("date");
        if (date !== null && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date)) { finish(400); return; }
        if (q.has("version") && q.get("version") !== String(this.libraryVersion)) { finish(409); return; }
        const filtered = this.photos.filter(p =>
          (!q.has("species") || p.bird?.speciesCode === q.get("species")) &&
          (!q.has("favorite") || p.favorite === (q.get("favorite") === "true")) &&
          (!q.has("rating") || p.rating === Number(q.get("rating"))) &&
          (!q.has("min_rating") || p.rating >= Number(q.get("min_rating"))) &&
          (!date || p.capturedAt?.slice(0, 10) === date) &&
          (!q.has("recommended") || (q.get("recommended") === "true" ? p.recommended && MobileSharing.strongest(p) : !p.recommended)) &&
          (!q.has("recommended_delete") || (p.bird?.recommendedDelete === true) === (q.get("recommended_delete") === "true")) &&
          (!q.has("bird") || (q.get("bird") === "none" ? p.bird?.level === "noBird" : birdDetected(p.bird))) &&
          (!q.has("burst") || p.burst?.id === q.get("burst")) &&
          // One card per burst. A burst's own frames are never collapsed, and neither are
          // deletion suggestions: each frame is judged on its own, as in the desktop's album.
          (q.get("collapse_bursts") !== "true" || q.has("burst") || q.get("recommended_delete") === "true" || !p.burst || MobileSharing.cover(p.burst) === p));
        if (q.has("burst")) {
          // Best frame first; unmeasured frames follow in capture order.
          const order = new Map(filtered[0]?.burst?.frames.map((frame, index) => [frame, index]));
          filtered.sort((a, b) => (a.rank && b.rank ? compareRanks(b.rank, a.rank) : a.rank ? -1 : b.rank ? 1 : 0) || order.get(a)! - order.get(b)!);
        }
        // Order the complete snapshot before pagination, using the same rules as Electron.
        if (q.has("photo_sort")) {
          const direction = q.get("photo_sort") === "date_asc" ? "asc" : "desc";
          filtered.sort((a, b) => comparePhoto(a, b, direction, p => ({ time: captureTime(p), name: p.name })));
        }
        const groupBy = q.has("burst") ? null : q.get("group_by") as Exclude<PhotoGrouping, "none"> | null;
        let ordered = filtered;
        const groups = new Map<Photo, { id: string; label: string; total: number }>();
        if (groupBy) {
          const result = groupPhotos(filtered, {
            grouping: groupBy, groupSort: q.get("group_sort") as GroupSort | null ?? "default",
            groupDirection: q.get("group_direction") as Direction | null ?? "desc",
            withinSort: q.has("within_sort") ? WITHIN_SORTS[q.get("within_sort")!] : undefined,
            withinDirection: q.get("within_direction") as Direction | null ?? undefined,
            info: p => {
              const common = { qualityScore: p.bird?.qualityScore, focusScore: p.bird?.focusScore, time: captureTime(p), rating: p.rating, name: p.name };
              if (groupBy === "order" || groupBy === "family" || groupBy === "genus") {
                const placement = MobileSharing.placement(p.bird);
                const group = taxonGroup(placement, groupBy);
                // The phone reads Chinese; a genus without a Chinese name keeps its scientific name.
                const label = !placement || !group ? "未归类" : groupBy === "order" ? placement.order.zh : groupBy === "family" ? placement.family.zh
                  : placement.genus?.zh ?? group.key;
                return { key: group?.key ?? null, label, rank: group?.rank, ...common };
              }
              const key = groupBy === "date" ? captureDayKey(p) : groupBy === "rating" ? String(p.rating) : p.bird?.speciesCode || null;
              return { key, label: groupBy === "date" ? key ?? "未知拍摄日期" : groupBy === "rating" ? `${p.rating} 星` :
                key ? this.names[key] || p.bird?.label || key : "未识别鸟种", rank: groupBy === "species" ? taxonOf(key)?.rank : undefined, ...common };
            },
          });
          ordered = result.items;
          for (const { start, ...group } of result.sections) {
            for (const photo of ordered.slice(start, start + group.total)) groups.set(photo, group);
          }
        }
        const guide = this.guide ? this.readGuide() : null;
        const page = ordered.slice(offset, offset + 60).map(p => ({ id: p.id, name: p.name, width: p.width, height: p.height,
          rating: p.rating, favorite: p.favorite, trashed: p.trashed, revision: p.revision, recommended: p.recommended,
          recommendedDelete: p.bird?.recommendedDelete === true, burst: MobileSharing.burstSummary(p),
          ...(guide ? { guide: MobileSharing.guideStatus(p, guide) } : {}),
          ...(groupBy ? { group: groups.get(p) } : {}) }));
        finish(200, { photos: page, total: filtered.length, libraryId: this.libraryId, libraryVersion: this.libraryVersion,
          nextOffset: offset + page.length < filtered.length ? offset + page.length : null }); return;
      }
      if (this.guide && url.pathname === "/v1/field-guide") {
        // Names, dates and scores only: where the collection and its originals live stays on the desktop.
        const text = (value: unknown) => typeof value === "string" && value ? value : null;
        const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;
        const { species } = this.readGuide();
        const codes = new Set(species.map(item => item.code));
        const checklist = Object.keys(this.names);
        const level = fieldGuideLevel(species.length);
        finish(200, { limit: FIELD_GUIDE_LIMIT,
          // The phone names each level in its own language; the English title is its fallback.
          level: { index: level.index, title: level.title, progress: level.progress, next: level.next && { at: level.next.at, remaining: level.next.remaining } },
          checklist: checklist.length ? { total: checklist.length, collected: checklist.filter(code => codes.has(code)).length } : null,
          taxonomy: MobileSharing.guideTree(species, checklist, code => ({ chineseName: this.names[code] || null, label: this.commonNames[code] ?? code })),
          species: species.map(item => ({ key: item.key, code: text(item.code), label: text(item.label) ?? "",
            taxonomy: MobileSharing.taxonomy(placeBird({ level: "species", label: item.label, speciesCode: item.code, scientificName: item.scientificName })),
            chineseName: this.names[item.code ?? ""] || text(item.chineseName), scientificName: text(item.scientificName),
            firstCollectedAt: number(item.firstCollectedAt),
            photos: item.photos.map(photo => ({ id: photo.id, name: text(photo.name), collectedAt: number(photo.collectedAt), capturedAt: text(photo.capturedAt),
              width: number(photo.width), height: number(photo.height), qualityScore: number(photo.qualityScore), camera: text(photo.camera) })) })) });
        return;
      }
      const collected = this.guide && /^\/v1\/field-guide\/photos\/([a-f0-9-]{36})\/preview$/.exec(url.pathname);
      if (collected) {
        // Only a photo the field guide lists is read, and only its own picture, by an ID that names no path.
        const { reader, species } = this.readGuide();
        if (!reader || !species.some(item => item.photos.some(photo => photo.id === collected[1]))) { finish(404); return; }
        if (this.imageJobs >= 4) { finish(429); return; }
        this.imageJobs++;
        const token = this.token;
        try {
          const file = await open(join(reader.previewFolder(), `${collected[1]}.jpg`), "r").catch(() => null);
          if (!file) { finish(404); return; }
          let bytes: Buffer;
          try {
            const stat = await file.stat();
            if (!stat.isFile()) { finish(404); return; }
            if (stat.size > 16 * 1024 * 1024) { finish(413); return; }
            bytes = await file.readFile();
          } catch { finish(503); return; }
          finally { await file.close(); }
          if (generation !== this.generation || token !== this.token || this.now() >= this.tokenExpires || res.destroyed) return;
          finish(200, bytes);
        } finally { this.imageJobs--; }
        return;
      }
      const match = /^\/v1\/photos\/([a-f0-9-]{36})\/(thumbnail|preview|original|details)$/.exec(url.pathname);
      const photo = match && this.photos.find((item) => item.id === match[1]);
      if (!photo || !match) { finish(404); return; }
      if (match[2] === "details") {
        const token = this.token;
        let exif: Record<string, unknown>;
        try { exif = await this.readCall("photo_details", { path: photo.path }); }
        catch { exif = { metadataStatus: "unavailable" }; }
        if (generation !== this.generation || token !== this.token || this.now() >= this.tokenExpires) return;
        if (version !== this.snapshotVersion) { finish(409); return; }
        const safeExif = Object.fromEntries(["metadataStatus", "width", "height", "capturedAt", "camera", "lens", "iso", "shutter", "aperture", "focalLength", "exposureBias"].map(key => [key, exif[key] ?? null]));
        const b = photo.bird;
        const rank = photo.rank;
        const guide = this.guide ? this.readGuide() : null;
        const status = guide && MobileSharing.guideStatus(photo, guide);
        finish(200, { id: photo.id, libraryVersion: this.libraryVersion, revision: photo.revision, rating: photo.rating, favorite: photo.favorite, trashed: photo.trashed,
          recommended: photo.recommended, burst: MobileSharing.burstSummary(photo),
          recommendedDelete: b?.recommendedDelete === true,
          deleteReasons: b?.recommendedDelete === true && Array.isArray(b.deleteReasons) ? DELETE_REASONS.filter(reason => (b.deleteReasons as unknown[]).includes(reason)) : [],
          ...(guide ? { guide: status ? { status, key: guideKey(b), count: guide.counts.get(guideKey(b)!)?.count ?? 0, number: guide.counts.get(guideKey(b)!)?.number ?? null, limit: FIELD_GUIDE_LIMIT } : null } : {}),
          quality: rank ? { score: rank.score, focus: rank.focusScore, exposure: rank.exposureScore, subjectSize: rank.subjectSizeScore } : null,
          exif: safeExif, gps: { status: exif.metadataStatus === "unavailable" ? "unavailable" : typeof exif.latitude === "number" && typeof exif.longitude === "number" ? "read" : "missing",
            latitude: exif.latitude ?? null, longitude: exif.longitude ?? null },
          bird: b ? { label: b.label, level: typeof b.level === "string" ? b.level : null, chineseName: this.names[b.speciesCode ?? ""] || MobileSharing.groupName(b),
            scientificName: b.scientificName, speciesCode: b.speciesCode, confidence: b.confidence,
            taxonomy: MobileSharing.taxonomy(MobileSharing.placement(b)),
            source: b.manual ? "manually_labeled" : "model_suggested",
            candidates: (b.candidates ?? []).map(c => ({ code: c.code, label: c.label, scientificName: c.scientificName, probability: c.probability, chineseName: this.names[c.code] || null })),
            box: b.birdBox ?? null, coordinateSpace: "upright_normalized" } : null });
        return;
      }
      if (this.imageJobs >= 4) { finish(429); return; }
      this.imageJobs++;
      const token = this.token;
      try {
        if (match[2] === "original") {
          // Keep short limits on ordinary requests; RAW transfers can take minutes.
          // requestTimeout limits incoming request bodies, not this GET response.
          clearTimeout(deadline);
          deadline = setTimeout(() => res.destroy(), 10 * 60_000);
          deadline.unref();
          res.setTimeout(60_000);
          const file = await open(photo.path, "r").catch((error: NodeJS.ErrnoException) => {
            finish(error.code === "ENOENT" || error.code === "ENOTDIR" ? 404 : 503);
            return null;
          });
          if (!file) return;
          try {
            const stat = await file.stat();
            if (!stat.isFile()) { finish(404); return; }
            if (stat.size > 128 * 1024 * 1024) { finish(413); return; }
            if (generation !== this.generation || token !== this.token || this.now() >= this.tokenExpires || res.destroyed) return;
            if (version !== this.snapshotVersion) { finish(409); return; }
            res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": stat.size,
              "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", Connection: "close" });
            const valid = () => generation === this.generation && token === this.token && this.now() < this.tokenExpires && version === this.snapshotVersion;
            // pipeline applies socket backpressure and stops reads on disconnect.
            // Bound reads to the stat size even if the file grows during transfer.
            await pipeline(async function* () {
              let offset = 0;
              while (offset < stat.size) {
                if (!valid() || res.destroyed) throw new Error("Original transfer invalidated");
                const bytes = Buffer.allocUnsafe(Math.min(64 * 1024, stat.size - offset));
                const { bytesRead } = await file.read(bytes, 0, bytes.length, offset);
                if (!bytesRead) throw new Error("Incomplete original");
                if (!valid() || res.destroyed) throw new Error("Original transfer invalidated");
                offset += bytesRead;
                yield bytes.subarray(0, bytesRead);
              }
            }, res);
          } catch {
            // Once bytes have started, terminate the incomplete response instead
            // of appending JSON or attempting a second set of response headers.
            if (res.headersSent) res.destroy();
            else finish(503);
          } finally { await file.close(); }
          return;
        }
        const image = await this.readCall<{ jpegBase64: string }>(match[2] === "preview" ? "photo_preview" : "photo_thumbnail", { path: photo.path });
        if (generation !== this.generation || token !== this.token || this.now() >= this.tokenExpires || res.destroyed) return;
        if (version !== this.snapshotVersion) { finish(409); return; }
        if (image.jpegBase64.length > 22_369_624) { finish(413); return; }
        const bytes = Buffer.from(image.jpegBase64, "base64");
        if (bytes.length > 16 * 1024 * 1024) { finish(413); return; }
        finish(200, bytes);
      } finally { this.imageJobs--; }
    } catch { finish(400); }
    finally { this.requests--; }
  }
}
