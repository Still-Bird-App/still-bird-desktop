import { fireEvent, render, screen } from "@testing-library/react";
import type { CSSProperties } from "react";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

// jsdom has no layout: every dialog measures 500 × 300 when a drag starts, and its contents nothing.
const offsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth")!;
const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight")!;
const isDialog = (node: HTMLElement) => /dialog-content$/.test(node.dataset.slot ?? "");
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get(this: HTMLElement) { return isDialog(this) ? 500 : 0; } });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get(this: HTMLElement) { return isDialog(this) ? 300 : 0; } });
});
afterAll(() => {
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", offsetWidth);
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", offsetHeight);
});
beforeEach(() => localStorage.removeItem("still.dialogSizes"));

const COLUMN: CSSProperties = { display: "flex", flexDirection: "column" };

function Sheet({ open = true, sizeKey, style }: { open?: boolean; sizeKey?: string; style?: CSSProperties }) {
  return (
    <Dialog open={open}>
      <DialogContent sizeKey={sizeKey} style={style}>
        <DialogTitle>Share photo</DialogTitle>
        <DialogDescription>Card preview</DialogDescription>
      </DialogContent>
    </Dialog>
  );
}

function handle(name: string): Element {
  const found = screen.getByRole("dialog").querySelector(`[data-dialog-resize="${name}"]`);
  if (!found) throw new Error(`No ${name} resize handle`);
  return found;
}

function drag(name: string, dx: number, dy: number) {
  const target = handle(name);
  fireEvent.pointerDown(target, { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
  fireEvent.pointerMove(window, { pointerId: 1, clientX: 100 + dx, clientY: 100 + dy, buttons: 1 });
  fireEvent.pointerUp(window, { pointerId: 1, clientX: 100 + dx, clientY: 100 + dy });
}

describe("resizable dialogs", () => {
  it("resizes from every edge and corner, keeping the dialog centered", () => {
    render(<Sheet style={COLUMN} />);
    const dialog = screen.getByRole("dialog");
    expect([...dialog.querySelectorAll("[data-dialog-resize]")].map((node) => node.getAttribute("data-dialog-resize")).sort()).toEqual(
      ["bottom", "bottom-left", "bottom-right", "left", "right", "top", "top-left", "top-right"],
    );
    // Handles are pointer targets only: nothing new to tab to or announce.
    for (const node of dialog.querySelectorAll("[data-dialog-resize]")) {
      expect(node).toHaveAttribute("aria-hidden", "true");
      expect(node).not.toHaveAttribute("tabindex");
    }

    drag("right", 40, 25);
    // Dragging an edge moves only its own axis; both sides move, so the size changes twice as much.
    expect(dialog.style.width).toBe("580px");
    expect(dialog.style.height).toBe("");
    // Never wider or taller than the window allows, even after the window shrinks.
    expect(dialog.style.maxWidth).toMatch(/100vw/);

    drag("top-left", 30, 20);
    expect(dialog.style.width).toBe("440px");
    expect(dialog.style.height).toBe("260px");
    expect(dialog.style.maxHeight).toMatch(/100vh/);
  });

  it("reopens at the remembered size and returns to its own size on double-click", () => {
    const first = render(<Sheet sizeKey="share" style={COLUMN} />);
    drag("bottom-right", 100, 50);
    expect(screen.getByRole("dialog").style.width).toBe("700px");
    expect(JSON.parse(localStorage.getItem("still.dialogSizes")!)).toEqual({ share: { width: 700, height: 400 } });
    first.unmount();

    render(<Sheet sizeKey="share" style={COLUMN} />);
    const dialog = screen.getByRole("dialog");
    expect(dialog.style.width).toBe("700px");
    expect(dialog.style.height).toBe("400px");

    fireEvent.doubleClick(handle("bottom"));
    expect(dialog.style.width).toBe("");
    expect(dialog.style.height).toBe("");
    expect(localStorage.getItem("still.dialogSizes")).toBe("{}");
  });

  it("ignores a click on an edge, so the dialog keeps following the window size", () => {
    render(<Sheet sizeKey="share" style={COLUMN} />);
    drag("right", 2, 1);
    expect(screen.getByRole("dialog").style.width).toBe("");
    expect(localStorage.getItem("still.dialogSizes")).toBeNull();
  });

  it("forgets the size of a dialog without a key when it closes", () => {
    const view = render(<Sheet style={COLUMN} />);
    drag("left", -50, 0);
    expect(screen.getByRole("dialog").style.width).toBe("600px");
    view.rerender(<Sheet open={false} style={COLUMN} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    view.rerender(<Sheet style={COLUMN} />);
    expect(screen.getByRole("dialog").style.width).toBe("");
  });

  it("keeps a remembered size for a dialog that stays mounted between openings", () => {
    const view = render(<Sheet sizeKey="settings" style={COLUMN} />);
    drag("left", -50, 0);
    view.rerender(<Sheet open={false} sizeKey="settings" style={COLUMN} />);
    view.rerender(<Sheet sizeKey="settings" style={COLUMN} />);
    expect(screen.getByRole("dialog").style.width).toBe("600px");
  });

  it("lets a dialog sized by its content grow taller without cutting the content off", () => {
    render(<Sheet />);
    const dialog = screen.getByRole("dialog");
    drag("bottom", 0, 60);
    expect(dialog.style.height).toBe("");
    expect(dialog.style.alignContent).toBe("start");
  });

  it("resizes confirmations too", () => {
    render(
      <AlertDialog open>
        <AlertDialogContent>
          <AlertDialogTitle>Move 3 photos to Trash?</AlertDialogTitle>
          <AlertDialogDescription>You can undo this.</AlertDialogDescription>
        </AlertDialogContent>
      </AlertDialog>,
    );
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.querySelectorAll("[data-dialog-resize]")).toHaveLength(8);
    fireEvent.pointerDown(dialog.querySelector('[data-dialog-resize="right"]')!, { button: 0, pointerId: 1, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 30, clientY: 0, buttons: 1 });
    expect(document.documentElement).toHaveAttribute("data-dialog-resizing");
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 30, clientY: 0 });
    expect(document.documentElement).not.toHaveAttribute("data-dialog-resizing");
    expect(dialog.style.width).toBe("560px");
  });
});
