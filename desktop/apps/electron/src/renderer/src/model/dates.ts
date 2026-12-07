import { captureTime } from "../../../shared/photoOrder";

/**
 * Photo dates: the capture date, or the file's modification date when no
 * capture date is recorded. Days use this computer's time zone, as on the Mac.
 */

export type DateRange = {
  /** First day included, `YYYY-MM-DD`. */
  from: string | null;
  /** Last day included, `YYYY-MM-DD`. */
  to: string | null;
};

export type DatedFile = { modifiedUnixMs: number; capturedAt?: string | null };

export function photoTime(file: DatedFile): number {
  return captureTime(file) ?? 0;
}

/** `YYYY-MM-DD` in the local time zone, which sorts the same way as the dates. */
export function dayKey(time: number): string {
  const date = new Date(time);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function photoDay(file: DatedFile): string {
  return dayKey(photoTime(file));
}

export function isValidDay(day: string | null | undefined): day is string {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const [year, month, date] = day.split("-").map(Number);
  const parsed = new Date(year, month - 1, date);
  return parsed.getFullYear() === year && parsed.getMonth() === month - 1 && parsed.getDate() === date;
}

/** A range whose ends are swapped when entered backwards. Invalid ends are dropped. */
export function normalizedRange(range: DateRange): DateRange | null {
  let from = isValidDay(range.from) ? range.from : null;
  let to = isValidDay(range.to) ? range.to : null;
  if (!from && !to) return null;
  if (from && to && from > to) [from, to] = [to, from];
  return { from, to };
}

export function inRange(day: string, range: DateRange | null | undefined): boolean {
  if (!range) return true;
  if (range.from && day < range.from) return false;
  if (range.to && day > range.to) return false;
  return true;
}

export type DayCount = { day: string; count: number };

/** Days with photos, newest first. */
export function dayCounts(files: Iterable<DatedFile>): DayCount[] {
  const counts = new Map<string, number>();
  for (const file of files) {
    const day = photoDay(file);
    counts.set(day, (counts.get(day) ?? 0) + 1);
  }
  return [...counts.entries()].map(([day, count]) => ({ day, count })).sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
}

/** A day as the interface shows it, such as "1 May 2024" or "2024年5月1日". */
export function dayLabel(day: string, locale: string): string {
  if (!isValidDay(day)) return day;
  const [year, month, date] = day.split("-").map(Number);
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(year, month - 1, date));
}

export function rangeLabel(range: DateRange, locale: string): string {
  if (range.from && range.to) return range.from === range.to ? dayLabel(range.from, locale) : `${dayLabel(range.from, locale)} – ${dayLabel(range.to, locale)}`;
  if (range.from) return `≥ ${dayLabel(range.from, locale)}`;
  if (range.to) return `≤ ${dayLabel(range.to, locale)}`;
  return "";
}
