import { useCallback, useEffect, useRef, useState, type PointerEvent, type WheelEvent } from "react";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** The Mac preview's range: fit to 300%, with double-click jumping to 200%. */
export const ZOOM_MIN = 1;
export const ZOOM_MAX = 3;
export const SMART_ZOOM = 2;

export function clampZoom(value: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Number.isFinite(value) ? value : ZOOM_MIN));
}

/** One wheel notch or trackpad swipe, scaled like the Mac preview. */
export function zoomAfterWheel(current: number, deltaY: number, deltaMode = 0): number {
  const pixels = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY;
  return clampZoom(current * Math.exp(-pixels / 300));
}

/**
 * Keep the point under the pointer still while zooming. `offset` is the image's
 * translation from centered; `pointer` is relative to the frame's center.
 */
export function offsetAfterZoom(
  offset: { x: number; y: number },
  pointer: { x: number; y: number },
  from: number,
  to: number,
): { x: number; y: number } {
  const ratio = to / from;
  return { x: pointer.x - (pointer.x - offset.x) * ratio, y: pointer.y - (pointer.y - offset.y) * ratio };
}

/** The photo's fitted rectangle inside a frame, for `object-contain`. */
export function fittedRect(frame: { width: number; height: number }, image: { width: number; height: number }) {
  if (!frame.width || !frame.height || !image.width || !image.height) return { x: 0, y: 0, width: 0, height: 0 };
  const scale = Math.min(frame.width / image.width, frame.height / image.height);
  const width = image.width * scale;
  const height = image.height * scale;
  return { x: (frame.width - width) / 2, y: (frame.height - height) / 2, width, height };
}

/** Pan only as far as the zoomed photo still covers the frame. */
function clampOffset(offset: { x: number; y: number }, zoom: number, fitted: { width: number; height: number }, frame: { width: number; height: number }) {
  const maxX = Math.max(0, (fitted.width * zoom - frame.width) / 2);
  const maxY = Math.max(0, (fitted.height * zoom - frame.height) / 2);
  return { x: Math.min(maxX, Math.max(-maxX, offset.x)), y: Math.min(maxY, Math.max(-maxY, offset.y)) };
}

type ZoomableImageProps = {
  src: string;
  alt: string;
  /** Controlled zoom, shared by every photo in a comparison. */
  zoom?: number;
  onZoomChange?: (zoom: number) => void;
  /** `[x, y, width, height]` fractions of the upright photo. */
  birdBox?: readonly [number, number, number, number] | null;
  onDetailPoint?: (x: number, y: number) => void;
  className?: string;
  /** Dark well (preview) or the app's photo well (comparison). */
  tone?: "dark" | "light";
};

/**
 * Scroll or pinch to zoom toward the pointer, drag to pan, double-click to
 * toggle 200%. The bird outline stays one screen pixel wide at any zoom.
 */
