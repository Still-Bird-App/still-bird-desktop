// @vitest-environment node
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, onTestFinished, describe, expect, it, vi } from "vitest";
import { Updates } from "./updates";

class FakeUpdater extends EventEmitter {
  autoDownload = true;
  autoInstallOnAppQuit = true;
  allowDowngrade = true;
  allowPrerelease = true;
  checkForUpdates = vi.fn(async () => {
    this.emit("update-available", { version: "0.2.0" });
    return { isUpdateAvailable: true, updateInfo: { version: "0.2.0", files: [], releaseDate: "" } };
  });
  downloadUpdate = vi.fn(async () => {
    this.emit("download-progress", { percent: 52 });
    this.emit("update-downloaded", { version: "0.2.0" });
    return ["verified.zip"];
  });
  quitAndInstall = vi.fn();
}

function preferenceFile() {
  const directory = mkdtempSync(join(tmpdir(), "still-updates-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, "automatic-updates-disabled");
}

function fixture(enabled = true, optOutFile = preferenceFile()) {
  const updater = new FakeUpdater();
  const publish = vi.fn(), confirm = vi.fn(async () => true), busy = vi.fn(() => false);
  const updates = new Updates(updater, "0.1.0", enabled, optOutFile, publish, confirm, busy);
  return { updater, updates, publish, confirm, busy };
}
afterEach(() => vi.useRealTimers());

describe("Electron updates", () => {
  it("automatically downloads, reports progress, and installs only after confirmation", async () => {
    const { updates, updater, publish, confirm } = fixture();
    expect(updater.autoInstallOnAppQuit).toBe(false);
    expect(updater.autoDownload).toBe(false);
    expect(updater.allowDowngrade).toBe(false);
    expect(updater.allowPrerelease).toBe(false);
    await updates.install();
    expect(confirm).not.toHaveBeenCalled();
    expect((await updates.check()).status).toBe("downloaded");
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({ status: "downloading", percent: 52 }));
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    await updates.install();
    expect(confirm).toHaveBeenCalledOnce();
    expect(updater.quitAndInstall).toHaveBeenCalledWith(false, true);
    expect(updates.snapshot().status).toBe("installing");
  });

  it("saves the preference in development without starting update checks", async () => {
    vi.useFakeTimers();
    const file = preferenceFile();
    const { updates, updater } = fixture(false, file);
    updates.start();
    expect(updates.setAutomatic(false)).toMatchObject({ status: "disabled", automatic: false });
    expect(fixture(false, file).updates.snapshot().automatic).toBe(false);
    expect(updates.setAutomatic(true)).toMatchObject({ status: "disabled", automatic: true });
    expect(fixture(false, file).updates.snapshot().automatic).toBe(true);
    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);
    expect((await updates.check()).status).toBe("disabled");
    expect((await updates.install()).status).toBe("disabled");
    expect(updater.checkForUpdates).not.toHaveBeenCalled();
    expect(updater.downloadUpdate).not.toHaveBeenCalled();
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
  });

  it("reports current when no new version is available", async () => {
    const { updates, updater } = fixture();
    updater.checkForUpdates.mockImplementationOnce(async () => {
      updater.emit("update-not-available");
      return { isUpdateAvailable: false, updateInfo: { version: "0.1.0", files: [], releaseDate: "" } };
    });
    expect((await updates.check()).status).toBe("current");
    expect(updater.downloadUpdate).not.toHaveBeenCalled();
  });

  it("coalesces checks and never replaces a ready installer", async () => {
    const { updates, updater } = fixture();
    await Promise.all([updates.check(), updates.check(), updates.check()]);
    await updates.check();
    expect(updater.checkForUpdates).toHaveBeenCalledOnce();
    expect(updater.downloadUpdate).toHaveBeenCalledOnce();
  });

  it("checks at launch and every six hours, and stops the timer", async () => {
    vi.useFakeTimers();
    const { updates, updater } = fixture();
    updater.checkForUpdates.mockRejectedValue(new Error("offline"));
    updates.start(); updates.start();
    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
    updates.stop();
    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it("remembers an opt-out on relaunch, permits manual checks, and resumes scheduling on opt-in", async () => {
    vi.useFakeTimers();
    const file = preferenceFile();
    const first = fixture(true, file);
    expect(first.updates.snapshot().automatic).toBe(true);
    first.updates.setAutomatic(false);

    const { updates, updater } = fixture(true, file);
    updater.checkForUpdates.mockImplementation(async () => {
      updater.emit("update-not-available");
      return { isUpdateAvailable: false, updateInfo: { version: "0.1.0", files: [], releaseDate: "" } };
    });
    updates.start();
    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);
    expect(updater.checkForUpdates).not.toHaveBeenCalled();
    expect(await updates.check()).toMatchObject({ automatic: false, status: "current" });
    expect(updater.checkForUpdates).toHaveBeenCalledOnce();
    updates.setAutomatic(true);
    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(3);
    expect(fixture(true, file).updates.snapshot().automatic).toBe(true);
    updates.stop();
  });

  it("keeps a downloaded update available for confirmed installation after opt-out", async () => {
    const { updates, updater, confirm } = fixture();
    await updates.check();
    expect(updates.setAutomatic(false)).toMatchObject({ automatic: false, status: "downloaded", version: "0.2.0" });
    expect(updater.autoInstallOnAppQuit).toBe(false);
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    await updates.install();
    expect(confirm).toHaveBeenCalledOnce();
    expect(updater.quitAndInstall).toHaveBeenCalledOnce();
  });

  it("skips an automatic download if disabled during the check, then downloads on manual check", async () => {
    vi.useFakeTimers();
    const { updates, updater } = fixture();
    updates.start();
    updates.setAutomatic(false);
    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);
    expect(updater.checkForUpdates).toHaveBeenCalledOnce();
    expect(updater.downloadUpdate).not.toHaveBeenCalled();
    expect(updates.snapshot().status).toBe("idle");
    expect(await updates.check()).toMatchObject({ automatic: false, status: "downloaded" });
  });

  it("recovers from missing or malformed feeds and network errors", async () => {
    const { updates, updater } = fixture();
    updater.checkForUpdates.mockImplementationOnce(async () => { updater.emit("error", new Error("404")); throw new Error("404"); });
    expect(await updates.check()).toMatchObject({ status: "error", error: "check" });
    expect((await updates.check()).status).toBe("downloaded");
  });

  it("never installs failed downloads or checksum mismatches and allows retry", async () => {
    const { updates, updater } = fixture();
    updater.downloadUpdate.mockImplementationOnce(async () => { updater.emit("error", new Error("SHA512 mismatch")); throw new Error("SHA512 mismatch"); });
    expect(await updates.check()).toMatchObject({ status: "error", error: "download" });
    await updates.install();
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    expect((await updates.check()).status).toBe("downloaded");
  });

  it("keeps the download when the user defers or photos are busy", async () => {
    const { updates, updater, confirm, busy } = fixture();
    await updates.check();
    confirm.mockResolvedValueOnce(false);
    await updates.install();
    expect(updates.snapshot().status).toBe("downloaded");
    busy.mockReturnValue(true);
    expect(await updates.install()).toMatchObject({ status: "downloaded", error: "busy" });
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    busy.mockReturnValue(false);
    await updates.install();
    expect(updater.quitAndInstall).toHaveBeenCalledOnce();
  });

  it("rechecks photo operations after confirmation and coalesces install clicks", async () => {
    const { updates, updater, confirm, busy } = fixture();
    await updates.check();
    confirm.mockImplementationOnce(async () => { busy.mockReturnValue(true); return true; });
    await Promise.all([updates.install(), updates.install()]);
    expect(confirm).toHaveBeenCalledOnce();
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    expect(updates.snapshot().error).toBe("busy");
  });

  it("reports synchronous and asynchronous installer failures without throwing", async () => {
    for (const asyncError of [true, false]) {
      const { updates, updater } = fixture();
      await updates.check();
      if (!asyncError) updater.quitAndInstall.mockImplementationOnce(() => { throw new Error("permission denied"); });
      await updates.install();
      if (asyncError) updater.emit("error", new Error("signature rejected"));
      expect(updates.snapshot()).toMatchObject({ status: "error", error: "install" });
      expect((await updates.check()).status).toBe("downloaded");
    }
  });
});
