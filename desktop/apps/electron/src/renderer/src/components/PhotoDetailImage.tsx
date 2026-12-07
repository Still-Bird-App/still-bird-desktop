import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { errorMessage, thumbnailUrl, type DetailRegion, type RegionLoader, type RegionPreview } from "@/model/browse";
import { t } from "@/lib/i18n";

export function pointRegion(x: number, y: number): DetailRegion {
  const epsilon = 0.000001;
  const start = (value: number) => Math.max(0, Math.min(1 - epsilon, value - epsilon / 2));
  return [start(x), start(y), epsilon, epsilon];
}

export function detailLabel(detail: RegionPreview): string {
  const size = `${detail.sourceWidth}×${detail.sourceHeight}`;
  return detail.source === "original"
    ? t("1:1 original ({size})", { size })
    : t("1:1 RAW embedded preview ({size})", { size });
}

/** One source pixel per display pixel, including Retina. Drag releases request a
 * new bounded patch; transient moves translate the current patch without scaling.
 * Mount by photo/target so outstanding requests can never populate a new photo. */
export function PhotoDetailImage({ path, alt, region: initial, loadRegion, onFit }: {
  path: string;
  alt: string;
  region: DetailRegion;
  loadRegion: RegionLoader;
  onFit?: () => void;
}) {
  const [region, setRegion] = useState(initial);
  const [frame, setFrame] = useState({ width: 0, height: 0, ratio: 1 });
  const [loaded, setLoaded] = useState<{ detail: RegionPreview; url: string; region: DetailRegion } | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(true);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number } | null>(null);
  const observer = useRef<ResizeObserver | null>(null);
  const measure = useCallback((element: HTMLDivElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!element) return;
    const update = () => setFrame({ width: element.clientWidth, height: element.clientHeight, ratio: window.devicePixelRatio || 1 });
    update();
    if (typeof ResizeObserver !== "undefined") {
      observer.current = new ResizeObserver(update);
      observer.current.observe(element);
    }
  }, []);

  useEffect(() => {
    if (!frame.width || !frame.height) return;
    let cancelled = false;
    setPending(true);
    setError("");
    const side = (value: number) => Math.max(1, Math.min(4096, Math.ceil(value * frame.ratio)));
    loadRegion(path, region, [side(frame.width), side(frame.height)]).then(
      (detail) => {
        if (cancelled) return;
        setLoaded({ detail, url: thumbnailUrl(detail), region });
        setOffset({ x: 0, y: 0 });
        setPending(false);
      },
      (reason: unknown) => {
        if (cancelled) return;
        setError(errorMessage(reason));
        setPending(false);
      },
    );
    return () => { cancelled = true; };
  }, [path, region, loadRegion, frame.width, frame.height, frame.ratio]);

  function endDrag(event: PointerEvent<HTMLDivElement>, cancel = false) {
    const start = drag.current;
    drag.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    if (!start || !loaded) return;
    if (cancel) { setOffset({ x: 0, y: 0 }); return; }
    const { detail, region: shown } = loaded;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (dx === 0 && dy === 0) return;
    setRegion(pointRegion(shown[0] + shown[2] / 2 - dx * frame.ratio / detail.sourceWidth,
      shown[1] + shown[3] / 2 - dy * frame.ratio / detail.sourceHeight));
  }

  const detail = loaded?.detail;
  return (
    <div ref={measure} className="relative size-full overflow-hidden touch-none select-none cursor-grab active:cursor-grabbing"
      role="img" aria-label={t("Detail of {name}", { name: alt })} data-testid="photo-detail" aria-busy={pending}
      onDoubleClick={onFit}
      onPointerDown={(event) => {
        if (event.button !== 0 || !loaded || pending) return;
        drag.current = { x: event.clientX, y: event.clientY };
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (drag.current) setOffset({ x: event.clientX - drag.current.x, y: event.clientY - drag.current.y });
      }}
      onPointerUp={(event) => endDrag(event)}
      onPointerCancel={(event) => endDrag(event, true)}>
      {loaded && detail ? <img alt="" draggable={false} src={loaded.url} className="absolute max-w-none"
        style={{
          width: detail.width / frame.ratio, height: detail.height / frame.ratio,
          left: frame.width / 2 + (detail.pixelRect[0] - Math.floor((loaded.region[0] + loaded.region[2] / 2) * detail.sourceWidth)) / frame.ratio + offset.x,
          top: frame.height / 2 + (detail.pixelRect[1] - Math.floor((loaded.region[1] + loaded.region[3] / 2) * detail.sourceHeight)) / frame.ratio + offset.y,
        }} /> : null}
      <div className="pointer-events-none absolute bottom-2 left-2 right-2 rounded bg-black/75 px-2 py-1 text-[11px] text-white" role="status">
        {detail ? <p>{detailLabel(detail)} · {t("Region {size}", { size: `${detail.width}×${detail.height}` })}</p> : null}
        {pending ? <p>{t("Loading source pixels…")}</p> : null}
        {error ? <p role="alert">{error}</p> : null}
        {!pending && !error ? <p>{t("Drag to inspect nearby pixels · Double-click to fit")}</p> : null}
      </div>
    </div>
  );
}
