import { useEffect, useState, type ReactNode } from "react";
import { Copy, Minus, Square, X } from "lucide-react";
import type { Chrome, WindowState } from "../../../shared/ipc";
import { cn } from "@/lib/utils";
import { BrandMark } from "./BrandMark";

/** Matches TITLEBAR_HEIGHT in the main process, which places the macOS traffic lights. */
export const TITLEBAR_HEIGHT = 40;

type TitlebarProps = {
  title: string;
  detail?: string | null;
  chrome?: Chrome;
};

/**
 * The window's only chrome, the same on macOS and Windows. The whole bar is a
 * drag region, so the system moves the window and maximizes it on a
 * double-click. macOS keeps its traffic lights at the left; Windows gets drawn
 * controls at the right.
 */
export function Titlebar({ title, detail, chrome = window.still?.chrome ?? "windows" }: TitlebarProps) {
  const [state, setState] = useState<WindowState>({ maximized: false, fullscreen: false, focused: true });
  useEffect(() => {
    const still = window.still;
    if (!still) return;
    let live = true;
    void still.windowState().then((next) => {
      if (live) setState(next);
    });
    const stop = still.onWindowState(setState);
    return () => {
      live = false;
      stop();
    };
  }, []);

  const trafficLights = chrome === "mac" && !state.fullscreen;
  return (
    <header
      className={cn(
        "app-drag pointer-events-auto relative z-[60] flex shrink-0 items-center border-b border-sidebar-border bg-titlebar select-none",
        !state.focused && "[&_[data-titlebar-text]]:opacity-55",
      )}
      style={{ height: TITLEBAR_HEIGHT }}
      data-testid="titlebar"
      data-chrome={chrome}
      data-window-chrome
    >
      <div className={cn("flex min-w-0 flex-1 items-center gap-2.5", trafficLights ? "pl-[84px]" : "pl-3.5")} data-titlebar-text>
        <BrandMark className="size-[18px] shrink-0" />
        <span className="text-[12.5px] font-semibold tracking-[-0.01em] text-foreground">Still Bird</span>
        {title ? (
          <>
            <span className="text-[12px] text-muted-foreground/70" aria-hidden="true">
              /
            </span>
            <span className="truncate text-[12.5px] font-medium text-foreground/85" data-testid="titlebar-title">
              {title}
            </span>
          </>
        ) : null}
        {detail ? <span className="ml-1 shrink-0 text-[11.5px] tabular-nums text-muted-foreground">{detail}</span> : null}
      </div>
      {chrome === "windows" ? <WindowControls maximized={state.maximized || state.fullscreen} /> : <div className="w-3.5" />}
    </header>
  );
}

function WindowControls({ maximized }: { maximized: boolean }) {
  const action = (name: "minimize" | "toggle-maximize" | "close") => () => window.still?.windowAction(name);
  return (
    <div className="app-no-drag flex h-full items-stretch" role="group" aria-label="Window controls">
      <ControlButton label="Minimize" onClick={action("minimize")}>
        <Minus className="size-[15px]" strokeWidth={1.4} />
      </ControlButton>
      <ControlButton label={maximized ? "Restore" : "Maximize"} onClick={action("toggle-maximize")}>
        {maximized ? (
          <Copy className="size-[13px] -scale-x-100" strokeWidth={1.4} />
        ) : (
          <Square className="size-[12px]" strokeWidth={1.4} />
        )}
      </ControlButton>
      <ControlButton label="Close" onClick={action("close")} danger>
        <X className="size-[16px]" strokeWidth={1.4} />
      </ControlButton>
    </div>
  );
}

function ControlButton({
  label,
  onClick,
  danger = false,
  children,
}: {
  label: string;
  onClick: () => void;
  danger?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      tabIndex={-1}
      onClick={onClick}
      className={cn(
        "grid w-[46px] place-items-center text-foreground/80 transition-colors duration-100 outline-none",
        danger ? "hover:bg-[#c42b1c] hover:text-white active:bg-[#c42b1c]/85" : "hover:bg-foreground/[0.07] active:bg-foreground/[0.12]",
      )}
    >
      {children}
    </button>
  );
}
