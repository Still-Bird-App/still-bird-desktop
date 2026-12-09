import { useEffect, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { t } from "@/lib/i18n";
import type { ScanProgress } from "@/model/browse";

type ScanStatusProps = {
  /** Name of the folder being scanned. */
  folder: string;
  progress: ScanProgress | null;
  /** The grid below already shows the photos the scan has finished with. */
  showing?: boolean;
  /** Stop was pressed, and the scan is ending with the photos it has. */
  stopping?: boolean;
  /** Absent when the scan can't be stopped. */
  onCancel?: () => void;
};

/** A quick local scan finishes before this appears, so the window doesn't flicker. */
const APPEAR_AFTER_MS = 300;
/** Past this the folder is evidently slow, and the wait deserves an explanation. */
const EXPLAIN_AFTER_MS = 4000;

/**
 * What a folder scan is doing: how many photos it has found, then how many it
 * has read. A network share can take minutes, and a silent wait looks stuck.
 */
export function ScanStatus({ folder, progress, showing = false, stopping = false, onCancel }: ScanStatusProps) {
  const [shown, setShown] = useState(false);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const appear = setTimeout(() => setShown(true), APPEAR_AFTER_MS);
    const explain = setTimeout(() => setSlow(true), EXPLAIN_AFTER_MS);
    return () => {
      clearTimeout(appear);
      clearTimeout(explain);
    };
  }, []);
  if (!shown) return null;

  const reading = progress && progress.phase !== "listing" && progress.total > 0;
  const detail = !progress
    ? t("Connecting to the folder…")
    : progress.phase === "analyzing"
      ? t("Analyzing photos… {done} of {total}", { done: progress.done, total: progress.total })
    : reading
      ? t("Reading photo details… {done} of {total}", { done: progress.done, total: progress.total })
      : t("Finding photos… {count} found", { count: progress.done });
  return (
    <section className="mx-[22px] mb-3 rounded-lg border bg-card px-3.5 py-3" aria-busy="true" data-testid="scan-status">
      <div className="flex items-center gap-3">
        <LoaderCircle className="size-4 shrink-0 animate-spin text-primary motion-reduce:animate-none" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-medium" role="status">{t("Scanning {folder}…", { folder })}</p>
          <p className="truncate text-[12px] tabular-nums text-muted-foreground">{detail}</p>
        </div>
        {onCancel ? (
          <Button type="button" variant="outline" size="sm" className="shrink-0 rounded-full" disabled={stopping} onClick={onCancel}>
            {stopping ? t("Stopping…") : t("Stop scanning")}
          </Button>
        ) : null}
      </div>
      {reading ? (
        <Progress
          className="mt-2.5 h-1.5"
          aria-label={t("Scan progress")}
          value={(progress.done / progress.total) * 100}
        />
      ) : null}
      {slow ? (
        <p className="mt-2 text-[12px] text-muted-foreground">
          {showing
            ? t("Photos appear below as they are scanned, and you can review them meanwhile. If you stop, the ones scanned so far stay open and the next scan picks up the rest.")
            : t("Network folders can take longer. If you stop, completed photo details and analysis are saved for the next scan.")}
        </p>
      ) : null}
    </section>
  );
}
