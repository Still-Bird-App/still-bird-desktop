import { regionOption, regionOptions } from "@/model/regionDownloads";
import { useEffect, useState } from "react";
import type { SpeciesList } from "@/model/browse";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { RegionSelect } from "@/components/RegionSelect";
import { useSettings } from "@/lib/settings";
import { t, useLanguage } from "@/lib/i18n";

export function FolderRegionDialog({ open, folder, species, busy, identifying, error, onConfirm, onClose }: {
  open: boolean; folder: string; species: SpeciesList | null; busy: boolean; identifying: boolean;
  error?: string | null;
  onConfirm: (region: string) => void; onClose: () => void;
}) {
  useLanguage();
  const { defaultFolderRegion } = useSettings();
  const options = regionOptions(species);
  const initialRegion = species?.confirmed === false && regionOption(options, defaultFolderRegion)
    ? defaultFolderRegion! : species?.regionId ?? "";
  // The region to save: one of the options, or one of its areas.
  const [region, setRegion] = useState("");
  useEffect(() => { if (open) setRegion(initialRegion); }, [open, folder, initialRegion]);
  const option = regionOption(options, region);
  return <Dialog open={open} onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
    <DialogContent sizeKey="folder-region" className="sm:max-w-[440px]">
      <DialogHeader>
        <DialogTitle>{t("Folder bird region")}</DialogTitle>
        <DialogDescription>{t("Applies only to the current folder. Choose its region before identifying birds.")}</DialogDescription>
      </DialogHeader>
      <p className="break-all text-sm text-muted-foreground">{folder}</p>
      <RegionSelect options={options} value={region} onChange={setRegion} disabled={busy || !species} />
      <p className="text-sm text-muted-foreground">{t("Changing this region clears outdated automatic species suggestions from view. Ratings, favorites, quality scores and manual species choices are kept.")}</p>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <div className="flex justify-end gap-2">
        <Button variant="outline" disabled={busy} onClick={onClose}>{t("Cancel")}</Button>
        <Button disabled={busy || !option} onClick={() => onConfirm(region)}>{t(option?.download !== undefined ? (busy ? "Downloading…" : "Download and apply") : identifying ? "Confirm and identify" : "Save region")}</Button>
      </div>
    </DialogContent>
  </Dialog>;
}
