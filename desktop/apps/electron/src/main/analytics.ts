import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { UsageEvent, UsageFeature, UsageOutcome } from "../shared/ipc";

/** Optional, opt-in usage statistics. */
export const DEFAULT_NAMESPACE = "com.myapp";

const MAX_SIGNALS = 100;
const BATCH = 50;
const FLUSH_MS = 15_000;
const MAX_AGE_MS = 86_400_000;

export type AnalyticsConfig = {
  appID: string;
  endpoint: string;
  testMode: boolean;
};

/** Only a valid UUID and namespace enable the fixed endpoint. */
export function analyticsConfig(appID: string | undefined, namespace: string | undefined, testMode: boolean): AnalyticsConfig | null {
  if (!appID || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(appID)) return null;
  if (/^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(appID)) return null;
  if (!namespace || namespace === "." || namespace === ".." || !/^[A-Za-z0-9._-]+$/.test(namespace)) return null;
  return { appID: appID.toUpperCase(), endpoint: `https://nom.telemetrydeck.com/v2/namespace/${namespace}/`, testMode };
}

export function countBucket(count: number): string {
  if (count <= 0) return "0";
  if (count === 1) return "1";
  if (count <= 10) return "2-10";
  if (count <= 100) return "11-100";
  if (count <= 1000) return "101-1000";
  return "1001+";
}

export function durationBucket(seconds: number): string {
  if (seconds < 1) return "under-1s";
  if (seconds < 10) return "1-10s";
  if (seconds < 60) return "10-60s";
  if (seconds < 300) return "1-5m";
  return "5m+";
}

const OUTCOMES: readonly UsageOutcome[] = ["completed", "cancelled", "failed"];
const FEATURES: readonly UsageFeature[] = [
  "birdAlbums", "dateAlbums", "ratingAlbums", "favorite", "rating", "compare", "export", "organize", "trash", "share", "edit",
];

/** The signal type and payload for an event, or null for anything malformed from the window. */
export function describe(event: unknown): { type: string; payload: Record<string, string> } | null {
  if (!event || typeof event !== "object") return null;
  const value = event as Record<string, unknown>;
  const outcome = OUTCOMES.includes(value.outcome as UsageOutcome) ? (value.outcome as string) : null;
  const number = (key: string) => (typeof value[key] === "number" && Number.isFinite(value[key]) ? (value[key] as number) : null);
  switch (value.name) {
    case "sessionStarted":
      return { type: "Still.Session.started", payload: {} };
    case "libraryStarted":
      return { type: "Still.Library.started", payload: {} };
    case "identificationStarted":
      return { type: "Still.Identification.started", payload: {} };
    case "checksStarted":
      return { type: "Still.Checks.started", payload: {} };
    case "libraryFinished":
    case "checksFinished": {
      const count = number("count");
      const seconds = number("seconds");
      if (!outcome || count === null || seconds === null) return null;
      return {
        type: value.name === "libraryFinished" ? "Still.Library.finished" : "Still.Checks.finished",
        payload: { "Still.outcome": outcome, "Still.count": countBucket(count), "Still.duration": durationBucket(seconds) },
      };
    }
    case "identificationFinished": {
      const succeeded = number("succeeded");
      const failed = number("failed");
      const seconds = number("seconds");
      if (!outcome || succeeded === null || failed === null || seconds === null) return null;
      return {
        type: "Still.Identification.finished",
        payload: {
          "Still.outcome": outcome,
          "Still.succeeded": countBucket(succeeded),
          "Still.failed": countBucket(failed),
          "Still.duration": durationBucket(seconds),
        },
      };
    }
    case "feature":
      return FEATURES.includes(value.feature as UsageFeature)
        ? { type: "Still.Feature.used", payload: { "Still.feature": value.feature as string } }
        : null;
    default:
      return null;
  }
}

type Signal = {
  appID: string;
  clientUser: string;
  sessionID: string;
  type: string;
  isTestMode: boolean;
  payload: Record<string, string>;
  created: number;
  attempts: number;
};

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ status: number }>;

export class UsageAnalytics {
  private pending: Signal[] = [];
  private sessionID = randomUUID();
  private timer: ReturnType<typeof setInterval> | null = null;
  private inFlight: AbortController | null = null;
  private suspended = false;
  private started = false;
  private sharing = false;
  private generation = 0;

