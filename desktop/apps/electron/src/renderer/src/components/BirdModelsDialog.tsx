import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { t, useLanguage } from "@/lib/i18n";
import { fileSize } from "@/model/trash";
import type { BirdModelsProgress, BirdModelsStatus } from "../../../shared/birdModels";

/**
 * Downloads the bird detector and image encoder, which the installer no longer carries.
 * `onInstalled` runs once they are in place, so the action that needed them can continue.
 */
export function BirdModelsDialog({ open, onInstalled, onClose }: { open: boolean; onInstalled: () => void; onClose: () => void }) {
  useLanguage();
  const [status, setStatus] = useState<BirdModelsStatus | null>(null);
  const [progress, setProgress] = useState<BirdModelsProgress | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Stopping a download rejects it; that is not a failure to report.
  const stopped = useRef(false);
  useEffect(() => {
    if (!open) return;
    setError(null);
    setProgress(null);
    void window.still?.birdModels("status").then(setStatus).catch(() => setStatus(null));
  }, [open]);

  async function download() {
    const still = window.still;
    if (!still) return;
    stopped.current = false;
    setBusy(true);
    setError(null);
    const off = still.onBirdModelsProgress(setProgress);
    try {
      await still.birdModels("download");
      onInstalled();
    } catch (failure) {
      // Failures arrive as fixed English text from the main process.
      if (!stopped.current) setError(t(failure instanceof Error ? failure.message : String(failure)));
    } finally {
      off();
      setBusy(false);
    }
  }

  function close() {
    if (busy) {
      stopped.current = true;
      void window.still?.birdModels("cancel").catch(() => {});
    }
    onClose();
  }

  const percent = progress && progress.totalBytes > 0 ? (progress.receivedBytes / progress.totalBytes) * 100 : 0;
  return <Dialog open={open} onOpenChange={(next) => { if (!next) close(); }}>
    <DialogContent sizeKey="bird-models" className="sm:max-w-[440px]">
      <DialogHeader>
        <DialogTitle>{t("Download bird recognition")}</DialogTitle>
        <DialogDescription>{t("Smart recognition needs two models. They are downloaded once; after that it works offline, and your photos never leave this computer.")}</DialogDescription>
      </DialogHeader>
      {status && <p className="text-sm">{t("Download: {download} · Space needed: {space}", { download: fileSize(status.downloadBytes), space: fileSize(status.installedBytes) })}</p>}
      {busy && <div className="flex flex-col gap-1.5">
        <Progress value={percent} aria-label={t("Download progress")} />
        <p role="status" className="text-sm text-muted-foreground">{progress?.phase === "installing"
          ? t("Checking and installing…")
          : t("{received} of {total}", { received: fileSize(progress?.receivedBytes ?? 0), total: fileSize(progress?.totalBytes ?? status?.downloadBytes ?? 0) })}</p>
      </div>}
      {!busy && <p className="text-sm text-muted-foreground">{t("You can stop the download and continue it later.")}</p>}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={close}>{t(busy ? "Stop" : "Cancel")}</Button>
        <Button disabled={busy} onClick={() => void download()}>{t(busy ? "Downloading…" : "Download")}</Button>
      </div>
    </DialogContent>
  </Dialog>;
}
