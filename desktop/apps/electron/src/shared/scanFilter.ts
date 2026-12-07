import type { ScanTimeField, ScanTimeFilter } from "./ipc";

/**
 * Building and checking the time filter of a scan (`ScanTimeFilter` in `ipc.ts`).
 * Days are calendar days in this computer's time zone, like the window's date filter.
 */

/** A folder on disk can be narrowed by any of its dates. */
export const FOLDER_SCAN_FIELDS: readonly ScanTimeField[] = ["captured", "created", "modified"];
/**
 * Photos keeps the date an item was taken and the date it last changed in Photos.
 * It has no date for when a file was created on disk.
 */
export const PHOTOS_SCAN_FIELDS: readonly ScanTimeField[] = ["captured", "modified"];

/** Fixed English text from the main process; the window translates it. */
export const PHOTOS_NO_CREATED_DATE = "Photos keeps no separate file creation date. Filter by capture date or modification date.";

const FIELDS: readonly string[] = ["created", "modified", "captured"];

function parts(day: string): [number, number, number] | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return null;
  const [year, month, date] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const parsed = new Date(year, month - 1, date);
  // Years below 100 are read as 19xx, and a day like 31 February rolls into March.
  return parsed.getFullYear() === year && parsed.getMonth() === month - 1 && parsed.getDate() === date ? [year, month, date] : null;
}

/** True for a real calendar day written `YYYY-MM-DD`. */
export function isScanDay(day: unknown): day is string {
  return typeof day === "string" && parts(day) !== null;
}

/** The instant `day` starts in this time zone, or the day `after` it does. */
function dayStart(day: string, after = 0): number {
  const [year, month, date] = parts(day)!;
  // Local midnight of the next calendar day, so a 23- or 25-hour day is still one day.
  return new Date(year, month - 1, date + after).getTime();
}

/** `YYYY-MM-DD` for a moment, in this time zone. */
export function scanDay(time: number): string {
  const date = new Date(time);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The last `count` days, today included, as the first and last day. */
export function recentDays(count: number, now = Date.now()): { from: string; to: string } {
  const today = new Date(now);
  const first = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (count - 1));
  return { from: scanDay(first.getTime()), to: scanDay(now) };
}

/**
 * The filter for photos dated from `from` through `to`. Either day may be left
 * out; days entered backwards are swapped. Null when neither is a real day,
 * which means no filter.
 */
export function scanTimeFilter(field: ScanTimeField, from?: string | null, to?: string | null): ScanTimeFilter | null {
  let first = isScanDay(from) ? from : null;
  let last = isScanDay(to) ? to : null;
  if (!first && !last) return null;
  if (first && last && first > last) [first, last] = [last, first];
  return {
    field,
    ...(first ? { from: first, fromUnixMs: dayStart(first) } : {}),
    ...(last ? { to: last, toExclusiveUnixMs: dayStart(last, 1) } : {}),
  };
}

/**
 * A filter that arrived over IPC. Null when it is absent or names no day; an
 * error when it can't be applied as written, so a scan is never narrowed by
 * something other than what the window showed.
 */
export function readScanTimeFilter(value: unknown): ScanTimeFilter | null {
  if (value === undefined || value === null) return null;
  const invalid = () => new Error("The scan's time filter is not valid.");
  if (typeof value !== "object") throw invalid();
  const { field, from, to, fromUnixMs, toExclusiveUnixMs } = value as Record<string, unknown>;
  if (typeof field !== "string" || !FIELDS.includes(field)) throw invalid();
  const day = (text: unknown) => {
    if (text === undefined || text === null) return undefined;
    if (!isScanDay(text)) throw invalid();
    return text;
  };
  const instant = (time: unknown) => {
    if (time === undefined || time === null) return undefined;
    if (typeof time !== "number" || !Number.isSafeInteger(time)) throw invalid();
    return time;
  };
  const filter: ScanTimeFilter = { field: field as ScanTimeField };
  const [first, last, start, end] = [day(from), day(to), instant(fromUnixMs), instant(toExclusiveUnixMs)];
  // A day without its instant can't be compared with a file's or an item's date.
  if ((first !== undefined && start === undefined) || (last !== undefined && end === undefined)) throw invalid();
  if (start !== undefined && end !== undefined && start >= end) throw invalid();
  if (start === undefined && end === undefined) return null;
  if (first !== undefined) filter.from = first;
  if (last !== undefined) filter.to = last;
  if (start !== undefined) filter.fromUnixMs = start;
  if (end !== undefined) filter.toExclusiveUnixMs = end;
  return filter;
}
