import { regionOption, regionOptions } from "@/model/regionDownloads";
import { SoftwareUpdate } from "./SoftwareUpdate";
import { UsageStatistics } from "./UsageStatistics";
import { useEffect, useState } from "react";
import type { SpeciesList } from "@/model/browse";
import { fileSize } from "@/model/trash";
import type { BirdModelsStatus } from "../../../shared/birdModels";
import { isAppearance, type Appearance } from "../../../shared/ipc";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { chosenLanguage, setLanguage, t, useLanguage, type Language } from "@/lib/i18n";
import { updateSettings, useSettings } from "@/lib/settings";
import { fieldGuideAvailable, fieldGuideRequest, useFieldGuide } from "@/model/fieldGuide";

type SettingsDialogProps = {
  open: boolean;
  species: SpeciesList | null;
  /** Changes when the bird models finish installing, so their row reads them again. */
  modelsInstalled?: number;
  onDownloadModels?: () => void;
  onChooseEditor?: () => void;
  onClose: () => void;
};

/** Language, appearance, default folder region, external editor, outlines, and the usage statistics preference. */
export function SettingsDialog({ open, species, modelsInstalled, onDownloadModels, onChooseEditor, onClose }: SettingsDialogProps) {
  useLanguage();
  const [models, setModels] = useState<BirdModelsStatus | null>(null);
  useEffect(() => {
    if (open) void window.still?.birdModels?.("status").then(setModels).catch(() => setModels(null));
  }, [open, modelsInstalled]);
  // The main process owns the appearance, so the window opens in the chosen colors.
  const [appearance, setAppearance] = useState<Appearance | null>(null);
  useEffect(() => {
    let active = true;
    void window.still?.appearance?.().then((saved) => { if (active) setAppearance(saved); }).catch(() => undefined);
    return () => { active = false; };
  }, [open]);
  const chooseAppearance = (next: Appearance) => {
    setAppearance(next);
    void window.still?.appearance?.(next).then(setAppearance).catch(() => undefined);
  };
  const regions = regionOptions(species);
  const settings = useSettings();
  const languageChoice = chosenLanguage() ?? "system";
  const guide = useFieldGuide();

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent sizeKey="settings" className="max-h-[calc(100vh-var(--titlebar-height)-2rem)] overflow-x-hidden overflow-y-auto sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>{t("Settings")}</DialogTitle>
          <DialogDescription>{t("Preferences are saved on this computer.")}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <SoftwareUpdate />
          <Separator />
          <Row title={t("Language")} detail={t("Interface text and bird names.")}>
            <Select value={languageChoice} onValueChange={(value) => setLanguage(value === "system" ? null : (value as Language))}>
              <SelectTrigger size="sm" className="w-[170px]" aria-label={t("Language")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="end">
                <SelectItem value="system">{t("System language")}</SelectItem>
                <SelectItem value="en">English</SelectItem>
                <SelectItem value="zh-Hans">简体中文</SelectItem>
              </SelectContent>
            </Select>
          </Row>
          <Row title={t("Appearance")} detail={t("Follow this computer's appearance, or always use light or dark colors.")}>
            <Select value={appearance ?? "system"} disabled={!appearance}
              onValueChange={(value) => { if (isAppearance(value)) chooseAppearance(value); }}>
              <SelectTrigger size="sm" className="w-[170px]" aria-label={t("Appearance")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="end">
                <SelectItem value="system">{t("System")}</SelectItem>
                <SelectItem value="light">{t("Light")}</SelectItem>
                <SelectItem value="dark">{t("Dark")}</SelectItem>
              </SelectContent>
            </Select>
          </Row>
          <Row title={t("Default folder region")} detail={t("Preselected for folders without a saved region. Existing folder regions stay unchanged.")}>
            {/* Packs only: a folder picks its country in its own region dialog. A country saved by an earlier version shows as its pack. */}
            <Select value={regionOption(regions, settings.defaultFolderRegion)?.id ?? "system"}
              onValueChange={(value) => updateSettings({ defaultFolderRegion: value === "system" ? null : value })} disabled={!species}>
              <SelectTrigger size="sm" className="w-[170px]" aria-label={t("Default folder region")}>
                <SelectValue placeholder={t("Choose…")} />
              </SelectTrigger>
              <SelectContent position="popper" align="end">
                <SelectItem value="system">{t("System default")}</SelectItem>
                {regions.map((region) => (
                  <SelectItem key={region.id} value={region.id}>
                    {t(region.name)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Row>
          {models && <Row title={t("Bird recognition models")} detail={t("Downloaded once. Smart recognition then works offline.")}>
            {models.installed
              ? <span className="text-[12.5px] font-medium">{t("Installed · {size}", { size: fileSize(models.installedBytes) })}</span>
              : <Button type="button" size="sm" variant="outline" onClick={onDownloadModels}>{t("Download…")}</Button>}
          </Row>}
          <Separator />
          <Row
            title={t("External photo editor")}
            detail={t("Opens the original file, including RAW. Ratings and bird identifications are not sent. Catalog editors may ask you to import it.")}
          >
            <div className="flex flex-col items-end gap-1.5">
              <span className="max-w-[170px] truncate text-[12.5px] font-medium">{settings.externalEditor?.name ?? t("System default")}</span>
              <div className="flex gap-1.5">
                <Button type="button" size="sm" variant="outline" onClick={onChooseEditor} disabled={!onChooseEditor}>
                  {t("Choose…")}
                </Button>
                <Button type="button" size="sm" variant="ghost" disabled={!settings.externalEditor} onClick={() => updateSettings({ externalEditor: null })}>
                  {t("System default")}
                </Button>
              </div>
            </div>
          </Row>
          <Row title={t("Outline birds")} detail={t("Show a box around the bird Still found in previews.")}>
            <input
              type="checkbox"
              className="size-4 accent-primary"
              checked={settings.outlineBirds}
              onChange={(event) => updateSettings({ outlineBirds: event.target.checked })}
              aria-label={t("Outline birds")}
            />
          </Row>
          {fieldGuideAvailable() ? (
            <>
              <Separator />
              <p className="eyebrow -mb-1 text-muted-foreground">{t("Field guide")}</p>
              <Row title={t("Suggest new birds after identification")} detail={t("When identification finds species your field guide doesn't have, offer to collect them.")}>
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  checked={settings.fieldGuidePrompt}
                  onChange={(event) => updateSettings({ fieldGuidePrompt: event.target.checked })}
                  aria-label={t("Suggest new birds after identification")}
                />
              </Row>
              <Row title={t("Mark new birds in the gallery")} detail={t("Show a New bird badge on photos of species your field guide doesn't have yet.")}>
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  checked={settings.fieldGuideBadges}
                  onChange={(event) => updateSettings({ fieldGuideBadges: event.target.checked })}
                  aria-label={t("Mark new birds in the gallery")}
                />
              </Row>
              <Row title={t("Field guide folder")} detail={t("Collected photos are copied here. Choosing another folder copies the collection to it and leaves the old folder in place.")}>
                <div className="flex flex-col items-end gap-1.5">
                  <span className="max-w-[170px] truncate text-[12.5px] font-medium" title={guide.folder}>{guide.folder}</span>
                  <div className="flex gap-1.5">
                    <Button type="button" size="sm" variant="outline" onClick={() => void fieldGuideRequest({ action: "chooseFolder" }).catch(() => undefined)}>
                      {t("Choose…")}
                    </Button>
                    <Button type="button" size="sm" variant="ghost" onClick={() => void fieldGuideRequest({ action: "reveal" }).catch(() => undefined)}>
                      {t("Open")}
                    </Button>
                  </div>
                </div>
              </Row>
            </>
          ) : null}
          <Separator />
          <UsageStatistics open={open} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Row({ title, detail, children }: { title: string; detail: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <p className="text-[13px] font-medium">{title}</p>
        <p className="text-[11.5px] leading-snug text-muted-foreground">{detail}</p>
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}
