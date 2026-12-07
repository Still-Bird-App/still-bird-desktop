import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { t } from "@/lib/i18n";
import { regionOption, type RegionOption } from "@/model/regionDownloads";

/**
 * Chooses a folder's bird region, then a country when the region has them. `value` is the
 * region to save: one of the options, or one of its countries.
 */
export function RegionSelect({ options, value, onChange, disabled }: {
  options: RegionOption[]; value: string; onChange: (region: string) => void; disabled?: boolean;
}) {
  const option = regionOption(options, value);
  return <>
    <Select value={option?.id ?? ""} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger aria-label={t("Region")}><SelectValue placeholder={t("Choose…")} /></SelectTrigger>
      <SelectContent>{options.map((choice) => <SelectItem key={choice.id} value={choice.id}>
        {t(choice.name)}{choice.download === undefined ? "" : " · " + t("Download")}</SelectItem>)}
      </SelectContent>
    </Select>
    {option && option.areas.length > 0 && <>
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger aria-label={t("Country")}><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value={option.id}>{t("Any country")}</SelectItem>
          {option.areas.map((area) => <SelectItem key={area.id} value={area.id}>{t(area.name)}</SelectItem>)}
        </SelectContent>
      </Select>
      <p className="text-sm text-muted-foreground">{t("Birds recorded more often in the chosen country rank higher. Every species in the pack stays possible.")}</p>
    </>}
    {option?.download !== undefined && <p className="text-sm">{t("This pack covers {count} species.", { count: option.download })}</p>}
  </>;
}
