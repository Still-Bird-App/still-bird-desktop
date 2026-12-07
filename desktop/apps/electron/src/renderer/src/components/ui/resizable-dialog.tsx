import * as React from "react"
import { cn } from "@/lib/utils"
import {
  chosenAfterDrag,
  DIALOG_MARGIN,
  DIALOG_MIN_SIZE,
  resizedDialog,
  storeDialogSize,
  storedDialogSize,
  type ChosenSize,
  type DialogSize,
  type ResizeEdge,
  type SizeLimits,
} from "@/lib/dialogSize"

type Handle = ResizeEdge & { name: string; cursor: string; className: string }

/** Edges straddle the border, like a native window's; corners sit on top of them. */
const HANDLES: Handle[] = [
  { name: "top", x: 0, y: -1, cursor: "ns-resize", className: "inset-x-3 -top-[5px] h-[10px]" },
  { name: "bottom", x: 0, y: 1, cursor: "ns-resize", className: "inset-x-3 -bottom-[5px] h-[10px]" },
  { name: "left", x: -1, y: 0, cursor: "ew-resize", className: "inset-y-3 -left-[5px] w-[10px]" },
  { name: "right", x: 1, y: 0, cursor: "ew-resize", className: "inset-y-3 -right-[5px] w-[10px]" },
  { name: "top-left", x: -1, y: -1, cursor: "nwse-resize", className: "-top-[5px] -left-[5px] size-[17px]" },
  { name: "top-right", x: 1, y: -1, cursor: "nesw-resize", className: "-top-[5px] -right-[5px] size-[17px]" },
  { name: "bottom-left", x: -1, y: 1, cursor: "nesw-resize", className: "-bottom-[5px] -left-[5px] size-[17px]" },
  { name: "bottom-right", x: 1, y: 1, cursor: "nwse-resize", className: "-right-[5px] -bottom-[5px] size-[17px]" },
]

/** The same bounds as the drag limits, so a smaller window shrinks a resized dialog too. */
const MAX_WIDTH = `calc(100vw - ${2 * DIALOG_MARGIN}px)`
const MAX_HEIGHT = `calc(100vh - var(--titlebar-height) - ${2 * DIALOG_MARGIN}px)`

const px = (value: string) => Number.parseFloat(value) || 0

/**
 * The least height of a column dialog: its fixed parts at their size and its
 * flexible parts (a photo, a list) at their minimum, so nothing spills out.
 */
function columnMinHeight(node: HTMLElement, style: CSSStyleDeclaration): number {
  if (!style.flexDirection.startsWith("column")) return 0
  let height = px(style.paddingTop) + px(style.paddingBottom) + px(style.borderTopWidth) + px(style.borderBottomWidth)
  let items = 0
  for (const child of Array.from(node.children)) {
    if (!(child instanceof HTMLElement)) continue
    const item = getComputedStyle(child)
    if (item.position === "absolute" || item.position === "fixed" || item.display === "none") continue
    items += 1
    height += (px(item.flexGrow) > 0 ? px(item.minHeight) : child.offsetHeight) + px(item.marginTop) + px(item.marginBottom)
  }
  return height + Math.max(0, items - 1) * px(style.rowGap)
}

function limitsFor(node: HTMLElement, fills: boolean, start: DialogSize): SizeLimits {
  const style = getComputedStyle(node)
  const titlebar = px(getComputedStyle(document.documentElement).getPropertyValue("--titlebar-height"))
  return {
    // A dialog's own CSS minimum wins. Otherwise it shrinks to DIALOG_MIN_SIZE, or stays as small as it opened.
    minWidth: Math.max(px(style.minWidth), Math.min(DIALOG_MIN_SIZE.width, start.width)),
    // A dialog sized by its content is never shorter than that content, so only a column needs measuring.
    minHeight: fills
      ? Math.max(px(style.minHeight), columnMinHeight(node, style), Math.min(DIALOG_MIN_SIZE.height, start.height))
      : Math.min(DIALOG_MIN_SIZE.height, start.height),
    maxWidth: window.innerWidth - 2 * DIALOG_MARGIN,
    maxHeight: window.innerHeight - titlebar - 2 * DIALOG_MARGIN,
  }
}

