import { useEffect, useState } from "react";
import { Heart, Info, Minus, Plus, ScanSearch, Star, Trash2, X } from "lucide-react";
import { birdStatusTitle, type BirdInsight, type PhotoDetails, type RegionLoader } from "@/model/browse";
import type { Mark } from "@/model/shortcuts";
import { fileSize } from "@/model/trash";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { plural, t } from "@/lib/i18n";
import { updateSettings, useSettings } from "@/lib/settings";
import { cn } from "@/lib/utils";
import type { PhotoFileInfo } from "./PhotoGrid";
import { PhotoDetailImage } from "./PhotoDetailImage";
import { clampZoom, ZOOM_MAX, ZOOM_MIN, ZoomableImage } from "./ZoomableImage";

export const MINIMUM_VISIBLE = 2;

/** Selected photos side by side. Hiding one narrows only this comparison. */
export type Comparison = { paths: string[]; hidden: string[] };

export function startComparison(selected: readonly string[]): Comparison | null {
  const unique = [...new Set(selected)];
  return unique.length >= MINIMUM_VISIBLE ? { paths: unique, hidden: [] } : null;
}

export function visibleInComparison(comparison: Comparison): string[] {
  return comparison.paths.filter((path) => !comparison.hidden.includes(path));
}

export function hideInComparison(comparison: Comparison, path: string): Comparison {
  if (visibleInComparison(comparison).length <= MINIMUM_VISIBLE || !comparison.paths.includes(path)) return comparison;
  return { ...comparison, hidden: [...comparison.hidden, path] };
}

/** Drop photos that left the library (moved to Trash, organized away). Null when fewer than two remain. */
export function retainInComparison(comparison: Comparison, available: ReadonlySet<string>): Comparison | null {
  const paths = comparison.paths.filter((path) => available.has(path));
  if (paths.length < MINIMUM_VISIBLE) return null;
  const hidden = comparison.hidden.filter((path) => paths.includes(path));
  return paths.length - hidden.length < MINIMUM_VISIBLE ? { paths, hidden: [] } : { paths, hidden };
}

/** Columns for a comparison: side by side up to three, then a grid. */
export function comparisonColumns(count: number): number {
  if (count <= 3) return Math.max(1, count);
  if (count === 4) return 2;
  return 3;
}

export type ComparedPhoto = {
  path: string;
  name: string;
  rating: number;
  mark: Mark;
  file?: PhotoFileInfo;
  insight?: BirdInsight;
  video: boolean;
};

type ComparisonViewProps = {
  loadRegion?: RegionLoader;
  comparison: Comparison;
  photos: ComparedPhoto[];
  loadPreview: (path: string) => Promise<string>;
  loadDetails?: (path: string) => Promise<PhotoDetails>;
  canReview: boolean;
  onHide: (path: string) => void;
  onShowAll: () => void;
  onRate: (path: string, rating: number) => void;
  onToggleKeep: (path: string) => void;
  onToggleTrash: (path: string) => void;
  onClose: () => void;
};