  constructor(
    private readonly config: AnalyticsConfig | null,
    private readonly identityFile: string,
    private readonly appVersion: string,
    private readonly platform: string,
    private readonly send: Fetch | null,
    private readonly preferenceFile = `${identityFile}.preferences.json`,
  ) {
    try {
      this.sharing = JSON.parse(readFileSync(preferenceFile, "utf8")).enabled === true;
    } catch {
      this.sharing = false;
    }
  }

  get enabled(): boolean {
    return this.sharing;
  }

  setEnabled(enabled: boolean) {
    // Stop immediately even if saving the opt-out fails; report that failure to the UI.
    if (!enabled) {
      this.sharing = false;
      this.stop();
    }
    mkdirSync(dirname(this.preferenceFile), { recursive: true });
    const temporary = `${this.preferenceFile}.tmp`;
    writeFileSync(temporary, JSON.stringify({ enabled }));
    renameSync(temporary, this.preferenceFile);
    this.sharing = enabled;
    if (enabled) this.start();
  }

  get configured(): boolean {
    return this.config !== null;
  }

  get queued(): number {
    return this.pending.length;
  }

  start() {
    if (!this.config || !this.sharing || this.started || this.suspended) return;
    this.started = true;
    this.track({ name: "sessionStarted" } as unknown as UsageEvent);
    void this.flush();
    this.timer = setInterval(() => void this.flush(), FLUSH_MS);
    this.timer.unref?.();
  }

  track(event: UsageEvent | unknown) {
    if (!this.config || !this.sharing || this.suspended) return;
    const described = describe(event);
    if (!described) return;
    const hash = createHash("sha256").update(this.config.appID + this.installationID()).digest("hex");
    this.pending.push({
      appID: this.config.appID,
      clientUser: hash,
      sessionID: this.sessionID,
      type: described.type,
      isTestMode: this.config.testMode,
      payload: {
        ...described.payload,
        "Still.appVersion": this.appVersion,
        "Still.appBuild": this.appVersion,
        "Still.platform": this.platform,
      },
      created: Date.now(),
      attempts: 0,
    });
    if (this.pending.length > MAX_SIGNALS) this.pending.splice(0, this.pending.length - MAX_SIGNALS);
  }

  async flush(): Promise<void> {
    if (!this.config || !this.sharing || this.suspended || this.inFlight || !this.send) return;
    const now = Date.now();
    this.pending = this.pending.filter((signal) => now - signal.created <= MAX_AGE_MS);
    if (this.pending.length === 0) return;
    const batch = this.pending.splice(0, BATCH);
    const generation = this.generation;
    const controller = new AbortController();
    this.inFlight = controller;
    const timeout = setTimeout(() => controller.abort(), 15_000);
    let retry = false;
    try {
      const body = JSON.stringify(batch.map(({ created: _created, attempts: _attempts, ...signal }) => signal));
      const response = await this.send(this.config.endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body,
        signal: controller.signal,
      });
      retry = response.status === 408 || response.status === 429 || response.status >= 500;
    } catch {
      retry = !controller.signal.aborted || !this.suspended;
    } finally {
      clearTimeout(timeout);
      if (this.inFlight === controller) this.inFlight = null;
    }
    if (retry && this.sharing && !this.suspended && generation === this.generation) {
      const retried = batch.filter((signal) => (signal.attempts += 1) < 3);
      this.pending = [...retried, ...this.pending].slice(-MAX_SIGNALS);
    }
  }

  /** Stop collecting and discard queued signals. */
  suspend() {
    this.suspended = true;
    this.stop();
  }

  private stop() {
    this.generation += 1;
    this.started = false;
    this.sessionID = randomUUID();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.inFlight?.abort();
    this.inFlight = null;
    this.pending = [];
  }

  private installationID(): string {
    try {
      const saved = readFileSync(this.identityFile, "utf8").trim();
      if (/^[0-9a-f-]{36}$/i.test(saved)) return saved;
    } catch {
      // First run.
    }
    const created = randomUUID();
    try {
      mkdirSync(dirname(this.identityFile), { recursive: true });
      writeFileSync(this.identityFile, created);
    } catch {
      // A read-only profile still counts this session.
    }
    return created;
  }
}
