import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@/test-utils";
import { PhotoCard } from "@/components/PhotoGrid";
import { Titlebar } from "@/components/Titlebar";
import type { StillBridge, WindowState } from "../../../shared/ipc";

function installBridge(chrome: "mac" | "windows") {
  let notify: (state: WindowState) => void = () => {};
  const bridge = {
    platform: chrome === "mac" ? "darwin" : "win32",
    chrome,
    windowAction: vi.fn(),
    windowState: vi.fn(async () => ({ maximized: false, fullscreen: false, focused: true })),
    onWindowState: vi.fn((listener: (state: WindowState) => void) => {
      notify = listener;
      return () => {};
    }),
  } as unknown as StillBridge;
  window.still = bridge;
  return { bridge, notify: (state: WindowState) => act(() => notify(state)) };
}

afterEach(() => {
  delete window.still;
});

describe("custom titlebar", () => {
  it("draws Windows controls that drive the window", async () => {
    const { bridge, notify } = installBridge("windows");
    render(<Titlebar title="Field day" detail="9 photos" />);
    expect(screen.getByTestId("titlebar-title")).toHaveTextContent("Field day");
    fireEvent.click(screen.getByRole("button", { name: "Minimize" }));
    fireEvent.click(screen.getByRole("button", { name: "Maximize" }));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(bridge.windowAction).toHaveBeenNthCalledWith(1, "minimize");
    expect(bridge.windowAction).toHaveBeenNthCalledWith(2, "toggle-maximize");
    expect(bridge.windowAction).toHaveBeenNthCalledWith(3, "close");
    notify({ maximized: true, fullscreen: false, focused: true });
    expect(screen.getByRole("button", { name: "Restore" })).toBeInTheDocument();
  });

  it("leaves room for the macOS traffic lights and draws no controls", () => {
    installBridge("mac");
    render(<Titlebar title="Field day" />);
    expect(screen.getByTestId("titlebar")).toHaveAttribute("data-chrome", "mac");
    expect(screen.queryByRole("group", { name: "Window controls" })).not.toBeInTheDocument();
  });

  it("keeps the controls out of the drag region", () => {
    installBridge("windows");
    render(<Titlebar title="Field day" />);
    expect(screen.getByTestId("titlebar")).toHaveClass("app-drag");
    expect(screen.getByRole("group", { name: "Window controls" })).toHaveClass("app-no-drag");
  });
});

describe("photo right-click menu", () => {
  function renderCard() {
    installBridge("windows");
    const actions = {
      onToggleKeep: vi.fn(),
      onToggleTrash: vi.fn(),
      onRate: vi.fn(),
      menu: { onReveal: vi.fn(), onCopyPath: vi.fn(), onPreview: vi.fn(), onFocusIndex: vi.fn(), onOpenLink: vi.fn() },
    };
    render(
      <PhotoCard
        index={4}
        name="heron.jpg"
        path="/birds/heron.jpg"
        focused={false}
        rating={2}
        mark="none"
        selected={false}
        insight={{
          path: "/birds/heron.jpg",
          label: "Grey Heron",
          level: "species",
          confidence: 0.9,
          detectorScore: 0.9,
          qualityScore: null,
          focusScore: null,
          exposureScore: null,
          subjectSizeScore: null,
          recommended: false,
          speciesCode: "graher1",
        }}
        {...actions}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("gridcell"));
    return actions;
  }

  it("offers review, file, and eBird actions drawn by the app", () => {
    const actions = renderCard();
    expect(actions.menu.onFocusIndex).toHaveBeenCalledWith(4);
    const menu = screen.getByRole("menu");
    expect(menu).toHaveTextContent("Show in File Explorer");
    fireEvent.click(screen.getByRole("menuitem", { name: /Add to Favorites/ }));
    expect(actions.onToggleKeep).toHaveBeenCalledTimes(1);
  });

  it("reveals and copies the photo's path", () => {
    const actions = renderCard();
    fireEvent.click(screen.getByRole("menuitem", { name: /Show in File Explorer/ }));
    expect(actions.menu.onReveal).toHaveBeenCalledWith("/birds/heron.jpg");
    fireEvent.contextMenu(screen.getByRole("gridcell"));
    fireEvent.click(screen.getByRole("menuitem", { name: /Copy file path/ }));
    expect(actions.menu.onCopyPath).toHaveBeenCalledWith("/birds/heron.jpg");
    fireEvent.contextMenu(screen.getByRole("gridcell"));
    fireEvent.click(screen.getByRole("menuitem", { name: /Grey Heron on eBird/ }));
    expect(actions.menu.onOpenLink).toHaveBeenCalledWith("https://ebird.org/species/graher1");
  });
});
