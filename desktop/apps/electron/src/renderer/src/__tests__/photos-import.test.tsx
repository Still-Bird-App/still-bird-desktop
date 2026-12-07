import { fireEvent, render, screen } from "@/test-utils";
import { expect, it, vi } from "vitest";
import { WelcomeView } from "@/components/WelcomeView";

it("offers Photos only when supported and disables it while busy", () => {
  const importPhotos = vi.fn();
  const { rerender } = render(<WelcomeView canOpen onOpen={() => {}} />);
  expect(screen.queryByRole("button", { name: "Import copies from Photos…" })).toBeNull();
  rerender(<WelcomeView canOpen onOpen={() => {}} onImportPhotos={importPhotos} />);
  fireEvent.click(screen.getByRole("button", { name: "Import copies from Photos…" }));
  expect(importPhotos).toHaveBeenCalledOnce();
  rerender(<WelcomeView canOpen={false} onOpen={() => {}} onImportPhotos={importPhotos} />);
  expect(screen.getByRole("button", { name: "Import copies from Photos…" })).toBeDisabled();
});
