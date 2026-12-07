import { useState } from "react";
import { Server, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { t } from "@/lib/i18n";
import { updateSettings, useSettings } from "@/lib/settings";

type ConnectServerDialogProps = {
  open: boolean;
  connecting: boolean;
  error?: string | null;
  platform: string;
  onConnect: (address: string) => void;
  onCancel: () => void;
};

/** Open bird photos on a NAS or another SMB file server. */
export function ConnectServerDialog({ open, connecting, error, platform, onConnect, onCancel }: ConnectServerDialogProps) {
  const [address, setAddress] = useState("");
  const { recentServers } = useSettings();
  const submit = () => {
    const trimmed = address.trim();
    if (!trimmed || connecting) return;
    updateSettings({ recentServers: [trimmed, ...recentServers.filter((item) => item !== trimmed)].slice(0, 8) });
    onConnect(trimmed);
  };
  return (
    <Dialog open={open} onOpenChange={(next) => (next || connecting ? undefined : onCancel())}>
      <DialogContent sizeKey="connect-server" className="sm:max-w-[460px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Server className="size-4 text-primary" />
            {t("Connect to Server")}
          </DialogTitle>
          <DialogDescription>{t("Open bird photos on a NAS or another SMB file server.")}</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <label className="text-[12px] font-medium" htmlFor="server-address">
            {t("Server address")}
          </label>
          <Input
            id="server-address"
            autoFocus
            value={address}
            disabled={connecting}
            placeholder={platform === "win32" ? "\\\\nas\\photos" : "smb://nas.local/photos"}
            onChange={(event) => setAddress(event.target.value)}
            spellCheck={false}
          />
          <p className="text-[11.5px] text-muted-foreground">
            {platform === "win32"
              ? t("Windows will ask you to sign in if needed. After connecting, choose the photo folder to open.")
              : t("macOS will ask you to sign in if needed. After connecting, choose the photo folder to open.")}
          </p>
          {connecting ? <p className="text-[12px] text-muted-foreground">{t("Connecting to server…")}</p> : null}
          {error ? (
            <p className="rounded-md bg-destructive/10 px-2.5 py-2 text-[12px] text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          {recentServers.length > 0 ? (
            <div className="mt-2">
              <p className="eyebrow text-muted-foreground">{t("RECENT SERVERS")}</p>
              <ul className="mt-1.5 flex flex-col gap-0.5">
                {recentServers.map((server) => (
                  <li key={server} className="flex items-center gap-1">
                    <button
                      type="button"
                      className="min-w-0 flex-1 truncate rounded px-2 py-1 text-left text-[12.5px] hover:bg-accent"
                      onClick={() => setAddress(server)}
                      title={t("Use this server address")}
                    >
                      {server}
                    </button>
                    <button
                      type="button"
                      className="grid size-6 place-items-center rounded text-muted-foreground hover:bg-accent"
                      aria-label={t("Remove {server} from recent servers", { server })}
                      title={t("Remove from recent servers. The server connection isn’t changed.")}
                      onClick={() => updateSettings({ recentServers: recentServers.filter((item) => item !== server) })}
                    >
                      <X className="size-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <div className="mt-2 flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onCancel}>
              {t("Cancel")}
            </Button>
            <Button type="submit" disabled={!address.trim() || connecting}>
              {t("Connect")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
