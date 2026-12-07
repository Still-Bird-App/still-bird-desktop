import userEvent from "@testing-library/user-event";
import { render, screen, waitFor, within } from "@/test-utils";
import { expect, it, vi } from "vitest";
import { App } from "@/App";
import { settings, updateSettings } from "@/lib/settings";
import type { FolderBrowser } from "@/model/browse";

it("switches through history, persists recency and preserves the library when an open fails", async () => {
  const user = userEvent.setup();
  updateSettings({ recentFolders: ["/older", "/missing"] });
  const scanFolder = vi.fn(async (path: string) => {
    if (path === "/missing") throw new Error("Folder is unavailable");
    return { photos: [], reviewWarning: null };
  });
  const browser: FolderBrowser = {
    startupFolder: async () => "/current",
    pickFolder: vi.fn(async () => null),
    scanFolder,
    thumbnail: async () => ({ jpegBase64: "", width: 1, height: 1 }),
  };
  render(<App browser={browser} />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Change folder" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Change folder" }));
  await user.click(await screen.findByTitle("/older"));
  await waitFor(() => expect(settings().recentFolders).toEqual(["/older", "/current", "/missing"]));
  expect(scanFolder).toHaveBeenLastCalledWith("/older", expect.any(Function));
  expect(JSON.parse(localStorage.getItem("still.settings")!).recentFolders).toEqual(["/older", "/current", "/missing"]);
  expect(browser.pickFolder).not.toHaveBeenCalled();

  await user.click(screen.getByRole("button", { name: "Change folder" }));
  await user.click(await screen.findByTitle("/missing"));
  expect(await screen.findByText("Folder is unavailable")).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("button", { name: "Change folder" })).toBeEnabled());
  expect(settings().recentFolders).toEqual(["/older", "/current", "/missing"]);
  await user.click(screen.getByRole("button", { name: "Change folder" }));
  expect(screen.queryByTitle("/older")).not.toBeInTheDocument();
  await user.click(await screen.findByRole("menuitem", { name: "Choose another folder…" }));
  expect(browser.pickFolder).toHaveBeenCalledOnce();
  expect(scanFolder).toHaveBeenCalledTimes(3);
});

it("returns to the welcome page from the logo and reopens the retained library or history", async () => {
  const user = userEvent.setup();
  const scanFolder = vi.fn(async () => ({ photos: [], reviewWarning: null }));
  const browser: FolderBrowser = {
    startupFolder: async () => "/current",
    pickFolder: async () => null,
    scanFolder,
    thumbnail: async () => ({ jpegBase64: "", width: 1, height: 1 }),
  };
  render(<App browser={browser} />);
  await waitFor(() => expect(settings().recentFolders).toEqual(["/current"]));
  const home = screen.getByRole("button", { name: "Back to home" });
  await waitFor(() => expect(home).toBeEnabled());
  home.focus();
  await user.keyboard("{Enter}");
  expect(screen.getByRole("button", { name: "Open a bird photo folder" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Smart recognition" })).toBeDisabled();
  expect(settings().recentFolders).toEqual(["/current"]);
  await user.click(screen.getByRole("button", { name: "All photos" }));
  expect(screen.queryByRole("button", { name: "Open a bird photo folder" })).not.toBeInTheDocument();
  expect(scanFolder).toHaveBeenCalledOnce();
  await user.click(home);
  const history = screen.getByRole("region", { name: "Recent folders" });
  await user.click(within(history).getByTitle("/current"));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Open a bird photo folder" })).not.toBeInTheDocument());
  expect(scanFolder).toHaveBeenCalledTimes(2);
});
