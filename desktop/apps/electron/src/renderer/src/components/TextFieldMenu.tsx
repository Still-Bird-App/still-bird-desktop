import { useRef, type ReactElement } from "react";
import { ClipboardPaste, Copy, Scissors, TextSelect, Undo2 } from "lucide-react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { currentChrome } from "@/lib/platform";

/** Cut, copy, and paste for a text field, drawn by the app instead of the system. */
export function TextFieldMenu({ children }: { children: ReactElement }) {
  const mac = currentChrome() === "mac";
  const mod = (key: string) => (mac ? `⌘${key}` : `Ctrl+${key}`);
  const field = useRef<HTMLElement | null>(null);
  // The menu holds focus while open. Give it back to the field, then edit there.
  const edit = (action: "undo" | "cut" | "copy" | "paste" | "selectAll") => () => {
    window.setTimeout(() => {
      field.current?.focus();
      window.still?.edit(action);
    }, 0);
  };
  return (
    <ContextMenu modal={false}>
      <ContextMenuTrigger
        asChild
        onContextMenu={(event) => {
          field.current = event.currentTarget as HTMLElement;
        }}
      >
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent className="w-48" onCloseAutoFocus={(event) => event.preventDefault()}>
        <ContextMenuItem onSelect={edit("undo")}>
          <Undo2 />
          Undo
          <ContextMenuShortcut>{mod("Z")}</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={edit("cut")}>
          <Scissors />
          Cut
          <ContextMenuShortcut>{mod("X")}</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuItem onSelect={edit("copy")}>
          <Copy />
          Copy
          <ContextMenuShortcut>{mod("C")}</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuItem onSelect={edit("paste")}>
          <ClipboardPaste />
          Paste
          <ContextMenuShortcut>{mod("V")}</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={edit("selectAll")}>
          <TextSelect />
          Select All
          <ContextMenuShortcut>{mod("A")}</ContextMenuShortcut>
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
