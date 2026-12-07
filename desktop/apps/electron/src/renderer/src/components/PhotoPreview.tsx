import { useRef, useState, type ComponentProps, type ReactNode, type KeyboardEvent } from "react";
import { ChevronLeft, ChevronRight, Crop, FolderSearch, Heart, Minus, Plus, ScanSearch, Share2, SquareArrowOutUpRight, Star, Trash2, X } from "lucide-react";
import { birdPreviewScore, birdPreviewTitle, type BirdInsight, type DetailRegion, type RegionLoader } from "@/model/browse";
import type { Mark } from "@/model/shortcuts";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { t } from "@/lib/i18n";
import { keyLabel, revealLabel } from "@/lib/platform";
import { updateSettings, useSettings } from "@/lib/settings";
import { cn } from "@/lib/utils";
import { mediaUrl } from "../../../shared/ipc";
import type { ReviewKeyEvent } from "./PhotoGrid";
import { clampZoom, SMART_ZOOM, ZOOM_MAX, ZOOM_MIN, ZoomableImage } from "./ZoomableImage";
import { PhotoDetailImage, pointRegion } from "./PhotoDetailImage";

type PhotoPreviewProps = {
  details?: ReactNode;
  notice?: ReactNode;
  loadRegion?: RegionLoader;
  name: string;
  path?: string;
  rating: number;
  mark: Mark;
  src?: string;
  status?: string;
  insight?: BirdInsight;
  /** Videos play here instead of showing a still. */
  video?: boolean;
  onClose: () => void;
  onReviewKey: (event: ReviewKeyEvent) => void;
  /** Browsing and the photo's actions sit in the top bar, with the view controls. */
  atStart?: boolean;
  atEnd?: boolean;
  onPrevious?: () => void;
  onNext?: () => void;
  onEdit?: () => void;
  onExternalEditor?: () => void;
  externalEditorName?: string | null;
  onShare?: () => void;
  /** Show in Finder or File Explorer. Videos have it too. */
  onReveal?: () => void;
  /** Why an action on this photo failed. The window's own message sits behind the preview. */
  alert?: string;
  onDismissAlert?: () => void;
};

