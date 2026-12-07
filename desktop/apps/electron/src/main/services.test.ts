import { describe, expect, it, vi } from "vitest";
import { analyticsConfig, countBucket, describe as describeEvent, durationBucket, UsageAnalytics } from "./analytics";
import { formatAddress } from "./geocode";
import { parseRange } from "./media";
import { parseSmbAddress, uncPath } from "./smb";

describe("usage statistics", () => {
  it("accepts only a real project ID and a plain namespace", () => {
    expect(analyticsConfig("11111111-1111-4111-8111-111111111111", "com.myapp", false)?.endpoint).toBe(
      "https://nom.telemetrydeck.com/v2/namespace/com.myapp/",
    );
    expect(analyticsConfig("00000000-0000-0000-0000-000000000000", "com.myapp", false)).toBeNull();
    expect(analyticsConfig("11111111-1111-4111-8111-111111111111", "../x", false)).toBeNull();
    expect(analyticsConfig(undefined, "com.myapp", false)).toBeNull();
  });

  it("buckets counts and durations like the Mac app", () => {
    expect([0, 1, 2, 10, 11, 100, 101, 1000, 1001].map(countBucket)).toEqual([
      "0", "1", "2-10", "2-10", "11-100", "11-100", "101-1000", "101-1000", "1001+",
    ]);
    expect([0.5, 1, 59, 60, 299, 300].map(durationBucket)).toEqual(["under-1s", "1-10s", "10-60s", "1-5m", "1-5m", "5m+"]);
  });

  it("drops events the window sends with anything but the known fields", () => {
    expect(describeEvent({ name: "feature", feature: "compare" })).toEqual({ type: "Still.Feature.used", payload: { "Still.feature": "compare" } });
    expect(describeEvent({ name: "feature", feature: "/Users/me/secret.jpg" })).toBeNull();
    expect(describeEvent({ name: "libraryFinished", outcome: "completed", count: 1234, seconds: 2, path: "/x" })).toEqual({
      type: "Still.Library.finished",
      payload: { "Still.outcome": "completed", "Still.count": "1001+", "Still.duration": "1-10s" },
    });
    expect(describeEvent({ name: "whatever" })).toBeNull();
  });

  it("sends batches with a hashed installation and retries temporary failures three times", async () => {
    const dir = await import("node:fs").then((fs) => fs.mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "still-analytics-")));
    const send = vi.fn().mockResolvedValue({ status: 503 });
    const config = analyticsConfig("11111111-1111-4111-8111-111111111111", "com.myapp", true);
    (await import("node:fs")).writeFileSync(`${dir}/id.preferences.json`, JSON.stringify({ enabled: true }));
    const analytics = new UsageAnalytics(config, `${dir}/id`, "0.1.0", "macOS", send);
    analytics.track({ name: "feature", feature: "rating" });
    expect(analytics.queued).toBe(1);
    await analytics.flush();
    const body = JSON.parse(send.mock.calls[0][1].body);
    expect(body[0]).toMatchObject({ type: "Still.Feature.used", isTestMode: true, payload: { "Still.platform": "macOS" } });
    expect(body[0].clientUser).toMatch(/^[0-9a-f]{64}$/);
    expect(body[0]).not.toHaveProperty("attempts");
    await analytics.flush();
    await analytics.flush();
    expect(send).toHaveBeenCalledTimes(3);
    expect(analytics.queued).toBe(0);
    analytics.track({ name: "feature", feature: "rating" });
    analytics.suspend();
    expect(analytics.queued).toBe(0);
  });
});

describe("SMB addresses", () => {
  it("reads smb URLs, bare server paths, and UNC paths", () => {
    expect(parseSmbAddress("smb://nas.local/photos/Birds 2024")).toMatchObject({ host: "nas.local", share: "photos", folder: ["Birds 2024"] });
    expect(parseSmbAddress("nas.local/photos")?.url).toBe("smb://nas.local/photos");
    expect(parseSmbAddress("\\\\nas\\photos\\Birds")).toMatchObject({ host: "nas", share: "photos", folder: ["Birds"] });
    expect(uncPath(parseSmbAddress("smb://nas/photos/Birds")!)).toBe("\\\\nas\\photos\\Birds");
  });

  it("refuses addresses without a share, with credentials, or another scheme", () => {
    for (const address of ["", "smb://nas.local", "smb://me:pw@nas/photos", "https://nas/photos", "smb://nas/../etc"]) {
      expect(parseSmbAddress(address)).toBeNull();
    }
  });
});

describe("video ranges", () => {
  it("serves the requested bytes for seeking", () => {
    expect(parseRange("bytes=0-", 100)).toEqual({ start: 0, end: 99 });
    expect(parseRange("bytes=10-19", 100)).toEqual({ start: 10, end: 19 });
    expect(parseRange("bytes=-10", 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange("bytes=90-500", 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange("bytes=200-", 100)).toBeNull();
    expect(parseRange(null, 100)).toBeNull();
  });
});

describe("addresses", () => {
  it("names the place, then the area, city, and country", () => {
    expect(
      formatAddress({
        address: { nature_reserve: "Sungei Buloh Wetland Reserve", road: "Neo Tiew Crescent", city: "Singapore", country: "Singapore" },
      }),
    ).toBe("Sungei Buloh Wetland Reserve, Neo Tiew Crescent, Singapore");
    expect(formatAddress({ display_name: "Somewhere" })).toBe("Somewhere");
    expect(formatAddress(null)).toBeNull();
  });
});
