import { existsSync, rmSync, writeFileSync } from "node:fs";
import type { AppUpdater } from "electron-updater";
import type { UpdateState } from "../shared/updates";

type Updater = Pick<AppUpdater, "on" | "autoDownload" | "autoInstallOnAppQuit" | "allowDowngrade" | "allowPrerelease" | "checkForUpdates" | "downloadUpdate" | "quitAndInstall">;

/** Main owns the feed and installer. No renderer-supplied URLs or file paths. */
export class Updates {
  private state: UpdateState;
  private checking = false;
  private confirming = false;
  private timer?: ReturnType<typeof setInterval>;

  constructor(
    private readonly updater: Updater,
    version: string,
    enabled: boolean,
    private readonly optOutFile: string,
    private readonly publish: (state: UpdateState) => void,
    private readonly confirm: () => Promise<boolean>,
    private readonly busy: () => boolean,
  ) {
    this.state = { status: enabled ? "idle" : "disabled", currentVersion: version, automatic: !existsSync(optOutFile) };
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    updater.allowDowngrade = false;
    updater.allowPrerelease = false;
    updater.on("update-available", (info) => this.set({ status: "available", version: info.version }));
    updater.on("update-not-available", () => this.set({ status: "current", version: undefined }));
    updater.on("download-progress", (progress) => this.set({ status: "downloading", percent: Math.max(0, Math.min(100, progress.percent)) }));
    updater.on("update-downloaded", (info) => this.set({ status: "downloaded", version: info.version, percent: 100 }));
    updater.on("error", () => this.fail());
  }

  snapshot(): UpdateState { return { ...this.state }; }

  start() {
    if (!this.state.automatic || this.state.status === "disabled" || this.timer) return;
    void this.check(true);
    this.timer = setInterval(() => { void this.check(true); }, 6 * 60 * 60 * 1000);
    this.timer.unref?.();
  }

  stop() { clearInterval(this.timer); this.timer = undefined; }

  setAutomatic(automatic: boolean): UpdateState {
    if (this.state.automatic === automatic) return this.snapshot();
    if (automatic) rmSync(this.optOutFile, { force: true });
    else writeFileSync(this.optOutFile, "");
    this.set({ automatic });
    if (automatic) this.start();
    else this.stop();
    return this.snapshot();
  }

  async check(automatic = false): Promise<UpdateState> {
    if (this.checking || ["disabled", "downloaded", "installing"].includes(this.state.status)) return this.snapshot();
    this.checking = true;
    this.set({ status: "checking", error: undefined, percent: undefined, version: undefined });
    try {
      const result = await this.updater.checkForUpdates();
      if (result?.isUpdateAvailable && automatic && !this.state.automatic) {
        // The user opted out while the feed request was in flight.
        this.set({ status: "idle", version: undefined });
      } else if (result?.isUpdateAvailable) {
        this.set({ status: "downloading", version: result.updateInfo.version, percent: 0 });
        await this.updater.downloadUpdate();
      }
    } catch { this.fail(); }
    finally { this.checking = false; }
    return this.snapshot();
  }

  async install(): Promise<UpdateState> {
    if (this.state.status !== "downloaded" || this.confirming) return this.snapshot();
    this.confirming = true;
    try {
      if (this.busy()) { this.set({ error: "busy" }); return this.snapshot(); }
      if (!await this.confirm()) return this.snapshot();
      // Work can start while the confirmation dialog is open.
      if (this.busy()) { this.set({ error: "busy" }); return this.snapshot(); }
      this.set({ status: "installing", error: undefined });
      this.updater.quitAndInstall(false, true);
    } catch { this.fail(); }
    finally { this.confirming = false; }
    return this.snapshot();
  }

  private fail() {
    if (this.state.status === "error") return;
    const error = this.state.status === "installing" ? "install"
      : ["downloading", "downloaded"].includes(this.state.status) ? "download" : "check";
    this.set({ status: "error", error, percent: undefined });
  }

  private set(patch: Partial<UpdateState>) {
    this.state = { ...this.state, ...patch };
    this.publish(this.snapshot());
  }
}
