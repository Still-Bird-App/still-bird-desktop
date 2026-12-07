import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { t, useLanguage } from "@/lib/i18n";
import type { UpdateAction, UpdateState } from "../../../shared/updates";

export function SoftwareUpdate({ compact = false }: { compact?: boolean }) {
  useLanguage();
  const [state, setState] = useState<UpdateState | null>(null);
  const [pending, setPending] = useState(false);
  const [bridgeFailed, setBridgeFailed] = useState(false);
  useEffect(() => {
    if (!window.still?.update) return;
    let active = true;
    let receivedEvent = false;
    const off = window.still.onUpdate((next) => { receivedEvent = true; if (active) setState(next); });
    void window.still.update("status").then((next) => {
      if (active && !receivedEvent) setState(next);
    }).catch(() => { if (active) setBridgeFailed(true); });
    return () => { active = false; off(); };
  }, []);

  const action = async (kind: UpdateAction) => {
    setPending(true);
    setBridgeFailed(false);
    try {
      if (!window.still) throw new Error("Updater unavailable");
      setState(await window.still.update(kind));
    }
    catch { setBridgeFailed(true); }
    finally { setPending(false); }
  };
  if (!state && !bridgeFailed) return null;
  if (compact && !bridgeFailed && !["available", "downloading", "downloaded", "installing", "error"].includes(state?.status ?? "")) return null;
  const status = state?.status;
  const busy = pending || status === "checking" || status === "downloading" || status === "available" || status === "installing";
  const message = bridgeFailed ? t("Could not reach the updater. Please try again.")
    : state?.error === "busy" ? t("Wait for photo operations to finish, then restart.")
    : status === "disabled" ? t("Update checks are available only in the installed macOS and Windows app.")
    : status === "checking" ? t("Checking for updates…")
    : status === "available" || status === "downloading" ? t("Downloading version {version}… {percent}%", { version: state?.version ?? "", percent: Math.round(state?.percent ?? 0) })
    : status === "downloaded" ? t("Version {version} is ready to install.", { version: state?.version ?? "" })
    : status === "installing" ? t("Restarting to install the update…")
    : status === "error" ? t(state?.error === "install" ? "The update could not be installed. Try again or download it from the website."
      : state?.error === "download" ? "The update could not be downloaded or verified. Please try again."
      : "Could not check for updates. Check your connection and try again.")
    : status === "current" ? t("You’re up to date.")
    : state && !state.automatic ? t("Automatic updates are off.")
    : t("Updates are checked automatically on launch and every six hours.");
  return (
    <section aria-label={t("Software update")} className={compact ? "flex shrink-0 items-center justify-between gap-3 border-b bg-secondary px-4 py-2" : "flex flex-col gap-2"}>
      <div className="min-w-0">
        {!compact && <p className="text-[13px] font-medium">{t("Software update")} {state?.currentVersion}</p>}
        <p role="status" className="text-[12px] text-muted-foreground">{message}</p>
      </div>
      {!compact && state && (
        <label className="flex items-center gap-2 text-[13px]">
          <input type="checkbox" className="size-4 accent-primary" checked={state.automatic}
            disabled={pending || status === "installing"}
            onChange={(event) => void action(event.target.checked ? "enableAutomatic" : "disableAutomatic")} />
          {t("Automatically check for and download updates")}
        </label>
      )}
      <div className="flex shrink-0 gap-2">
        <Button size="sm" variant="outline" disabled={busy || status === "disabled"} onClick={() => void action(status === "downloaded" ? "install" : "check")}>
          {status === "downloaded" ? t("Restart and install") : status === "error" || bridgeFailed ? t("Try again") : t("Check for updates")}
        </Button>
        {(status === "error" || bridgeFailed) && <Button size="sm" variant="ghost" onClick={() => { void window.still?.openExternal("https://stillbird.app/").catch(() => setBridgeFailed(true)); }}>{t("Download from website")}</Button>}
      </div>
    </section>
  );
}
