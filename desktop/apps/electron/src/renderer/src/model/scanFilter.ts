import { t } from "@/lib/i18n";
import type { ScanTimeField, ScanTimeFilter } from "../../../shared/ipc";
import { isScanDay, scanTimeFilter } from "../../../shared/scanFilter";

export type { ScanTimeField, ScanTimeFilter };

/** Where the photos being scanned are kept, which decides the dates they can be narrowed by. */
export type ScanSource = "photos" | null | undefined;

/** A time filter as it is being entered. Nothing is narrowed until `enabled` and a real day. */
export type ScanFilterDraft = { enabled: boolean; field: ScanTimeField; from: string; to: string };

/** The draft to start from: the filter in use, or switched off with the first date offered. */
export function scanFilterDraft(filter: ScanTimeFilter | null | undefined, fields: readonly ScanTimeField[]): ScanFilterDraft {
  if (filter && fields.includes(filter.field)) return { enabled: true, field: filter.field, from: filter.from ?? "", to: filter.to ?? "" };
  return { enabled: false, field: fields[0], from: "", to: "" };
}

/** The filter a draft asks for, or null when it is switched off. */
export function draftFilter(draft: ScanFilterDraft): ScanTimeFilter | null {
  return draft.enabled ? scanTimeFilter(draft.field, draft.from, draft.to) : null;
}

/** Switched on with no day chosen yet: there is nothing to scan by. */
export function draftIncomplete(draft: ScanFilterDraft): boolean {
  return draft.enabled && !isScanDay(draft.from) && !isScanDay(draft.to);
}

export function scanFieldLabel(field: ScanTimeField, source?: ScanSource): string {
  if (field === "captured") return t("Capture date");
  if (field === "created") return t("File creation date");
  // In Photos this is the date the item last changed there, not a file's date.
  return source === "photos" ? t("Modification date") : t("File modification date");
}

/** What narrowing by this date means, and what it leaves out. */
export function scanFieldHint(field: ScanTimeField, source?: ScanSource): string {
  if (source === "photos") {
    return field === "modified"
      ? t("The date an item last changed in Photos. Editing it, marking it a favorite, or changing its details all count, so this is not a file's modification date.")
      : t("Photos finds these items itself, so the rest of the library is not read.");
  }
  if (field === "captured") return t("Each photo's header is read to find when it was taken. Videos and photos with no capture date are left out.");
  if (field === "created") return t("Files created outside these dates are not opened. On a disk that keeps no creation time, nothing matches.");
  return t("Files modified outside these dates are not opened.");
}

/** The days of a filter, such as "2026-11-01 to 2026-11-29". */
export function scanRangeLabel(filter: ScanTimeFilter): string {
  const { from, to } = filter;
  if (from && to) return from === to ? from : t("{from} to {to}", { from, to });
  if (from) return t("from {day}", { day: from });
  if (to) return t("until {day}", { day: to });
  return "";
}

/** One line saying what the scan was narrowed to. */
export function scanFilterLabel(filter: ScanTimeFilter, source?: ScanSource): string {
  return t("Scan filter: {field}, {range}", { field: scanFieldLabel(filter.field, source), range: scanRangeLabel(filter) });
}