/** One ref for a component's own ref and the one its caller passed in. Memoize the result. */
export function composeRefs<T>(...refs: Array<React.Ref<T> | undefined>): React.RefCallback<T> {
  return (value: T | null) => {
    for (const ref of refs) {
      if (typeof ref === "function") ref(value)
      else if (ref) ref.current = value
    }
  }
}

/**
 * Drag any edge or corner of a dialog to resize it. The dialog stays centered
 * below the titlebar, so it grows on both sides and the dragged edge follows
 * the pointer. A column dialog (`flex-col`) gets the dragged height and its
 * flexible part fills it; any other dialog grows taller but never shorter
 * than its content. With a `sizeKey`, the dialog reopens at the chosen size.
 * Double-click an edge to return to the dialog's own size.
 */
export function useResizableDialog(sizeKey?: string) {
  const [node, setNode] = React.useState<HTMLElement | null>(null)
  const [fills, setFills] = React.useState<boolean | null>(null)
  const [size, setSize] = React.useState<ChosenSize | null>(null)
  const stopDrag = React.useRef<(() => void) | null>(null)
  const ref = React.useCallback((element: HTMLElement | null) => setNode(element), [])

  // Each time the dialog opens, before it paints.
  React.useLayoutEffect(() => {
    if (!node) return
    setFills(getComputedStyle(node).display === "flex")
    setSize(sizeKey ? storedDialogSize(sizeKey) : null)
    return () => {
      stopDrag.current?.()
      setFills(null)
      setSize(null)
    }
  }, [node, sizeKey])

  function startResize(event: React.PointerEvent<HTMLElement>, handle: Handle) {
    if (event.button !== 0 || !node || fills === null) return
    stopDrag.current?.()
    const start = { width: node.offsetWidth, height: node.offsetHeight }
    const limits = limitsFor(node, fills, start)
    const initial = size
    let chosen = initial
    const { pointerId, clientX, clientY } = event
    const root = document.documentElement
    root.style.setProperty("--dialog-resize-cursor", handle.cursor)
    root.setAttribute("data-dialog-resizing", "")
    event.currentTarget.setPointerCapture(pointerId)

    const stop = () => {
      window.removeEventListener("pointermove", move)
      window.removeEventListener("pointerup", end)
      window.removeEventListener("pointercancel", end)
      root.removeAttribute("data-dialog-resizing")
      root.style.removeProperty("--dialog-resize-cursor")
      stopDrag.current = null
    }
    function end(ended: PointerEvent) {
      if (ended.pointerId !== pointerId) return
      stop()
      if (sizeKey && chosen !== initial) storeDialogSize(sizeKey, chosen)
    }
    let moving = false
    function move(moved: PointerEvent) {
      if (moved.pointerId !== pointerId) return
      // The button came up somewhere the release never reached.
      if (moved.pointerType === "mouse" && moved.buttons === 0) return end(moved)
      const dx = moved.clientX - clientX
      const dy = moved.clientY - clientY
      // A click, or a double-click to reset, doesn't pin the dialog at its current size.
      if (!moving && Math.abs(dx) < 3 && Math.abs(dy) < 3) return
      moving = true
      chosen = chosenAfterDrag(initial, handle, resizedDialog(start, handle, dx, dy, limits))
      setSize(chosen)
    }
    window.addEventListener("pointermove", move)
    window.addEventListener("pointerup", end)
    window.addEventListener("pointercancel", end)
    stopDrag.current = stop
  }

  function reset() {
    setSize(null)
    if (sizeKey) storeDialogSize(sizeKey, null)
  }

  let style: React.CSSProperties | undefined
  if (size && fills !== null) {
    style = {}
    if (size.width) Object.assign(style, { width: size.width, maxWidth: MAX_WIDTH })
    if (size.height) {
      Object.assign(
        style,
        fills
          ? { height: size.height, maxHeight: MAX_HEIGHT }
          : { minHeight: `min(${size.height}px, ${MAX_HEIGHT})`, alignContent: "start" },
      )
    }
  }

  const handles = HANDLES.map((handle) => (
    <div
      key={handle.name}
      aria-hidden="true"
      data-dialog-resize={handle.name}
      className={cn("absolute z-50 touch-none", handle.className)}
      style={{ cursor: handle.cursor }}
      onPointerDown={(event) => startResize(event, handle)}
      // Keep focus where it is and start no text selection.
      onMouseDown={(event) => event.preventDefault()}
      onDoubleClick={reset}
    />
  ))

  return { ref, style, handles }
}
