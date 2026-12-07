import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SoftwareUpdate } from "../components/SoftwareUpdate";
import type { StillBridge } from "../../../shared/ipc";
import type { UpdateState } from "../../../shared/updates";
import { setLanguage } from "../lib/i18n";

afterEach(() => { delete window.still; });
function fixture(status: UpdateState["status"]) {
  const initial: UpdateState = { status, automatic: true, currentVersion: "0.1.0", version: "0.2.0", percent: 50 };
  let listener: (state: UpdateState) => void = () => {};
  const off = vi.fn();
  const update = vi.fn(async () => initial);
  window.still = { update, onUpdate: (cb: (state: UpdateState) => void) => { listener = cb; return off; }, setLanguage: vi.fn(), openExternal: vi.fn(async () => {}) } as unknown as StillBridge;
  return { initial, update, emit: (state: UpdateState) => act(() => listener(state)), off };
}
it("shows progress and restart availability from live events, and cleans up listeners", async () => {
  const { update, emit, off } = fixture("downloading");
  const view = render(<SoftwareUpdate compact />);
  expect(await screen.findByText("Downloading version 0.2.0… 50%")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Check for updates" })).toBeDisabled();
  emit({ status: "downloaded", automatic: true, currentVersion: "0.1.0", version: "0.2.0" });
  fireEvent.click(screen.getByRole("button", { name: "Restart and install" }));
  await waitFor(() => expect(update).toHaveBeenCalledWith("install"));
  view.unmount(); expect(off).toHaveBeenCalledOnce();
});
it("offers retry and website fallback for update errors", async () => {
  const { update } = fixture("error");
  render(<SoftwareUpdate />);
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  await waitFor(() => expect(update).toHaveBeenCalledWith("check"));
  fireEvent.click(screen.getByRole("button", { name: "Download from website" }));
  expect(window.still?.openExternal).toHaveBeenCalledWith("https://stillbird.app/");
});
it("shows the localized preference while checks are disabled in development", async () => {
  const { initial, update } = fixture("disabled");
  setLanguage("zh-Hans");
  render(<SoftwareUpdate />);
  const toggle = await screen.findByRole("checkbox", { name: "自动检查并下载更新" });
  expect(toggle).toBeChecked();
  expect(toggle).toBeEnabled();
  expect(screen.getByRole("button", { name: "检查更新" })).toBeDisabled();
  expect(screen.getByText("仅安装版 macOS 和 Windows 应用可以检查更新。")).toBeInTheDocument();
  update.mockResolvedValueOnce({ ...initial, automatic: false });
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle).not.toBeChecked());
  expect(update).toHaveBeenCalledWith("disableAutomatic");
});
it("hides the idle banner but keeps manual checks in settings", async () => {
  const { update } = fixture("idle");
  const view = render(<SoftwareUpdate compact />);
  await waitFor(() => expect(update).toHaveBeenCalledWith("status"));
  expect(screen.queryByRole("region")).not.toBeInTheDocument();
  view.rerender(<SoftwareUpdate />);
  expect(await screen.findByRole("button", { name: "Check for updates" })).toBeEnabled();
});

it("toggles automatic updates in settings and keeps manual check available", async () => {
  const { initial, update } = fixture("idle");
  render(<SoftwareUpdate />);
  const toggle = await screen.findByRole("checkbox", { name: "Automatically check for and download updates" });
  expect(toggle).toBeChecked();
  update.mockResolvedValueOnce({ ...initial, automatic: false });
  fireEvent.click(toggle);
  expect(await screen.findByText("Automatic updates are off.")).toBeVisible();
  expect(toggle).not.toBeChecked();
  expect(update).toHaveBeenCalledWith("disableAutomatic");
  expect(screen.getByRole("button", { name: "Check for updates" })).toBeEnabled();
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle).toBeChecked());
  expect(update).toHaveBeenCalledWith("enableAutomatic");
});
