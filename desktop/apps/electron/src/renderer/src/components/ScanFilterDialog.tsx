import { useEffect, useState } from "react";
import { CalendarClock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ScanTimeFilterFields } from "@/components/ScanTimeFilterFields";
import { t } from "@/lib/i18n";
import { draftFilter, draftIncomplete, scanFilterDraft, type ScanSource, type ScanTimeFilter } from "@/model/scanFilter";
import { FOLDER_SCAN_FIELDS, PHOTOS_SCAN_FIELDS } from "../../../shared/scanFilter";

type ScanFilterDialogProps = {
  open: boolean;
  /** Name of the open folder or album. */
  folder: string;
  source?: ScanSource;
  /** The filter the open folder was scanned with, if any. */
  current: ScanTimeFilter | null;
  onScan: (filter: ScanTimeFilter) => void;
  /** Scan the whole folder again. Offered while a filter is in use. */
  onScanAll: () => void;
  onClose: () => void;
};

/** Scan the open folder or album again, keeping only the photos between two days. */
export function ScanFilterDialog({ open, folder, source, current, onScan, onScanAll, onClose }: ScanFilterDialogProps) {
  const fields = source === "photos" ? PHOTOS_SCAN_FIELDS : FOLDER_SCAN_FIELDS;
  const [draft, setDraft] = useState(() => ({ ...scanFilterDraft(current, fields), enabled: true }));
  // Each opening starts from the filter in use, not from what was typed and abandoned last time.
  useEffect(() => {
    if (open) setDraft({ ...scanFilterDraft(current, fields), enabled: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const filter = draftFilter(draft);
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent sizeKey="scan-filter" className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CalendarClock className="size-4 text-primary" />
            {t("Scan by time")}
          </DialogTitle>
          <DialogDescription>
            {t("Scan {folder} again and show only the photos from the dates you choose. The other photos stay where they are.", { folder })}
          </DialogDescription>
        </DialogHeader>
        <ScanTimeFilterFields id="scan-filter" fields={fields} source={source} draft={draft} onChange={setDraft} always />
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>{t("Cancel")}</Button>
          {current ? <Button type="button" variant="outline" onClick={onScanAll}>{t("Clear and scan all")}</Button> : null}
          <Button type="button" disabled={draftIncomplete(draft) || !filter} onClick={() => filter && onScan(filter)}>{t("Scan")}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
