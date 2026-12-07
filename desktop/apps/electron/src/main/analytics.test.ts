import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { analyticsConfig, DEFAULT_NAMESPACE, UsageAnalytics } from "./analytics";

describe("usage statistics choice", () => {
  const instances: UsageAnalytics[] = [];
  const directories: string[] = [];
  const config = analyticsConfig("11111111-1111-4111-8111-111111111111", DEFAULT_NAMESPACE, true);
  const directory = () => {
    const path = mkdtempSync(join(tmpdir(), "still-consent-"));
    directories.push(path);
    return path;
  };
  const create = (path: string, send = vi.fn().mockResolvedValue({ status: 200 })) => {
    const instance = new UsageAnalytics(config, join(path, "id"), "0.1.0", "macOS", send);
    instances.push(instance);
    return instance;
  };
  afterEach(() => {
    instances.splice(0).forEach((instance) => instance.suspend());
    directories.splice(0).forEach((path) => rmSync(path, { recursive: true, force: true }));
    vi.useRealTimers();
  });

  it("defaults off, persists both choices, and suppresses startup, events and flushes after restarting opted out", async () => {
    const path = directory();
    const first = create(path);
    expect(first.enabled).toBe(false);
    first.track({ name: "sessionStarted" });
    expect(first.queued).toBe(0);
    first.setEnabled(true);
    first.track({ name: "feature", feature: "rating" });
    first.setEnabled(false);
    expect(first.queued).toBe(0);
    const send = vi.fn().mockResolvedValue({ status: 200 });
    const restarted = create(path, send);
    expect(restarted.enabled).toBe(false);
    restarted.start();
    restarted.track({ name: "feature", feature: "share" });
    await restarted.flush();
    expect(restarted.queued).toBe(0);
    expect(send).not.toHaveBeenCalled();
    restarted.setEnabled(true);
    await Promise.resolve();
    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(send.mock.calls[0][1].body).map((event: { type: string }) => event.type)).toEqual(["Still.Session.started"]);
    expect(create(path).enabled).toBe(true);
  });

  it("cancels requests and timers, clears queued events, and never retries an old batch after re-enabling", async () => {
    vi.useFakeTimers();
    let finish!: (response: { status: number }) => void;
    const send = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValue({ status: 200 });
    const path = directory();
    writeFileSync(join(path, "id.preferences.json"), JSON.stringify({ enabled: true }));
    const analytics = create(path, send);
    analytics.track({ name: "feature", feature: "rating" });
    const flushing = analytics.flush();
    const signal = send.mock.calls[0][1].signal as AbortSignal;
    analytics.track({ name: "feature", feature: "share" });
    analytics.setEnabled(false);
    expect(signal.aborted).toBe(true);
    expect(analytics.queued).toBe(0);
    analytics.track({ name: "sessionStarted" });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(send).toHaveBeenCalledTimes(1);
    analytics.setEnabled(true);
    finish({ status: 503 });
    await flushing;
    await analytics.flush();
    expect(analytics.queued).toBe(0);
    expect(send).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("cannot restart reporting after suspension", () => {
    const send = vi.fn();
    const analytics = create(directory(), send);
    analytics.suspend();
    analytics.setEnabled(false);
    analytics.setEnabled(true);
    analytics.track({ name: "feature", feature: "rating" });
    expect(analytics.queued).toBe(0);
    expect(send).not.toHaveBeenCalled();
  });

  it("fails closed on corrupt preferences and reports write errors while stopping this session", () => {
    const path = directory();
    writeFileSync(join(path, "id.preferences.json"), "broken");
    expect(create(path).enabled).toBe(false);
    const analytics = create(path);
    analytics.setEnabled(true);
    analytics.track({ name: "feature", feature: "rating" });
    // Make the parent a file, so saving fails even when tests run as root.
    rmSync(path, { recursive: true });
    writeFileSync(path, "not a directory");
    expect(() => analytics.setEnabled(false)).toThrow();
    expect(analytics.enabled).toBe(false);
    expect(analytics.queued).toBe(0);
  });
});