export function ComparisonView({
  comparison,
  photos,
  loadPreview,
  loadRegion,
  loadDetails,
  canReview,
  onHide,
  onShowAll,
  onRate,
  onToggleKeep,
  onToggleTrash,
  onClose,
}: ComparisonViewProps) {
  const [alignBirds, setAlignBirds] = useState(false);
  const [zoom, setZoom] = useState(ZOOM_MIN);
  const [sources, setSources] = useState<Record<string, string>>({});
  const [details, setDetails] = useState<Record<string, PhotoDetails>>({});
  const [showDetails, setShowDetails] = useState<boolean | null>(null);
  const { outlineBirds } = useSettings();
  const detailsShown = showDetails ?? photos.length <= 3;
  const canHide = photos.length > MINIMUM_VISIBLE;
  const columns = comparisonColumns(photos.length);

  useEffect(() => {
    let cancelled = false;
    for (const photo of photos) {
      if (sources[photo.path] || photo.video) continue;
      loadPreview(photo.path).then(
        (url) => !cancelled && setSources((current) => ({ ...current, [photo.path]: url })),
        () => undefined,
      );
    }
    return () => {
      cancelled = true;
    };
  }, [photos, loadPreview]); // sources omitted: a loaded preview isn't fetched again.

  useEffect(() => {
    if (!detailsShown || !loadDetails) return;
    let cancelled = false;
    for (const photo of photos) {
      if (details[photo.path] || photo.video) continue;
      loadDetails(photo.path).then(
        (info) => !cancelled && setDetails((current) => ({ ...current, [photo.path]: info })),
        () => undefined,
      );
    }
    return () => {
      cancelled = true;
    };
  }, [detailsShown, photos, loadDetails]); // details omitted for the same reason.

  function fit() { setAlignBirds(false); setZoom(ZOOM_MIN); }

  const hasOutline = photos.some((photo) => photo.insight?.birdBox);

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        aria-label={t("Compare items")}
        showCloseButton={false}
        sizeKey="compare"
        className="flex h-[calc(100vh-var(--titlebar-height)-32px)] min-h-[400px] w-[calc(100vw-32px)] min-w-[560px] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none"
      >
        <div className="flex flex-wrap items-center gap-2.5 px-5 py-4">
          <DialogTitle className="text-[16px] font-semibold">{t("Compare items")}</DialogTitle>
          <span className="text-[12px] text-muted-foreground">
            {photos.length === comparison.paths.length
              ? plural(photos.length, "{count} item", "{count} items")
              : t("{visible} of {total} items", { visible: photos.length, total: comparison.paths.length })}
          </span>
          {comparison.hidden.length > 0 ? (
            <Button type="button" variant="ghost" size="sm" onClick={onShowAll} title={t("Return hidden items to this comparison")}>
              {t("Show all {count}", { count: comparison.paths.length })}
            </Button>
          ) : null}
          <span className="flex-1" />
          {loadRegion ? <Button type="button" variant="ghost" size="sm" aria-pressed={alignBirds} onClick={() => alignBirds ? fit() : setAlignBirds(true)}>
            {alignBirds ? t("Fit whole photo") : t("Align birds / 1:1")}
          </Button> : null}
          {hasOutline ? (
            <Button type="button" variant="ghost" size="sm" aria-pressed={outlineBirds} onClick={() => updateSettings({ outlineBirds: !outlineBirds })}>
              <ScanSearch />
              {outlineBirds ? t("Hide bird outlines") : t("Outline birds")}
            </Button>
          ) : null}
          <Button type="button" variant="ghost" size="sm" onClick={() => setShowDetails(!detailsShown)} title={t("Show or hide metadata for each item")}>
            <Info />
            {detailsShown ? t("Hide details") : t("Show details")}
          </Button>
          <Button type="button" variant="outline" size="sm" className="rounded-full" onClick={onClose}>
            {t("Done")}
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4">
          <div className="grid gap-4" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
            {photos.map((photo) => {
              const kept = photo.mark === "keep";
              const trash = photo.mark === "trash";
              const info = details[photo.path];
              return (
                <article
                  key={photo.path}
                  aria-label={photo.name}
                  className={cn("flex flex-col gap-2.5 rounded-xl border bg-card p-3", kept && "border-2 border-primary", trash && "border-2 border-destructive")}
                >
                  <div className={cn("relative overflow-hidden rounded-lg bg-photo-well", photos.length > 3 ? "h-[34vh]" : "h-[52vh]", detailsShown && "h-[42vh]")}>
                    {photo.video ? (
                      <p className="absolute inset-0 grid place-items-center text-[12px] text-muted-foreground">{t("Video")}</p>
                    ) : alignBirds && photo.insight?.birdBox && loadRegion ? (
                      <PhotoDetailImage key={`${photo.path}:${photo.insight.birdBox.join(",")}`} path={photo.path} alt={photo.name}
                        region={photo.insight.birdBox} loadRegion={loadRegion} onFit={fit} />
                    ) : sources[photo.path] ? (
                      <ZoomableImage
                        src={sources[photo.path]}
                        alt={photo.name}
                        zoom={zoom}
                        onZoomChange={setZoom}
                        birdBox={outlineBirds ? photo.insight?.birdBox : null}
                        tone="light"
                      />
                    ) : (
                      <p className="absolute inset-0 grid place-items-center text-[12px] text-muted-foreground">{t("Loading preview…")}</p>
                    )}
                    {canHide ? (
                      <button
                        type="button"
                        className="absolute top-2 right-2 grid size-6 place-items-center rounded-full bg-black/55 text-white hover:bg-black/70"
                        onClick={() => onHide(photo.path)}
                        title={t("Hide from this comparison. It stays selected in the grid.")}
                        aria-label={t("Hide {name} from comparison", { name: photo.name })}
                      >
                        <X className="size-3.5" />
                      </button>
                    ) : null}
                  </div>
                  {alignBirds && !photo.video && !photo.insight?.birdBox ? <p className="text-[12px] text-muted-foreground">{t("No bird box detected; keeping this photo’s current view.")}</p> : null}
                  <div className="flex items-baseline gap-2">
                    <p className="min-w-0 flex-1 truncate text-[12.5px] font-medium" title={photo.name}>
                      {photo.name}
                    </p>
                    {photo.file ? (
                      <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                        {photo.file.width && photo.file.height ? `${photo.file.width} × ${photo.file.height} · ` : ""}
                        {fileSize(photo.file.bytes)}
                      </span>
                    ) : null}
                  </div>
                  {photo.insight ? <p className="truncate text-[12px] text-muted-foreground">{birdStatusTitle(photo.insight)}{photo.insight.qualityScore != null ? ` · ${photo.insight.qualityScore}` : ""}</p> : null}
                  <div className="flex items-center gap-1">
                    {Array.from({ length: 5 }, (_, index) => {
                      const stars = index + 1;
                      return (
                        <button
                          key={stars}
                          type="button"
                          className="grid size-6 place-items-center rounded text-gold disabled:opacity-45"
                          aria-label={t("Rate {name} {count} stars", { name: photo.name, count: stars })}
                          disabled={!canReview}
                          onClick={() => onRate(photo.path, photo.rating === stars ? 0 : stars)}
                        >
                          <Star className={cn("size-4", stars <= photo.rating && "fill-current")} strokeWidth={1.7} />
                        </button>
                      );
                    })}
                    <span className="flex-1" />
                    <Button type="button" size="icon-sm" variant={kept ? "default" : "outline"} disabled={!canReview} aria-pressed={kept} aria-label={kept ? t("Remove from Favorites") : t("Add to Favorites")} onClick={() => onToggleKeep(photo.path)}>
                      <Heart className={cn(kept && "fill-current")} />
                    </Button>
                    <Button type="button" size="icon-sm" variant="outline" className={cn("text-destructive", trash && "bg-destructive/10")} disabled={!canReview} aria-pressed={trash} aria-label={trash ? t("Unmark for Trash") : t("Mark for Trash")} onClick={() => onToggleTrash(photo.path)}>
                      <Trash2 />
                    </Button>
                  </div>
                  {detailsShown && info ? <CameraFacts info={info} /> : null}
                </article>
              );
            })}
          </div>
        </div>
        <div className="flex items-center gap-2 border-t px-5 py-3">
          <Button type="button" size="icon-sm" variant="ghost" aria-label={t("Zoom out")} disabled={alignBirds || zoom <= ZOOM_MIN} onClick={() => setZoom((current) => clampZoom(current - 0.25))}>
            <Minus />
          </Button>
          <input disabled={alignBirds} type="range" min={ZOOM_MIN} max={ZOOM_MAX} step={0.05} value={zoom} onChange={(event) => setZoom(clampZoom(Number(event.target.value)))} aria-label={t("Preview zoom")} className="w-40 accent-primary" />
          <Button type="button" size="icon-sm" variant="ghost" aria-label={t("Zoom in")} disabled={alignBirds || zoom >= ZOOM_MAX} onClick={() => setZoom((current) => clampZoom(current + 0.25))}>
            <Plus />
          </Button>
          <span className="w-12 text-[11.5px] tabular-nums text-muted-foreground">{alignBirds ? "1:1" : `${Math.round(zoom * 100)}%`}</span>
          <DialogDescription className="ml-auto text-[11.5px]">
            {t("Hidden items stay selected. Files only move after you confirm Move to Trash.")}
          </DialogDescription>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function CameraFacts({ info }: { info: PhotoDetails }) {
  const rows = [
    [t("Camera"), info.camera],
    [t("Lens"), info.lens],
    ["ISO", info.iso ? String(info.iso) : null],
    [t("Shutter speed"), info.shutter],
    [t("Aperture"), info.aperture],
    [t("Focal length"), info.focalLength],
  ].filter((row): row is [string, string] => Boolean(row[1]));
  if (rows.length === 0) {
    return <p className="border-t pt-2.5 text-[11.5px] text-muted-foreground">{t("Camera settings aren’t recorded in this photo.")}</p>;
  }
  return (
    <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 border-t pt-2.5 text-[11.5px]">
      {rows.map(([title, value]) => (
        <div key={title}>
          <dt className="text-muted-foreground">{title}</dt>
          <dd className="m-0 font-medium tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
