import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { t } from "@/lib/i18n";
import { useSettings } from "@/lib/settings";
import type { AnalysisMode, FolderInspection, ScanAnalysis, SpeciesList } from "@/model/browse";
import { regionOption, regionOptions } from "@/model/regionDownloads";
import { draftFilter, draftIncomplete, scanFilterDraft, type ScanTimeFilter } from "@/model/scanFilter";
import { RegionSelect } from "@/components/RegionSelect";
import { ScanTimeFilterFields } from "@/components/ScanTimeFilterFields";
import { FOLDER_SCAN_FIELDS } from "../../../shared/scanFilter";

type Props = {
  info: FolderInspection;
  species: SpeciesList | null;
  /** `timeFilter` is passed only when the scan is narrowed to some dates. */
  onScan: (analysis?: ScanAnalysis, timeFilter?: ScanTimeFilter) => void;
  onClose: () => void;
};

export function FirstOpenScanDialog({ info, species, onScan, onClose }: Props) {
  const { defaultFolderRegion } = useSettings();
  const options = regionOptions(species);
  const installed = species?.regions ?? [];
  const [mode, setMode] = useState<AnalysisMode>(info.speciesReady ? "both" : "best");
  const [selected, setSelected] = useState("");
  const region = info.confirmedRegion ?? (selected || (regionOption(options, defaultFolderRegion) && defaultFolderRegion)
    || installed.find(r => r.id === species?.regionId)?.id || options[0]?.id || "");
  const needsRegion = mode !== "best";
  // A folder's saved region can still run on a country pack from an earlier version.
  const usable = info.confirmedRegion !== null && installed.some(r => r.id === region);
  const option = regionOption(options, region);
  const download = needsRegion && !usable && option?.download !== undefined ? option : undefined;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [timeDraft, setTimeDraft] = useState(() => scanFilterDraft(null, FOLDER_SCAN_FIELDS));
  const timeFilter = draftFilter(timeDraft);
  const needsDates = draftIncomplete(timeDraft);
  function scan(analysis?: ScanAnalysis) {
    if (timeFilter) onScan(analysis, timeFilter);
    else if (analysis) onScan(analysis);
    else onScan();
  }
  async function submit() {
    setError("");
    if (download) {
      setBusy(true);
      try {
        await window.still!.installRegion(download.id);
      } catch (failure) {
        setError(t(failure instanceof Error ? failure.message : String(failure)));
        setBusy(false);
        return;
      }
    }
    scan(needsRegion ? { analysisMode: mode, region } : { analysisMode: mode });
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <DialogContent sizeKey="first-open-scan" className="sm:max-w-[480px]">
      <DialogHeader>
        <DialogTitle>{t("Scan this folder")}</DialogTitle>
        <DialogDescription>{t("Read each original once to collect photo details and run smart recognition. Recommended for network folders.")}</DialogDescription>
      </DialogHeader>
      <p className="break-all text-sm">{info.canonicalPath}</p>
      {info.isNetworkFolder && <p className="rounded-md bg-accent p-2 text-sm font-medium">{t("Network folder detected · Smart recognition recommended")}</p>}
      <Select value={mode} onValueChange={value => setMode(value as AnalysisMode)} disabled={busy || !info.speciesReady}>
        <SelectTrigger aria-label={t("Analysis mode")}><SelectValue /></SelectTrigger>
        <SelectContent>
          {info.speciesReady && <SelectItem value="both">{t("Identify bird species and find best shots")}</SelectItem>}
          <SelectItem value="best">{t("Find best shots")}</SelectItem>
          {info.speciesReady && <SelectItem value="identify">{t("Identify birds")}</SelectItem>}
        </SelectContent>
      </Select>
      {needsRegion && !info.confirmedRegion && <RegionSelect options={options} value={region} onChange={setSelected} disabled={busy} />}
      <ScanTimeFilterFields id="first-open-scan" fields={FOLDER_SCAN_FIELDS} draft={timeDraft} onChange={setTimeDraft} disabled={busy} />
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" disabled={busy} onClick={onClose}>{t("Cancel")}</Button>
        <Button variant="outline" disabled={busy || needsDates} onClick={() => scan()}>{t("Scan only")}</Button>
        <Button disabled={busy || needsDates || (needsRegion && !region)} onClick={() => void submit()}>
          {t(busy ? "Downloading…" : "Scan with smart recognition")}
        </Button>
      </div>
    </DialogContent>
  </Dialog>;
}
