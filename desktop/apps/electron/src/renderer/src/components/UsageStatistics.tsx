import { useEffect, useState } from "react";
import { t, useLanguage } from "@/lib/i18n";

/** The main process owns this preference so startup events also respect it. */
export function UsageStatistics({ open }: { open: boolean }) {
  useLanguage();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setEnabled(null);
    setFailed(false);
    const read = async () => {
      try {
        if (!window.still?.analyticsPreference) throw new Error("Unavailable");
        const value = await window.still.analyticsPreference();
        if (active) setEnabled(value);
      } catch { if (active) setFailed(true); }
    };
    void read();
    return () => { active = false; };
  }, [open]);

  const change = async (value: boolean) => {
    setPending(true);
    setFailed(false);
    try {
      setEnabled(await window.still!.analyticsPreference(value));
    } catch {
      setFailed(true);
      // An opt-out stops this session even when the disk write fails.
      try { setEnabled(await window.still!.analyticsPreference()); }
      catch { setEnabled(null); }
    } finally { setPending(false); }
  };

  return (
    <div className="flex flex-col gap-1.5">
      <label className="flex items-start justify-between gap-4">
        <span>
          <span className="block text-[13px] font-medium">{t("Share usage statistics")}</span>
          <span className="block text-[11.5px] leading-snug text-muted-foreground">
            {t("Off by default. Share limited usage events with TelemetryDeck to help improve Still Bird. Photos, filenames, paths, species, searches, EXIF, and locations are never included. Turning this off clears pending events.")}
          </span>
        </span>
        <input type="checkbox" className="size-4 shrink-0 accent-primary" aria-label={t("Share usage statistics")}
          checked={enabled === true} disabled={enabled === null || pending}
          onChange={(event) => void change(event.target.checked)} />
      </label>
      {failed && <p role="alert" className="text-[11.5px] text-destructive">
        {t("Could not load or save this preference. Please reopen Settings and try again before restarting the app.")}
      </p>}
    </div>
  );
}