/** Large review preview, drawn in the window rather than a separate native window. */
export function PhotoPreview({
  details,
  notice,
  name,
  path,
  rating,
  mark,
  src,
  status,
  insight,
  video = false,
  loadRegion,
  onClose,
  onReviewKey,
  atStart = false,
  atEnd = false,
  onPrevious,
  onNext,
  onEdit,
  onExternalEditor,
  externalEditorName,
  onShare,
  onReveal,
  alert,
  onDismissAlert,
}: PhotoPreviewProps) {
  const frameRef = useRef<HTMLDivElement>(null);
  const [detail, setDetail] = useState<DetailRegion | null>(null);
  const [zoom, setZoom] = useState(ZOOM_MIN);
  const [zoomPath, setZoomPath] = useState(path);
  const { outlineBirds } = useSettings();
  // Each photo opens fitted.
  if (zoomPath !== path) {
    setZoomPath(path);
    setDetail(null);
    setZoom(ZOOM_MIN);
  }
  const box = insight?.birdBox ?? null;
  const fitted = !detail && zoom === ZOOM_MIN;
  const actions = !video && (onEdit || onExternalEditor || onShare || onReveal);
  const outline = !video && box !== null;
  // Container widths at which labels appear, measured for English, the longer language.
  // The Outline birds button takes room, so labels fold one step sooner with it.
  const labels = outline ? { action: "@5xl:block", editor: "@6xl:block" } : { action: "@4xl:block", editor: "@5xl:block" };
  const editorLabel = externalEditorName ? t("Open in {app}", { app: externalEditorName }) : t("Open in external editor");

  function fit() { setDetail(null); setZoom(ZOOM_MIN); }
  function toggleDetail() { if (detail) fit(); else setDetail(box ?? pointRegion(0.5, 0.5)); }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    // The dialog closes itself on Escape. Videos keep their own keyboard controls.
    if (event.key === "Escape" || event.defaultPrevented) return;
    // Let sliders, form fields, and buttons keep their native keyboard behavior.
    if (event.target instanceof HTMLElement && event.target.closest("input, textarea, select, [contenteditable=true]")) return;
    if (event.target instanceof HTMLElement && event.target.closest("button, a") && [" ", "Enter"].includes(event.key)) return;
    if (event.target instanceof HTMLVideoElement && [" ", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
    if (!video && !event.metaKey && !event.ctrlKey && !event.altKey) {
      if (event.key.toLowerCase() === "d" && loadRegion && path) {
        event.preventDefault();
        if (!event.repeat) toggleDetail();
        return;
      }
      if (detail && ["+", "=", "-"].includes(event.key)) { event.preventDefault(); return; }
      if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        setZoom((current) => clampZoom(current + 0.25));
        return;
      }
      if (event.key === "-") {
        event.preventDefault();
        setZoom((current) => clampZoom(current - 0.25));
        return;
      }
    }
    onReviewKey({
      key: event.key,
      repeat: event.repeat,
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey,
      altKey: event.altKey,
      shiftKey: event.shiftKey,
      preventDefault: () => event.preventDefault(),
    });
  }

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        ref={frameRef}
        aria-label={t("Photo preview")}
        aria-labelledby={undefined}
        showCloseButton={false}
        tabIndex={-1}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          frameRef.current?.focus();
        }}
        onKeyDown={onKeyDown}
        sizeKey="preview"
        className="flex h-[calc(100vh-var(--titlebar-height)-48px)] min-h-[420px] w-[calc(100vw-48px)] min-w-[640px] max-w-none flex-col gap-0 overflow-hidden rounded-2xl border-white/10 bg-[#0e1310] p-0 text-white shadow-2xl sm:max-w-none"
      >
        {/* Every control sits in this bar. Labels fold into tooltips as the preview narrows; at its narrowest the controls wrap below the name. */}
        <div className="@container shrink-0 px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
            <div className="flex min-w-52 flex-1 items-center gap-2.5">
              {onPrevious && onNext ? (
                <div className="-ml-1.5 flex shrink-0 items-center">
                  <BarButton label={t("Previous photo")} disabled={atStart} onClick={onPrevious} icon={<ChevronLeft />} />
                  <BarButton label={t("Next photo")} disabled={atEnd} onClick={onNext} icon={<ChevronRight />} />
                </div>
              ) : null}
              <div className="min-w-0 flex-1">
                <p className="eyebrow text-white/55">{video ? t("Video") : t("Preview")}</p>
                <DialogTitle className="truncate text-[17px] font-semibold tracking-[-0.01em] text-white">{name}</DialogTitle>
              </div>
            </div>
            <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
              {!video ? (
                <div className="flex items-center gap-0.5 rounded-lg bg-white/[0.07] p-0.5" role="group" aria-label={t("Image size")}>
                  <Button type="button" size="sm" variant="ghost" className={segment(fitted)} aria-pressed={fitted} onClick={fit}>
                    {t("Fit whole photo")}
                  </Button>
                  {path && loadRegion ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className={segment(Boolean(detail))}
                      aria-pressed={Boolean(detail)}
                      onClick={() => setDetail(box ?? pointRegion(0.5, 0.5))}
                      title={t("Toggle bird detail / fit (D)")}
                    >
                      {t("Original size / 1:1")}
                    </Button>
                  ) : null}
                </div>
              ) : null}
              {outline ? (
                <BarButton
                  label={outlineBirds ? t("Hide bird outlines") : t("Outline birds")}
                  hint={t("Show or hide a box around the bird Still found")}
                  shown="@4xl:block"
                  aria-pressed={outlineBirds}
                  className={cn("bg-white/12 hover:bg-white/20", outlineBirds && "bg-[#f2c94c]/25 hover:bg-[#f2c94c]/35")}
                  onClick={() => updateSettings({ outlineBirds: !outlineBirds })}
                  icon={<ScanSearch />}
                />
              ) : null}
              {actions ? (
                <>
                  <Divider />
                  <div className="flex items-center gap-1" role="group" aria-label={t("Photo actions")}>
                    {onEdit ? <BarButton label={t("Edit")} shown={labels.action} onClick={onEdit} icon={<Crop />} /> : null}
                    {onExternalEditor ? (
                      <BarButton label={editorLabel} hint={t("Opens the original file, including RAW.")} shown={labels.editor} onClick={onExternalEditor} icon={<SquareArrowOutUpRight />} />
                    ) : null}
                    {onShare ? <BarButton label={t("Share")} shown={labels.action} onClick={onShare} icon={<Share2 />} /> : null}
                    {onReveal ? <BarButton label={revealLabel()} onClick={onReveal} icon={<FolderSearch />} /> : null}
                  </div>
                </>
              ) : video && onReveal ? (
                <BarButton label={revealLabel()} onClick={onReveal} icon={<FolderSearch />} />
              ) : null}
              {video && !onReveal ? null : <Divider />}
              <Button type="button" size="sm" variant="secondary" className="rounded-full bg-white/12 text-white hover:bg-white/20" onClick={onClose}>
                {t("Done")}
              </Button>
            </div>
          </div>
          {notice}
          {alert ? (
            <div role="alert" className="mt-3 flex items-start gap-2 rounded-lg border border-red-400/30 bg-red-500/15 py-2 pr-1.5 pl-3 text-[12.5px] text-red-100">
              <p className="min-w-0 flex-1 py-0.5 whitespace-pre-wrap">{alert}</p>
              {onDismissAlert ? (
                <Button type="button" variant="ghost" size="icon-xs" className="text-red-100 hover:bg-white/10 hover:text-white" aria-label={t("Dismiss notification")} onClick={onDismissAlert}>
                  <X />
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
        <div className="flex min-h-0 flex-1 border-t border-white/10">
          <div className="flex min-w-0 flex-1 flex-col pt-4">
            <div className="relative mx-5 min-h-0 flex-1 overflow-hidden rounded-lg">
              {video && path ? (
                <video
                  key={path}
                  className="absolute inset-0 size-full bg-black object-contain"
                  src={mediaUrl(path)}
                  poster={src}
                  controls
                  autoPlay
                  aria-label={t("Video of {name}", { name })}
                  data-testid="video-player"
                />
              ) : detail && path && loadRegion ? (
                <PhotoDetailImage key={`${path}:${detail.join(",")}`} path={path} alt={name} region={detail} loadRegion={loadRegion} onFit={fit} />
              ) : src ? (
                <ZoomableImage
                  src={src}
                  alt={t("Preview of {name}", { name })}
                  zoom={zoom}
                  onZoomChange={setZoom}
                  birdBox={outlineBirds ? box : null}
                  onDetailPoint={loadRegion && path ? (x, y) => setDetail(pointRegion(x, y)) : undefined}
                />
              ) : (
                <p className="absolute inset-0 grid place-items-center text-[13px] text-white/60">{status ?? name}</p>
              )}
            </div>
            {!video && loadRegion && !box ? <p className="mx-5 mt-2 text-[12px] text-white/65">{detail ? t("No bird box detected. Drag to inspect; return to fit to choose another point.") : t("No bird box detected. Detail opens at center; double-click the photo to choose a point.")}</p> : null}
            {insight && !video ? (
              <div className="mx-5 mt-3 rounded-xl bg-white/[0.06] px-4 py-2.5">
                <p className="text-[13.5px] font-semibold">{birdPreviewTitle(insight)}</p>
                <p className="text-[12px] text-white/65">
                  {birdPreviewScore(insight) ?? t("No technical score yet. A detected bird is required for a recommendation.")}
                </p>
              </div>
            ) : null}
            <div className="flex shrink-0 flex-wrap items-center gap-3 px-5 py-3.5">
              <span className="flex text-[#f2c94c]" aria-label={t("{count} stars", { count: rating })}>
                {Array.from({ length: 5 }, (_, index) => (
                  <Star key={index} className={cn("size-4", index < rating ? "fill-current" : "opacity-35")} strokeWidth={1.6} />
                ))}
              </span>
              {mark === "keep" ? (
                <Badge className="gap-1 rounded-full bg-primary text-primary-foreground">
                  <Heart className="fill-current" />
                  {t("Favorite")}
                </Badge>
              ) : null}
              {mark === "trash" ? (
                <Badge variant="destructive" className="gap-1 rounded-full">
                  <Trash2 />
                  {t("Trash")}
                </Badge>
              ) : null}
              {!video && src && !detail ? (
                <div className="ml-4 flex items-center gap-1.5" role="group" aria-label={t("Preview zoom")}>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    className="text-white hover:bg-white/15 hover:text-white"
                    aria-label={t("Zoom out")}
                    disabled={zoom <= ZOOM_MIN}
                    onClick={() => setZoom((current) => clampZoom(current - 0.25))}
                  >
                    <Minus />
                  </Button>
                  <input
                    type="range"
                    min={ZOOM_MIN}
                    max={ZOOM_MAX}
                    step={0.05}
                    value={zoom}
                    onChange={(event) => setZoom(clampZoom(Number(event.target.value)))}
                    aria-label={t("Preview zoom")}
                    className="w-28 accent-[#f2c94c]"
                  />
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    className="text-white hover:bg-white/15 hover:text-white"
                    aria-label={t("Zoom in")}
                    disabled={zoom >= ZOOM_MAX}
                    onClick={() => setZoom((current) => clampZoom(current + 0.25))}
                  >
                    <Plus />
                  </Button>
                  <button
                    type="button"
                    className="w-12 text-left text-[11.5px] tabular-nums text-white/70 hover:text-white"
                    onClick={() => setZoom(zoom > ZOOM_MIN ? ZOOM_MIN : SMART_ZOOM)}
                    title={t("Fit or zoom to 200%")}
                  >
                    {Math.round(zoom * 100)}%
                  </button>
                </div>
              ) : null}
              <DialogDescription className="ml-auto text-[11.5px] text-white/55">
                {video
                  ? t("Esc closes · Arrows move · 1–5 rate · {undo} undoes", { undo: keyLabel("undo") })
                  : detail
                    ? t("D fits · Drag to move · Esc closes · 1–5 rate · {undo} undoes", { undo: keyLabel("undo") })
                    : t("Scroll to zoom · Drag to move · Esc closes · 1–5 rate · {undo} undoes", { undo: keyLabel("undo") })}
              </DialogDescription>
            </div>
          </div>
          {details}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** The pressed view fills like a segmented control; the other stays quiet. */
function segment(pressed: boolean) {
  return cn(
    "h-7 px-3",
    pressed ? "bg-secondary text-secondary-foreground hover:bg-secondary/90 hover:text-secondary-foreground" : "text-white/80 hover:bg-white/10 hover:text-white",
  );
}

function Divider() {
  return <span aria-hidden="true" className="mx-1 h-5 w-px shrink-0 bg-white/15" />;
}

/**
 * A top-bar button: an icon, and its label once the bar is wide enough
 * (`shown` is the container breakpoint). The tooltip and accessible name always carry the label.
 */
function BarButton({
  label,
  hint,
  shown,
  icon,
  className,
  ...props
}: { label: string; hint?: string; shown?: string; icon: ReactNode } & Omit<ComponentProps<typeof Button>, "children" | "aria-label">) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size={shown ? "sm" : "icon-sm"}
          variant="ghost"
          aria-label={label}
          className={cn("rounded-full text-white/85 hover:bg-white/12 hover:text-white disabled:opacity-35", shown && "max-w-60", className)}
          {...props}
        >
          {icon}
          {shown ? <span className={cn("hidden min-w-0 truncate", shown)}>{label}</span> : null}
        </Button>
      </TooltipTrigger>
      <TooltipContent className="max-w-64">
        {label}
        {hint ? <span className="block opacity-75">{hint}</span> : null}
      </TooltipContent>
    </Tooltip>
  );
}
