import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DateField } from "@/components/DateFilter";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { draftIncomplete, scanFieldHint, scanFieldLabel, type ScanFilterDraft, type ScanSource, type ScanTimeField } from "@/model/scanFilter";
import { recentDays } from "../../../shared/scanFilter";

type ScanTimeFilterFieldsProps = {
  /** Used for the inputs' ids, so two dialogs can each have their own. */
  id: string;
  /** The dates this source can be narrowed by. */
  fields: readonly ScanTimeField[];
  source?: ScanSource;
  draft: ScanFilterDraft;
  onChange: (draft: ScanFilterDraft) => void;
  disabled?: boolean;
  /** The dialog exists to set the filter, so there is no switch to turn it on. */
  always?: boolean;
  className?: string;
};

const RECENT = [7, 30] as const;

/**
 * Narrow a scan to the photos dated between two days. Off by default: a scan
 * covers the whole folder unless someone asks for less.
 */
export function ScanTimeFilterFields({ id, fields, source, draft, onChange, disabled = false, always = false, className }: ScanTimeFilterFieldsProps) {
  const on = always || draft.enabled;
  const today = recentDays(1).to;
  return (
    <fieldset className={cn("min-w-0 rounded-lg border px-3 py-2.5", className)} disabled={disabled} data-testid="scan-time-filter">
      {always ? null : (
        <label className="flex items-center gap-2 text-[13px] font-medium">
          <input
            type="checkbox"
            className="size-3.5 accent-primary"
            checked={draft.enabled}
            onChange={(event) => onChange({ ...draft, enabled: event.target.checked })}
          />
          {t("Filter by time")}
          {draft.enabled ? null : <span className="font-normal text-muted-foreground">{t("Off: everything is scanned")}</span>}
        </label>
      )}
      {on ? (
        <div className={cn("flex flex-col gap-2", !always && "mt-2.5")}>
          {/* The two days share a row, so the filter stays short above a list of albums. */}
          <div className="grid grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 text-[12px]">
            <span>{t("Filter by")}</span>
            <Select value={draft.field} onValueChange={(value) => onChange({ ...draft, field: value as ScanTimeField })}>
              <SelectTrigger size="sm" aria-label={t("Filter by")} className="col-span-3 h-8 w-full text-[13px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                {fields.map((field) => <SelectItem key={field} value={field}>{scanFieldLabel(field, source)}</SelectItem>)}
              </SelectContent>
            </Select>
            <DateField id={`${id}-from`} label={t("From")} pickerLabel={t("Choose start date")} value={draft.from} max={today}
              onChange={(event) => onChange({ ...draft, from: event.target.value })} />
            <DateField id={`${id}-to`} label={t("To")} pickerLabel={t("Choose end date")} value={draft.to}
              onChange={(event) => onChange({ ...draft, to: event.target.value })} />
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {RECENT.map((count) => (
              <Button key={count} type="button" variant="outline" size="xs" className="rounded-full"
                onClick={() => onChange({ ...draft, ...recentDays(count) })}>
                {t("Last {count} days", { count })}
              </Button>
            ))}
            <span className="text-[11.5px] text-muted-foreground">{t("Both days are included. Dates use this computer's time zone.")}</span>
          </div>
          <p className="text-[11.5px] text-muted-foreground">
            <span>{scanFieldHint(draft.field, source)}</span>
            {source === "photos" ? <>{" "}<span>{t("Photos keeps no separate file creation date, so that filter is for folders only.")}</span></> : null}
          </p>
          {draftIncomplete({ ...draft, enabled: true }) ? (
            <p className="text-[11.5px] font-medium text-foreground" data-testid="scan-time-filter-needed">{t("Choose a start date, an end date, or both.")}</p>
          ) : null}
        </div>
      ) : null}
    </fieldset>
  );
}
