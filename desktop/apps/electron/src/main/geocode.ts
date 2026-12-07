import type { Language } from "../shared/ipc";

/**
 * Address lookup for the inspector's capture location. The Mac app asks Apple's
 * online geocoder; this window asks OpenStreetMap's Nominatim service. Only the
 * coordinates (rounded to about 10 m) and the interface language are sent.
 * Results are cached for the session and requests are spaced a second apart,
 * as Nominatim's usage policy asks.
 */

const cache = new Map<string, Promise<string | null>>();
let last = 0;

type Fetch = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export function addressKey(latitude: number, longitude: number, language: Language): string {
  return `${latitude.toFixed(4)},${longitude.toFixed(4)},${language}`;
}

export function formatAddress(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const value = body as { display_name?: unknown; address?: Record<string, unknown> };
  const address = value.address;
  if (address && typeof address === "object") {
    const pick = (...keys: string[]) => keys.map((key) => address[key]).find((part): part is string => typeof part === "string" && part.length > 0);
    const parts = [
      pick("nature_reserve", "park", "leisure", "tourism", "attraction"),
      pick("road", "pedestrian", "footway"),
      pick("suburb", "neighbourhood", "quarter", "village", "town"),
      pick("city", "municipality", "county", "state_district"),
      pick("state", "region"),
      pick("country"),
    ].filter((part, index, all): part is string => Boolean(part) && all.indexOf(part) === index);
    if (parts.length > 0) return parts.join(", ");
  }
  return typeof value.display_name === "string" && value.display_name ? value.display_name : null;
}

export function lookupAddress(latitude: number, longitude: number, language: Language, send: Fetch, userAgent: string): Promise<string | null> {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
    return Promise.resolve(null);
  }
  const key = addressKey(latitude, longitude, language);
  const cached = cache.get(key);
  if (cached) return cached;
  const request = (async () => {
    const wait = last + 1100 - Date.now();
    last = Math.max(Date.now(), last + 1100);
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    const url = new URL("https://nominatim.openstreetmap.org/reverse");
    url.searchParams.set("format", "jsonv2");
    url.searchParams.set("lat", latitude.toFixed(4));
    url.searchParams.set("lon", longitude.toFixed(4));
    url.searchParams.set("zoom", "16");
    url.searchParams.set("accept-language", language === "zh-Hans" ? "zh-CN,zh,en" : "en");
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
      const response = await send(url.toString(), { headers: { "User-Agent": userAgent }, signal: controller.signal });
      if (!response.ok) throw new Error(`The address service answered ${response.status}.`);
      return formatAddress(await response.json());
    } finally {
      clearTimeout(timeout);
    }
  })();
  // A failed lookup can be retried; a found or missing address is remembered.
  request.catch(() => cache.delete(key));
  cache.set(key, request);
  return request;
}
