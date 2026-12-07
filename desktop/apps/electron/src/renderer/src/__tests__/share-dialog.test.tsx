import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ShareDialog } from "@/components/ShareDialog";
import { resetSettings, settings } from "@/lib/settings";

beforeEach(() => {
  localStorage.clear();
  resetSettings();
});
afterEach(cleanup);

const open = () => render(<ShareDialog name="heron.JPG" facts={{}} busy={false} onSave={vi.fn()} onCopy={vi.fn()} onClose={vi.fn()} />);

it("leaves the website and QR code off a share card until someone asks for them, then remembers", async () => {
  const first = open();
  const appInfo = screen.getByLabelText("App name and icon");
  const website = screen.getByLabelText("Website and QR code");
  expect(appInfo).toBeChecked();
  expect(website).not.toBeChecked();
  await userEvent.click(website);
  expect(website).toBeChecked();
  expect(settings()).toMatchObject({ shareAppInfo: true, shareWebsite: true });
  expect(JSON.parse(localStorage.getItem("still.settings")!)).toMatchObject({ shareWebsite: true });
  first.unmount();

  const second = open();
  expect(screen.getByLabelText("Website and QR code")).toBeChecked();
  // The website goes with the app's name: without the name it can't be chosen.
  await userEvent.click(screen.getByLabelText("App name and icon"));
  expect(screen.getByLabelText("Website and QR code")).toBeDisabled();
  expect(screen.getByLabelText("Website and QR code")).not.toBeChecked();
  expect(settings()).toMatchObject({ shareAppInfo: false, shareWebsite: true });
  second.unmount();

  open();
  expect(screen.getByLabelText("App name and icon")).not.toBeChecked();
});
