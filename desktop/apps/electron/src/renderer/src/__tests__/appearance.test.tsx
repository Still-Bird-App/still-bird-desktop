import { afterEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { SettingsDialog } from "@/components/SettingsDialog";
import { setLanguage } from "@/lib/i18n";
import { act, render, screen, waitFor } from "@/test-utils";
import type { Appearance } from "../../../shared/ipc";

const original = window.still;
afterEach(() => { window.still = original; });

/** A bridge whose main process holds the appearance, as the app's does. */
function bridge(saved: Appearance) {
  let current = saved;
  const appearance = vi.fn(async (next?: Appearance) => {
    if (next) current = next;
    return current;
  });
  window.still = { platform: "darwin", chrome: "mac", setLanguage: vi.fn(), appearance } as unknown as NonNullable<typeof window.still>;
  return appearance;
}

describe("appearance in Settings", () => {
  it("shows the saved choice and offers System, Light, and Dark", async () => {
    bridge("dark");
    render(<SettingsDialog open species={null} onClose={() => {}} />);
    const select = screen.getByRole("combobox", { name: "Appearance" });
    await waitFor(() => expect(select).toHaveTextContent("Dark"));
    await userEvent.click(select);
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["System", "Light", "Dark"]);
  });

  it("applies a choice through the main process", async () => {
    const appearance = bridge("system");
    render(<SettingsDialog open species={null} onClose={() => {}} />);
    const select = screen.getByRole("combobox", { name: "Appearance" });
    await waitFor(() => expect(select).toBeEnabled());
    expect(select).toHaveTextContent("System");
    await userEvent.click(select);
    await userEvent.click(screen.getByRole("option", { name: "Light" }));
    expect(appearance).toHaveBeenLastCalledWith("light");
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Appearance" })).toHaveTextContent("Light"));
  });

  it("reads in Simplified Chinese", async () => {
    bridge("system");
    render(<SettingsDialog open species={null} onClose={() => {}} />);
    act(() => setLanguage("zh-Hans"));
    const select = screen.getByRole("combobox", { name: "外观" });
    await waitFor(() => expect(select).toHaveTextContent("跟随系统"));
    expect(screen.getByText("跟随这台电脑的外观，或始终使用浅色或深色。")).toBeInTheDocument();
    await userEvent.click(select);
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["跟随系统", "浅色", "深色"]);
  });

  it("stays out of the way where no main process answers", () => {
    render(<SettingsDialog open species={null} onClose={() => {}} />);
    expect(screen.getByRole("combobox", { name: "Appearance" })).toBeDisabled();
  });
});