export function ZoomableImage({ src, alt, zoom: controlled, onZoomChange, birdBox, onDetailPoint, className, tone = "dark" }: ZoomableImageProps) {
  const frameRef = useRef<HTMLDivElement>(null);
  const [ownZoom, setOwnZoom] = useState(ZOOM_MIN);
  const zoom = controlled ?? ownZoom;
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [frame, setFrame] = useState({ width: 0, height: 0 });
  const [natural, setNatural] = useState({ width: 0, height: 0 });
  const drag = useRef<{ x: number; y: number; start: { x: number; y: number } } | null>(null);
  const fitted = fittedRect(frame, natural);

  // Dialogs mount their content after the first effects run, so measure through a callback ref.
  const observer = useRef<ResizeObserver | null>(null);
  const unblockWheel = useRef<(() => void) | null>(null);
  const setFrameElement = useCallback((element: HTMLDivElement | null) => {
    frameRef.current = element;
    observer.current?.disconnect();
    observer.current = null;
    unblockWheel.current?.();
    unblockWheel.current = null;
    if (!element) return;
    // React's wheel listener is passive; this one keeps a surrounding list from scrolling while zooming.
    const block = (event: globalThis.WheelEvent) => event.preventDefault();
    element.addEventListener("wheel", block, { passive: false });
    unblockWheel.current = () => element.removeEventListener("wheel", block);
    const measure = () => setFrame({ width: element.clientWidth, height: element.clientHeight });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    observer.current = new ResizeObserver(measure);
    observer.current.observe(element);
  }, []);

  // A new photo starts fitted.
  useEffect(() => {
    setOffset({ x: 0, y: 0 });
    if (controlled === undefined) setOwnZoom(ZOOM_MIN);
  }, [src, controlled === undefined]);

  useEffect(() => {
    setOffset((current) => (zoom <= ZOOM_MIN ? { x: 0, y: 0 } : clampOffset(current, zoom, fitted, frame)));
  }, [zoom, fitted.width, fitted.height, frame.width, frame.height]);

  function applyZoom(next: number, pointer?: { x: number; y: number }) {
    const clamped = clampZoom(next);
    if (clamped === zoom) return;
    if (pointer) setOffset((current) => clampOffset(offsetAfterZoom(current, pointer, zoom, clamped), clamped, fitted, frame));
    if (controlled === undefined) setOwnZoom(clamped);
    onZoomChange?.(clamped);
  }

  function pointerFromCenter(clientX: number, clientY: number) {
    const rect = frameRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return { x: clientX - rect.left - rect.width / 2, y: clientY - rect.top - rect.height / 2 };
  }

  function onWheel(event: WheelEvent<HTMLDivElement>) {
    // Ctrl+wheel is a trackpad pinch in Chromium; plain wheel zooms too, like the Mac preview.
    event.preventDefault();
    applyZoom(zoomAfterWheel(zoom, event.deltaY, event.deltaMode), pointerFromCenter(event.clientX, event.clientY));
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (zoom <= ZOOM_MIN || event.button !== 0) return;
    drag.current = { x: event.clientX, y: event.clientY, start: offset };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current) return;
    const next = { x: current.start.x + event.clientX - current.x, y: current.start.y + event.clientY - current.y };
    setOffset(clampOffset(next, zoom, fitted, frame));
  }

  function endDrag() {
    drag.current = null;
  }


  const outline =
    birdBox && fitted.width > 0
      ? {
          left: fitted.x + birdBox[0] * fitted.width,
          top: fitted.y + birdBox[1] * fitted.height,
          width: birdBox[2] * fitted.width,
          height: birdBox[3] * fitted.height,
        }
      : null;

  return (
    <div
      ref={setFrameElement}
      className={cn(
        "relative size-full touch-none overscroll-contain overflow-hidden select-none",
        zoom > ZOOM_MIN ? "cursor-grab active:cursor-grabbing" : "cursor-zoom-in",
        tone === "light" && "bg-photo-well",
        className,
      )}
      onWheel={onWheel}
      onDoubleClick={(event) => {
        const pointer = pointerFromCenter(event.clientX, event.clientY);
        if (onDetailPoint && fitted.width && fitted.height) {
          const clamp = (value: number) => Math.max(0, Math.min(1, value));
          onDetailPoint(clamp(0.5 + (pointer.x - offset.x) / (fitted.width * zoom)),
            clamp(0.5 + (pointer.y - offset.y) / (fitted.height * zoom)));
        } else applyZoom(zoom > ZOOM_MIN ? ZOOM_MIN : SMART_ZOOM, pointer);
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      data-zoom={zoom.toFixed(2)}
      aria-label={t("{name}, zoom {percent}%", { name: alt, percent: Math.round(zoom * 100) })}
      role="img"
    >
      <div
        className="absolute inset-0 origin-center will-change-transform"
        style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${zoom})` }}
      >
        <img
          className="absolute inset-0 size-full object-contain"
          src={src}
          alt=""
          draggable={false}
          onLoad={(event) => setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
        />
        {outline ? (
          <span
            className="pointer-events-none absolute rounded-[3px] border-[#f2c94c] shadow-[0_0_3px_rgb(0_0_0/0.7)]"
            style={{ ...outline, borderWidth: 2 / zoom }}
            data-testid="bird-outline"
            aria-hidden="true"
          />
        ) : null}
      </div>
    </div>
  );
}
