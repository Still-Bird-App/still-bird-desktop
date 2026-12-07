import type { ReactElement } from "react";
import { render as baseRender, type RenderOptions } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";

export * from "@testing-library/react";

/** Render inside the providers the window mounts in main.tsx. */
export function render(ui: ReactElement, options?: RenderOptions) {
  return baseRender(ui, { wrapper: ({ children }) => <TooltipProvider>{children}</TooltipProvider>, ...options });
}

/** Pick an item from a shadcn Select, the way a pointer user would. */
export async function chooseOption(label: string, option: string) {
  const { screen } = await import("@testing-library/react");
  const { default: userEvent } = await import("@testing-library/user-event");
  const user = userEvent.setup();
  await user.click(screen.getByRole("combobox", { name: label }));
  await user.click(await screen.findByRole("option", { name: option }));
}

/** Pick an analysis mode from the sidebar's Smart recognition menu. */
export async function chooseSmartRecognition(item: "Find best shots" | "Bird identification" | "Both") {
  const { screen } = await import("@testing-library/react");
  const { default: userEvent } = await import("@testing-library/user-event");
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Smart recognition" }));
  await user.click(await screen.findByRole("menuitem", { name: item }));
}
