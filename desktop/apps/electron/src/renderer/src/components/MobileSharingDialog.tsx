import { useEffect, useState } from "react";
import { settings, updateSettings, useSettings } from "@/lib/settings";
import QRCode from "qrcode";
import { Check, Copy, Smartphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { locale, plural, t, useLanguage } from "@/lib/i18n";
import { mobileInvitation, sessionMs, type MobileDevice, type MobileState, type SessionLength, type SessionUnit } from "../../../shared/mobile";

/** "8 hours" / "30 days". */
export function accessLength({ amount, unit }: SessionLength): string {
  return unit === "days" ? plural(amount, "{count} day", "{count} days") : plural(amount, "{count} hour", "{count} hours");
}

const when = (time: number) => new Date(time).toLocaleString(locale(), { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** The phone holding access. Only one phone can be connected, so this is the whole list. */
function ConnectedPhone({ device }: { device: MobileDevice }) {
  const active = Date.now() - device.lastSeenAt < 60_000;
  const about = [device.platform, device.address].filter(Boolean).join(" · ");
  return (
    <section aria-label={t("Connected phone")} className="flex flex-col gap-2 rounded-lg border bg-secondary/40 p-3">
      <div className="flex items-start gap-3">
        <Smartphone className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">{device.name ?? t("Phone")}</p>
          {about ? <p className="truncate text-xs text-muted-foreground">{about}</p> : null}
        </div>
        <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
          <span aria-hidden className={active ? "size-2 rounded-full bg-emerald-500" : "size-2 rounded-full bg-muted-foreground/50"} />
          {active ? t("Active now") : t("Last active {time}", { time: when(device.lastSeenAt) })}
        </span>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
        <dt className="text-muted-foreground">{t("Connected")}</dt><dd>{when(device.connectedAt)}</dd>
        <dt className="text-muted-foreground">{t("Access until")}</dt><dd>{when(device.expiresAt)}</dd>
      </dl>
      <p className="text-xs text-muted-foreground">{t("Only one phone can be connected at a time. Disconnect this phone to pair another.")}</p>
    </section>
  );
}

export function MobileSharingDialog({ open, onClose, onStateChange }: { open: boolean; onClose: () => void; onStateChange?: (state: MobileState) => void }) {
  useLanguage();
  const [state, setState] = useState<MobileState | null>(null);
  const applyState = (next: MobileState) => { setState(next); onStateChange?.(next); };
  const [selected, setSelected] = useState("");
  const [qr, setQr] = useState<{ payload: string; image: string } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const saved = useSettings().phoneAccess;
  const [amount, setAmount] = useState(String(saved.amount));
  const [unit, setUnit] = useState<SessionUnit>(saved.unit);
  const length = { amount: Number(amount), unit };
  const accessMs = /^\d+$/.test(amount) ? sessionMs(length) : null;
  const endpoint = state?.addresses.includes(selected) ? selected : state?.addresses[0] ?? "";
  const payload = state && mobileInvitation(endpoint, state);

  useEffect(() => {
    if (!open) return;
    const current = settings().phoneAccess;
    setAmount(String(current.amount));
    setUnit(current.unit);
    setError("");
  }, [open]);

  useEffect(() => {
    if (!open || busy) return;
    let active = true;
    const poll = async () => {
      try { const next = await window.still!.mobile("status"); if (active) applyState(next); }
      catch (e) { if (active) setError(e instanceof Error ? e.message : String(e)); }
    };
    void poll();
    const timer = setInterval(() => void poll(), 1000);
    return () => { active = false; clearInterval(timer); };
  }, [open, busy]);

  useEffect(() => {
    if (!payload || !open) { setQr(null); return; }
    let active = true;
    void QRCode.toDataURL(payload, { width: 300, margin: 4, errorCorrectionLevel: "M" }).then((image) => {
      if (active) setQr({ payload, image });
    }).catch(() => { if (active) setError("Could not generate the QR code. Use the manual connection details."); });
    return () => { active = false; };
  }, [payload, open]);

  useEffect(() => {
    setCopiedUrl(null);
  }, [endpoint, open]);

  useEffect(() => {
    if (!copiedUrl) return;
    const timer = setTimeout(() => setCopiedUrl(null), 2000);
    return () => clearTimeout(timer);
  }, [copiedUrl]);

  useEffect(() => {
    setCopiedCode(null);
  }, [state?.code, open]);

  useEffect(() => {
    if (!copiedCode) return;
    const timer = setTimeout(() => setCopiedCode(null), 2000);
    return () => clearTimeout(timer);
  }, [copiedCode]);

  async function copyCode() {
    const code = state?.code;
    if (!code) return;
    try {
      await window.still!.copyText(code);
      setCopiedCode(code);
      setError("");
    } catch {
      setError("Could not copy the pairing credential. Select it and copy it manually.");
    }
  }

  async function copyUrl() {
    if (!endpoint) return;
    try {
      await window.still!.copyText(endpoint);
      setCopiedUrl(endpoint);
      setError("");
    } catch {
      setError("Could not copy the URL. Select the address and copy it manually.");
    }
  }

  async function chooseLength(nextAmount: string, nextUnit: SessionUnit) {
    setAmount(nextAmount); setUnit(nextUnit);
    const next = { amount: Number(nextAmount), unit: nextUnit };
    const ms = /^\d+$/.test(nextAmount) ? sessionMs(next) : null;
    if (ms === null) return;
    updateSettings({ phoneAccess: next });
    // While sharing, the next phone to pair receives the new length.
    if (state?.running) {
      try { applyState(await window.still!.mobile("duration", { mode: "lan", sessionMs: ms })); }
      catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    }
  }

  async function act(action: "start" | "stop" | "renew" | "disconnect") {
    setBusy(true); setError("");
    try { applyState(await window.still!.mobile(action, { mode: "lan", recentFolders: settings().recentFolders, ...(accessMs === null ? {} : { sessionMs: accessMs }) })); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  const running = state?.running ?? false;
  const paired = running && (state?.paired ?? false);
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent sizeKey="connect-phone" className="flex max-h-[90vh] flex-col sm:max-w-[500px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Smartphone className="size-4" />{t("Connect phone")}</DialogTitle>
          <DialogDescription>{t("Browse this folder and recent desktop folders on your phone. Open Still Bird mobile and tap Scan to connect.")}</DialogDescription>
        </DialogHeader>
        {/* The body scrolls, not the dialog, so the resize edges stay on the dialog's border. */}
        <div className="-mx-6 -mb-6 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-6 pb-6 text-[13px]">
          <p className="text-muted-foreground">{t("Use the same trusted Wi-Fi. Allow incoming connections if your firewall asks.")}</p>
          {paired && state!.device ? <ConnectedPhone device={state!.device} /> : (
            <fieldset className="flex flex-col gap-1">
              <legend className="mb-1">{t("Phone access lasts")}</legend>
              <div className="flex items-center gap-2">
                <Input type="number" inputMode="numeric" min={1} max={unit === "days" ? 30 : 720} step={1} value={amount}
                  aria-label={t("Access length")} aria-invalid={accessMs === null} aria-describedby="phone-access-help"
                  className="w-24" disabled={busy} onChange={(e) => void chooseLength(e.target.value, unit)} />
                <select aria-label={t("Unit")} className="h-9 rounded-md border bg-background px-2" value={unit} disabled={busy}
                  onChange={(e) => void chooseLength(amount, e.target.value as SessionUnit)}>
                  <option value="hours">{t("Hours")}</option>
                  <option value="days">{t("Days")}</option>
                </select>
              </div>
              <p id="phone-access-help" className={accessMs === null ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
                {accessMs === null ? t("Choose an access length from 1 hour to 30 days.") : t("After pairing, the phone stays connected for {length}, up to 30 days. Stop sharing to end access sooner.", { length: accessLength(length) })}
              </p>
            </fieldset>
          )}
          {running && state!.addresses.length > 1 && !state!.paired ? <label className="flex flex-col gap-1">{t("Network address")}<select className="rounded-md border bg-background p-2" value={endpoint} onChange={(e) => setSelected(e.target.value)}>{state!.addresses.map((address) => <option key={address}>{address}</option>)}</select></label> : null}
          {running && payload && qr && qr.payload === payload && state!.expiresAt > Date.now() ? (
            <div className="flex flex-col items-center gap-1">
              <img src={qr.image} alt={t("Scan this QR code with Still Bird mobile")} width={300} height={300} className="max-w-full" />
              <p className="text-xs text-muted-foreground">{t("One use only. Expires in {seconds}s. Do not share this code.", { seconds: Math.max(0, Math.ceil((state!.expiresAt - Date.now()) / 1000)) })}</p>
            </div>
          ) : null}
          <p role="status">{state ? t(state.status) : t("Loading…")}</p>
          {running && state!.code ? (
            <details>
              <summary className="cursor-pointer">{t("Manual connection")}</summary>
              <div className="mt-2 flex flex-col gap-2 break-all rounded bg-secondary p-3">
                <div className="flex items-center gap-2">
                  <p className="min-w-0 flex-1 select-all">{endpoint}</p>
                  <Button type="button" variant="outline" size="sm" className="shrink-0" disabled={!endpoint} onClick={() => void copyUrl()}>
                    {copiedUrl === endpoint ? <Check /> : <Copy />}
                    <span aria-live="polite">{copiedUrl === endpoint ? t("Copied") : t("Copy URL")}</span>
                  </Button>
                </div>
                <div className="flex items-center gap-2">
                  <code className="min-w-0 flex-1 select-all text-xs">{state!.code}</code>
                  <Button type="button" variant="outline" size="sm" className="shrink-0" onClick={() => void copyCode()}>
                    {copiedCode === state!.code ? <Check /> : <Copy />}
                    <span aria-live="polite">{copiedCode === state!.code ? t("Copied") : t("Copy credential")}</span>
                  </Button>
                </div>
              </div>
            </details>
          ) : null}
          {error ? <p role="alert" className="text-destructive">{t(error)}</p> : null}
          {state?.scanning ? <p>{t("Pair your phone when the photo scan finishes.")}</p> : null}
          {!running && !state?.scanning && state?.photoCount === 0 ? <p>{t("Open or reload a folder containing photos first.")}</p> : null}
          <p className="text-xs text-muted-foreground">{t("Sharing continues when this window closes. Switching or updating the library stops sharing; reload the folder before reconnecting.")}</p>
          <div className="flex flex-wrap justify-end gap-2">
            {running ? <>{paired
              ? <Button variant="outline" disabled={busy} onClick={() => void act("disconnect")}>{t("Disconnect phone")}</Button>
              : <Button variant="outline" disabled={busy || !state!.addresses.length || accessMs === null} onClick={() => void act("renew")}>{t("New invitation")}</Button>}<Button variant="destructive" disabled={busy} onClick={() => void act("stop")}>{t("Stop sharing")}</Button></> : <Button disabled={busy || (!state?.scanning && !state?.photoCount) || accessMs === null} onClick={() => void act("start")}>{t("Generate connection QR code")}</Button>}
            <Button variant="ghost" onClick={onClose}>{t("Close")}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
