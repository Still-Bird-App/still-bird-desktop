import { useEffect, useState, useSyncExternalStore, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import {
  BookOpen,
  BookOpenCheck,
  ChevronLeft,
  ChevronRight,
  Crop,
  ExternalLink,
  FolderSearch,
  Heart,
  MapPin,
  Maximize2,
  Pencil,
  Play,
  Share2,
  Sparkles,
  SquareArrowOutUpRight,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { confidencePercent, deleteReasonLabels, eBirdUrl, type BirdInsight, type PhotoDetails, type PhotoDetailsState } from "@/model/browse";
import { localBirdName } from "@/model/birdNames";
import { TaxonPath } from "@/components/TaxonPath";
import { language, locale, plural, t, useLanguage } from "@/lib/i18n";
import { durationLabel } from "@/lib/videoPoster";
import { fileSize } from "@/model/trash";
import type { Mark } from "@/model/shortcuts";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { keyLabel, revealLabel } from "@/lib/platform";
import { cn } from "@/lib/utils";
import type { MapSnapshotRequest } from "../../../shared/ipc";
import type { PhotoFileInfo } from "./PhotoGrid";

/** Draws the system map around a point: Apple Maps on a Mac. Null when it can't. */
export type SystemMapLoader = (request: MapSnapshotRequest) => Promise<string | null>;

type InspectorProps = {
  /** In the large preview, the image and close control are provided by its shell. */
  embedded?: boolean;
  name: string;
  rating: number;
  mark: Mark;
  insight?: BirdInsight;
  thumbnailSrc?: string;
  previewSrc?: string;
  previewStatus?: string;
  file?: PhotoFileInfo;
  detailsState?: PhotoDetailsState;
  atStart: boolean;
  atEnd: boolean;
  canReview: boolean;
  onClose: () => void;
  onExpand: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onRate: (rating: number) => void;
  onToggleKeep: () => void;
  onToggleTrash: () => void;
  onOpenLink?: (url: string) => void;
  video?: boolean;
  /** Seconds, once the video's metadata is read. */
  duration?: number;
  address?: { status: "loading" | "ready" | "failed"; text: string | null };
  onRetryAddress?: () => void;
  /** Where the system has a map (macOS): it draws the location map, and Open in Maps opens its app. */
  systemMap?: SystemMapLoader;
  onChooseSpecies?: () => void;
  /** What this photo is to the field guide, and how to add or find it there. */
  guide?: { status: "collected" | "new" | "known"; count: number; onCollect?: () => void; onShow?: () => void };
  onEdit?: () => void;
  onExternalEditor?: () => void;
  externalEditorName?: string | null;
  onShare?: () => void;
  /** Show in Finder or File Explorer. The large preview has it in its top bar instead. */
  onReveal?: () => void;
};

/** Six decimal places, like the Mac inspector. */
export function coordinateText(latitude: number, longitude: number): string {
  return `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`;
}

export function mapUrl(latitude: number, longitude: number): string {
  const lat = latitude.toFixed(6);
  const lon = longitude.toFixed(6);
  return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=15/${lat}/${lon}`;
}

/** Opens the Maps app on a Mac, with a pin, like the Mac app's Open in Maps. */
export function appleMapsUrl(latitude: number, longitude: number): string {
  const point = `${latitude.toFixed(6)},${longitude.toFixed(6)}`;
  return `maps://?ll=${point}&q=${point}`;
}

/** Google Maps URLs need no key and open in the browser on every platform. */
export function googleMapsUrl(latitude: number, longitude: number): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${latitude.toFixed(6)},${longitude.toFixed(6)}`)}`;
}

/** The OpenStreetMap tile containing a point, with the point's position inside it. */
export function mapTile(latitude: number, longitude: number, zoom = 13) {
  const scale = 2 ** zoom;
  const x = ((longitude + 180) / 360) * scale;
  const radians = (latitude * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(radians) + 1 / Math.cos(radians)) / Math.PI) / 2) * scale;
  return {
    url: `https://tile.openstreetmap.org/${zoom}/${Math.floor(x)}/${Math.floor(y)}.png`,
    left: x - Math.floor(x),
    top: y - Math.floor(y),
  };
}

export function Inspector({
  embedded = false,
  name,
  rating,
  mark,
  insight,
  thumbnailSrc,
  previewSrc,
  previewStatus,
  file,
  detailsState = { status: "unavailable" },
  atStart,
  atEnd,
  canReview,
  onClose,
  onExpand,
  onPrevious,
  onNext,
  onRate,
  onToggleKeep,
  onToggleTrash,
  onOpenLink,
  video = false,
  duration,
  address,
  onRetryAddress,
  systemMap,
  onChooseSpecies,
  guide,
  onEdit,
  onExternalEditor,
  externalEditorName,
  onShare,
  onReveal,
}: InspectorProps) {
  useLanguage();
  const image = previewSrc ?? thumbnailSrc;
  const kept = mark === "keep";
  const trashMarked = mark === "trash";
  const details = detailsState.status === "ready" ? detailsState.info : undefined;
  const exif = exifRows(details);
  const width = details?.width || file?.width;
  const height = details?.height || file?.height;
  return (
    <aside
      className={cn("flex min-h-0 w-[380px] shrink-0 flex-col border-l bg-background text-foreground", embedded ? "w-[340px] xl:w-[380px]" : "animate-in fade-in-0 slide-in-from-right-4 duration-200")}
      aria-label={t("Bird details")}
    >
      <header className="flex h-12 shrink-0 items-center gap-1 border-b px-4">
        <h2 className="flex-1 text-[13px] font-semibold">{video ? t("Video details") : t("Bird details")}</h2>
        {!embedded ? (
          <>
            <IconAction label={video ? t("Play video") : t("Expand preview")} onClick={onExpand}>
              {video ? <Play /> : <Maximize2 />}
            </IconAction>
            <IconAction label={t("Close preview")} onClick={onClose}>
              <X />
            </IconAction>
          </>
        ) : null}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {!embedded ? (
          <button
            type="button"
            className="grid aspect-[4/3] w-full place-items-center overflow-hidden rounded-xl bg-photo-well text-[12px] text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={t("Expand preview of {name}", { name })}
            onClick={onExpand}
          >
            {image ? <img src={image} alt="" className="size-full object-contain" draggable={false} /> : <span>{previewStatus ?? t("Loading preview…")}</span>}
          </button>
        ) : null}
        {/* The large preview's top bar has the name, browsing, and these actions. */}
        {embedded ? null : (
          <>
            <div className="mt-3 flex items-center gap-1">
              <h3 className="min-w-0 flex-1 truncate text-[15px] font-semibold tracking-[-0.01em]" data-selectable>
                {name}
              </h3>
              <IconAction label={t("Previous photo")} disabled={atStart} onClick={onPrevious}>
                <ChevronLeft />
              </IconAction>
              <IconAction label={t("Next photo")} disabled={atEnd} onClick={onNext}>
                <ChevronRight />
              </IconAction>
            </div>
            {!video && (onEdit || onExternalEditor || onShare) ? (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {onEdit ? (
                  <Button type="button" variant="outline" size="sm" className="rounded-full" onClick={onEdit}>
                    <Crop />
                    {t("Edit")}
                  </Button>
                ) : null}
                {onExternalEditor ? (
                  <Button type="button" variant="outline" size="sm" className="rounded-full" onClick={onExternalEditor} title={t("Opens the original file, including RAW.")}>
                    <SquareArrowOutUpRight />
                    {externalEditorName ? t("Open in {app}", { app: externalEditorName }) : t("Open in external editor")}
                  </Button>
                ) : null}
                {onShare ? (
                  <Button type="button" variant="outline" size="sm" className="rounded-full" onClick={onShare}>
                    <Share2 />
                    {t("Share")}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </>
        )}
        <div className={cn("flex flex-col gap-3", !embedded && "mt-3")}>
          {video ? null : <BirdCard insight={insight} onOpenLink={onOpenLink} onChooseSpecies={onChooseSpecies} guide={guide} />}
          {video ? null : <QualityCard insight={insight} />}
          <LocationCard details={details} file={file} address={address} onRetry={onRetryAddress} onOpenLink={onOpenLink} systemMap={systemMap} />
          <section className="rounded-xl border bg-card p-4">
            <p className="eyebrow text-muted-foreground">{t("File info")}</p>
            <div className="mt-1.5 flex items-center gap-2">
              <p className="min-w-0 flex-1 truncate text-[13px] font-medium" data-selectable>
                {name}
              </p>
              {onReveal && !embedded ? (
                <Button type="button" variant="outline" size="xs" className="shrink-0 rounded-full" onClick={onReveal}>
                  <FolderSearch />
                  {revealLabel()}
                </Button>
              ) : null}
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2.5">
              {width && height ? <Fact title={t("Dimensions")} value={`${width} × ${height}`} /> : null}
              {file ? <Fact title={t("File type")} value={file.extension.replace(/^\./, "").toUpperCase()} /> : null}
              {file ? <Fact title={t("File size")} value={fileSize(file.bytes)} /> : null}
              {video && duration ? <Fact title={t("Duration")} value={durationLabel(duration)} /> : null}
              {details?.capturedAt || file?.capturedAt ? <Fact title={t("Date taken")} value={capturedLabel((details?.capturedAt ?? file?.capturedAt)!)} wide /> : null}
              {file && file.modifiedUnixMs > 0 ? <Fact title={t("File modified")} value={fileModified(file.modifiedUnixMs)} wide /> : null}
            </dl>
            {video ? null : (
              <>
            <Separator className="my-3.5" />
            <p className="eyebrow text-muted-foreground">{t("Camera · EXIF")}</p>
            <div className="mt-1.5" aria-live="polite" aria-busy={detailsState.status === "loading"}>
              {detailsState.status === "loading" ? (
                <Quiet>{t("Loading camera metadata…")}</Quiet>
              ) : detailsState.status === "error" ? (
                <Quiet>{t("Couldn’t read camera metadata.")} {detailsState.message}</Quiet>
              ) : !details || details.metadataStatus === "unavailable" ? (
                <Quiet>{t("Camera metadata is unavailable for this file or format.")}</Quiet>
              ) : (
                <>
                  {details.camera ? <p className="text-[13px] font-medium">{details.camera}</p> : null}
                  {exif.length > 0 ? (
                    <dl className="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-2.5">
                      {exif.map((row) => (
                        <Fact key={row.title} title={row.title} value={row.value} />
                      ))}
                    </dl>
                  ) : !details.camera ? (
                    <Quiet>{t("Camera settings aren’t recorded in this photo.")}</Quiet>
                  ) : null}
                </>
              )}
            </div>
              </>
            )}
          </section>
        </div>
      </div>
      <footer className="shrink-0 border-t bg-card/60 px-4 pt-3 pb-3.5">
        <div className="flex items-center gap-0.5" role="group" aria-label={t("Rating for {name}", { name })}>
          {Array.from({ length: 5 }, (_, index) => {
            const stars = index + 1;
            const filled = stars <= rating;
            return (
              <button
                key={stars}
                type="button"
                className="grid size-8 place-items-center rounded-md text-gold outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-45"
                aria-label={plural(stars, "Rate {name} {count} star", "Rate {name} {count} stars", { name })}
                aria-pressed={filled}
                disabled={!canReview}
                onClick={() => onRate(filled && rating === stars ? 0 : stars)}
              >
                <Star className={cn("size-[18px]", filled && "fill-current")} strokeWidth={1.7} />
              </button>
            );
          })}
          <span className="ml-2 text-[12px] tabular-nums text-muted-foreground">{rating === 0 ? t("Unrated") : t("{rating} of 5", { rating })}</span>
        </div>
        <Quiet className="mt-1">{t("Stars record your rating. Favorites are protected from bulk Trash actions.")}</Quiet>
        <div className="mt-3 grid grid-cols-2 gap-2">
          <Button type="button" variant={kept ? "default" : "outline"} size="sm" className={cn("rounded-full", embedded && "h-auto min-h-8 py-1.5 whitespace-normal")} disabled={!canReview} onClick={onToggleKeep}>
            <Heart className={cn(kept && "fill-current")} />
            {kept ? t("Remove from Favorites") : t("Add to Favorites")}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className={cn(
              "rounded-full text-destructive hover:text-destructive",
              embedded && "h-auto min-h-8 py-1.5 whitespace-normal",
              trashMarked && "border-destructive bg-destructive/10 hover:bg-destructive/15",
            )}
            disabled={!canReview}
            onClick={onToggleTrash}
          >
            <Trash2 />
            {trashMarked ? t("Ready for Trash") : t("Mark for Trash")}
          </Button>
        </div>
        <Quiet className="mt-2.5 text-center">
          {t("1–5 rate · 0 clear · K favorite · {trash} mark for Trash", { trash: keyLabel("trash") })}
        </Quiet>
      </footer>
    </aside>
  );
}

function IconAction({ label, disabled, onClick, children }: { label: string; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={label} disabled={disabled} onClick={onClick}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

function Quiet({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn("text-[12px] leading-relaxed text-muted-foreground", className)}>{children}</p>;
}

function Meter({ value }: { value: number }) {
  return (
    <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-secondary" aria-hidden="true">
      <span className="block h-full rounded-full bg-primary" style={{ width: `${Math.min(100, Math.max(0, value))}%` }} />
    </div>
  );
}

function ChooseSpecies({ onChooseSpecies, manual }: { onChooseSpecies?: () => void; manual?: boolean }) {
  if (!onChooseSpecies) return null;
  return (
    <Button type="button" variant="outline" size="sm" className="mt-3 rounded-full" onClick={onChooseSpecies}>
      <Pencil />
      {manual ? t("Change species…") : t("Choose bird species…")}
    </Button>
  );
}

function BirdCard({ insight, onOpenLink, onChooseSpecies, guide }: { insight?: BirdInsight; onOpenLink?: (url: string) => void; onChooseSpecies?: () => void; guide?: InspectorProps["guide"] }) {
  if (!insight || insight.speciesAnalyzed === false) {
    return (
      <section className="rounded-xl border bg-card p-4">
        <p className="eyebrow text-muted-foreground">{t("Bird identification")}</p>
        <p className="mt-1.5 text-[17px] font-semibold tracking-[-0.01em]">{t("Not identified")}</p>
        <Quiet className="mt-1">{t("Use Bird identification to suggest a species for this photo.")}</Quiet>
        <ChooseSpecies onChooseSpecies={onChooseSpecies} />
      </section>
    );
  }
  if (insight.level === "noBird") {
    return (
      <section className="rounded-xl border bg-card p-4">
        <p className="eyebrow text-muted-foreground">{t("Bird identification")}</p>
        <p className="mt-1.5 text-[17px] font-semibold tracking-[-0.01em]">{t("No bird found")}</p>
        <Quiet className="mt-1">{t("No bird found in this photo. Hidden, distant, or backlit birds can be missed.")}</Quiet>
        <ChooseSpecies onChooseSpecies={onChooseSpecies} />
      </section>
    );
  }
  const page = insight.speciesCode ? eBirdUrl(insight.speciesCode) : null;
  const candidates = (insight.candidates ?? []).filter((candidate) => candidate.label).slice(0, 3);
  const headline = insight.manual
    ? t("Chosen by you")
    : insight.level === "species"
      ? t("Species suggestion")
      : insight.level === "unknown"
        ? t("Species uncertain")
        : t("Low species confidence");
  const name = localBirdName(insight.label, insight.speciesCode);
  const link = (url: string) => (event: ReactMouseEvent) => {
    if (!onOpenLink) return;
    event.preventDefault();
    onOpenLink(url);
  };
  return (
    <section className="rounded-xl border bg-card p-4">
      <p className="eyebrow text-muted-foreground">{t("Bird identification")}</p>
      <p className={cn("mt-1.5 text-[12px] font-medium", insight.level === "species" || insight.manual ? "text-primary" : "text-gold")}>{headline}</p>
      <p className="text-[17px] font-semibold tracking-[-0.01em]" data-selectable>
        {name}
      </p>
      {insight.level === "species" && name !== insight.label ? <p className="text-[12.5px] font-medium">{insight.label}</p> : null}
      {insight.scientificName ? <p className="text-[12px] text-muted-foreground italic">{insight.scientificName}</p> : null}
      <TaxonPath bird={insight} className="mt-1" />
      {insight.manual ? null : (
        <>
          <div className="mt-2 flex justify-between text-[12px] tabular-nums">
            <span>{t("{percent} likely", { percent: confidencePercent(insight.confidence) })}</span>
          </div>
          <Meter value={insight.confidence * 100} />
        </>
      )}
      {page ? (
        <a className="mt-2.5 inline-flex items-center gap-1 text-[12px] font-medium text-primary hover:underline" href={page} target="_blank" rel="noreferrer" onClick={link(page)}>
          {t("Learn more on eBird")}
          <ExternalLink className="size-3" />
        </a>
      ) : null}
      {candidates.length > 0 ? (
        <div className="mt-3.5 border-t pt-3">
          <p className="text-[12px] font-semibold">{t("Candidate species")}</p>
          <Quiet className="mt-0.5">{t("Compare field marks. These model matches are not confirmed identifications.")}</Quiet>
          <div className="mt-2 flex flex-col gap-2.5">
            {candidates.map((candidate) => {
              const url = eBirdUrl(candidate.code);
              return (
                <div key={candidate.code}>
                  <div className="flex items-center gap-2 text-[12px]">
                    <span className="min-w-0 flex-1 truncate font-medium">{localBirdName(candidate.label, candidate.code)}</span>
                    <span className="tabular-nums text-muted-foreground">{confidencePercent(candidate.probability)}</span>
                    {url ? (
                      <a href={url} target="_blank" rel="noreferrer" onClick={link(url)} aria-label={t("Learn more about {name} on eBird", { name: candidate.label })} className="text-primary">
                        <ExternalLink className="size-3" />
                      </a>
                    ) : null}
                  </div>
                  {candidate.scientificName ? <p className="text-[11px] text-muted-foreground italic">{candidate.scientificName}</p> : null}
                  <Meter value={candidate.probability * 100} />
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
      <Quiet className="mt-3">
        {insight.manual ? t("You chose this species. The model's suggestion is kept and can be restored.") : t("Suggested on this computer. Check field marks before relying on it.")}
      </Quiet>
      <ChooseSpecies onChooseSpecies={onChooseSpecies} manual={insight.manual} />
      {guide ? (
        <div className="mt-3.5 flex items-center gap-2.5 border-t pt-3" data-testid="inspector-guide">
          <span className={cn("grid size-8 shrink-0 place-items-center rounded-full", guide.status === "new" ? "bg-[#f2c94c] text-[#3a2c00]" : "bg-secondary text-primary")}>
            {guide.status === "new" ? <Sparkles className="size-4" /> : guide.status === "collected" ? <BookOpenCheck className="size-4" /> : <BookOpen className="size-4" />}
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[12px] font-semibold">
              {guide.status === "new" ? t("New bird for your field guide") : guide.status === "collected" ? t("In your field guide") : t("{count} of 3 photos in your field guide", { count: guide.count })}
            </p>
            <Quiet>
              {guide.status === "new" ? t("You haven't collected this species yet.") : guide.status === "collected" ? t("{count} of 3 photos in your field guide", { count: guide.count }) : guide.count >= 3 ? t("Adding this photo replaces one of them.") : t("There's room for this one.")}
            </Quiet>
          </div>
          {guide.status === "collected" ? (
            guide.onShow ? <Button type="button" variant="outline" size="sm" className="rounded-full" onClick={guide.onShow}>{t("Open guide")}</Button> : null
          ) : guide.onCollect ? (
            <Button type="button" variant={guide.status === "new" ? "default" : "outline"} size="sm" className="rounded-full" onClick={guide.onCollect}>
              {guide.count >= 3 ? t("Replace…") : t("Collect")}
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function QualityCard({ insight }: { insight?: BirdInsight }) {
  if (!insight || insight.qualityScore == null) return null;
  return (
    <section className="rounded-xl border bg-card p-4">
      <div className="flex items-start justify-between">
        <div>
          <p className="eyebrow text-muted-foreground">{t("Technical quality")}</p>
          {insight.recommendedDelete ? (
            <>
              <p className="mt-1 text-[12px] font-medium text-destructive">{t("Recommended for deletion")}</p>
              <ul className="mt-1 list-inside list-disc text-[12px]">
                {insight.deleteReasons?.map(reason => <li key={reason}>{t(deleteReasonLabels[reason])}</li>)}
              </ul>
            </>
          ) : null}
          {insight.recommended ? <p className="mt-1 text-[12px] font-medium text-primary">{t("Recommended shot")}</p> : null}
        </div>
        <p className="flex items-baseline gap-1">
          <strong className="text-[26px] leading-none font-semibold tabular-nums tracking-[-0.03em]">{insight.qualityScore}</strong>
          <span className="text-[12px] text-muted-foreground">/ 100</span>
        </p>
      </div>
      <div className="mt-3 flex flex-col gap-2.5">
        <ScoreBar title={t("Sharpness")} score={insight.focusScore} />
        <ScoreBar title={t("Exposure")} score={insight.exposureScore} />
        <ScoreBar title={t("Bird detail")} score={insight.subjectSizeScore} />
      </div>
      <Quiet className="mt-3">
        {t("Recommendation minimums: total 90, sharpness 90, exposure 85, bird detail 70. Technical scores don’t judge pose or artistic value.")}
      </Quiet>
      <Quiet className="mt-2">{t("Deletion is suggested if no bird was detected, sharpness is below 50, exposure is below 40, or total quality is below 50. This is a suggestion only. Photos are never deleted automatically.")}</Quiet>
    </section>
  );
}

function ScoreBar({ title, score }: { title: string; score: number | null }) {
  const measured = score != null;
  return (
    <div>
      <div className="flex justify-between text-[12px] tabular-nums">
        <span>{title}</span>
        <span className="text-muted-foreground">{measured ? `${score} / 100` : t("Not measured")}</span>
      </div>
      {measured ? <Meter value={score} /> : null}
    </div>
  );
}

function Fact({ title, value, wide = false }: { title: string; value: string; wide?: boolean }) {
  return (
    <div className={wide ? "col-span-2" : undefined}>
      <dt className="text-[11px] text-muted-foreground">{title}</dt>
      <dd className="m-0 text-[12.5px] font-medium tabular-nums" data-selectable>
        {value}
      </dd>
    </div>
  );
}

function exifRows(details?: PhotoDetails | null): Array<{ title: string; value: string }> {
  if (!details) return [];
  const rows: Array<{ title: string; value: string }> = [];
  if (details.lens) rows.push({ title: t("Lens"), value: details.lens });
  if (details.iso) rows.push({ title: "ISO", value: String(details.iso) });
  if (details.shutter) rows.push({ title: t("Shutter speed"), value: details.shutter });
  if (details.aperture) rows.push({ title: t("Aperture"), value: details.aperture });
  if (details.focalLength) rows.push({ title: t("Focal length"), value: details.focalLength });
  if (details.exposureBias) rows.push({ title: t("Exposure comp."), value: details.exposureBias });
  if (details.mode) rows.push({ title: t("Mode"), value: t(details.mode) });
  return rows;
}

function fileModified(modifiedUnixMs: number): string {
  return new Intl.DateTimeFormat(locale(), { dateStyle: "medium", timeStyle: "short" }).format(new Date(modifiedUnixMs));
}

/** Camera-local time when the photo has no offset; the shown clock time is what the camera recorded. */
function capturedLabel(capturedAt: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(capturedAt);
  if (!match) return capturedAt;
  const [, year, month, day, hour, minute, second] = match.map(Number);
  const date = new Date(year, month - 1, day, hour, minute, second);
  return new Intl.DateTimeFormat(locale(), { dateStyle: "medium", timeStyle: "medium" }).format(date);
}

/** The map picture's size in CSS pixels. It is cropped to the card's width. */
const MAP_SIZE = { width: 320, height: 120 } as const;
/** Drawn maps, so returning to a place, or the next photo taken there, shows at once. */
const drawnMaps = new Map<string, string>();

function subscribeToAppearance(onChange: () => void) {
  const query = globalThis.matchMedia?.("(prefers-color-scheme: dark)");
  query?.addEventListener?.("change", onChange);
  return () => query?.removeEventListener?.("change", onChange);
}

/** The window follows the system appearance; so does its map. */
function usePrefersDark(): boolean {
  return useSyncExternalStore(subscribeToAppearance, () => globalThis.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false);
}

/**
 * The system map around a point: "none" where there is none or it couldn't be
 * drawn, so the card shows OpenStreetMap. About 10 m of rounding, invisible at
 * this scale, lets a burst of photos share one map.
 */
function useSystemMap(latitude: number, longitude: number, load: SystemMapLoader | undefined, dark: boolean) {
  const request: MapSnapshotRequest = {
    latitude: Number(latitude.toFixed(4)),
    longitude: Number(longitude.toFixed(4)),
    ...MAP_SIZE,
    dark,
    language: language(),
  };
  const key = load ? `${request.latitude},${request.longitude},${request.dark},${request.language}` : null;
  const [drawn, setDrawn] = useState<{ key: string; url: string | null } | null>(null);
  useEffect(() => {
    if (!key || !load || drawnMaps.has(key)) return;
    let cancelled = false;
    const remember = (url: string | null) => {
      if (url) {
        drawnMaps.set(key, url);
        if (drawnMaps.size > 32) drawnMaps.delete(drawnMaps.keys().next().value!);
      }
      if (!cancelled) setDrawn({ key, url });
    };
    // Browsing quickly should not draw maps for photos already passed.
    const timer = setTimeout(() => load(request).then(remember, () => remember(null)), 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [key]); // The key covers the request.
  if (!key) return { status: "none" } as const;
  const url = drawnMaps.get(key) ?? (drawn?.key === key ? drawn.url : undefined);
  if (url === undefined) return { status: "loading" } as const;
  return url ? ({ status: "ready", url } as const) : ({ status: "none" } as const);
}

function LocationCard({
  details,
  file,
  address,
  onRetry,
  onOpenLink,
  systemMap,
}: {
  details?: PhotoDetails;
  file?: PhotoFileInfo;
  address?: { status: "loading" | "ready" | "failed"; text: string | null };
  onRetry?: () => void;
  onOpenLink?: (url: string) => void;
  systemMap?: SystemMapLoader;
}) {
  const latitude = details?.latitude ?? file?.latitude ?? null;
  const longitude = details?.longitude ?? file?.longitude ?? null;
  const automaticMaps = import.meta.env.VITE_STILL_DISABLE_AUTOMATIC_MAPS !== "1";
  const dark = usePrefersDark();
  const mapLoader = automaticMaps && latitude != null && longitude != null ? systemMap : undefined;
  const map = useSystemMap(latitude ?? 0, longitude ?? 0, mapLoader, dark);
  if (latitude == null || longitude == null) {
    if (!details || details.metadataStatus === "unavailable") return null;
    return (
      <section className="rounded-xl border bg-card p-4">
        <p className="eyebrow text-muted-foreground">{t("CAPTURE LOCATION")}</p>
        <Quiet className="mt-1.5">{t("No GPS location is recorded in this file.")}</Quiet>
      </section>
    );
  }
  const tile = mapTile(latitude, longitude);
  // The system's Maps app on a Mac. Windows no longer has one, so it gets the two web maps.
  const links = systemMap
    ? [
        { url: appleMapsUrl(latitude, longitude), label: t("Open in Maps") },
        { url: googleMapsUrl(latitude, longitude), label: t("Open in Google Maps") },
      ]
    : [
        { url: googleMapsUrl(latitude, longitude), label: t("Open in Google Maps") },
        { url: mapUrl(latitude, longitude), label: t("Open in OpenStreetMap") },
      ];
  return (
    <section className="rounded-xl border bg-card p-4" aria-label={t("Capture location")}>
      <p className="eyebrow text-muted-foreground">{t("CAPTURE LOCATION")}</p>
      {automaticMaps ? (
        <div className="relative mt-2 h-[120px] overflow-hidden rounded-lg bg-photo-well" aria-hidden="true" data-map={map.status === "ready" ? "system" : map.status === "loading" ? "loading" : "openstreetmap"}>
          {map.status === "ready" ? (
            <img src={map.url} alt="" className="absolute inset-0 size-full object-cover duration-300 animate-in fade-in-0" draggable={false} />
          ) : map.status === "loading" ? (
            <span className="absolute inset-0 animate-pulse bg-foreground/[0.04]" />
          ) : (
            <img
              src={tile.url}
              alt=""
              className="absolute w-[256px] max-w-none"
              style={{ left: `calc(50% - ${tile.left * 256}px)`, top: `calc(50% - ${tile.top * 256}px)` }}
              draggable={false}
              onError={(event) => {
                event.currentTarget.style.display = "none";
              }}
            />
          )}
          <MapPin className="absolute top-1/2 left-1/2 size-6 -translate-x-1/2 -translate-y-full fill-primary text-primary-foreground drop-shadow" />
          {map.status === "ready" ? (
            <span className={cn("absolute right-1 bottom-0.5 text-[9px]", dark ? "text-white/70" : "text-black/60")}>{t("Apple Maps")}</span>
          ) : map.status === "none" ? (
            <span className="absolute right-1 bottom-0.5 text-[9px] text-black/60">© OpenStreetMap</span>
          ) : null}
        </div>
      ) : null}
      <dl className="mt-2.5 flex flex-col gap-2">
        {automaticMaps ? (
          <div>
            <dt className="text-[11px] text-muted-foreground">{t("Address")}</dt>
            <dd className="m-0 text-[12.5px] font-medium" data-selectable>
              {!address || address.status === "loading" ? (
                <span className="text-muted-foreground">{t("Looking up address…")}</span>
              ) : address.text ? (
                address.text
              ) : (
                <span className="text-muted-foreground">
                  {address.status === "failed" ? t("Address unavailable. Try again later.") : t("No address found for these coordinates.")}
                  {address.status === "failed" && onRetry ? (
                    <button type="button" className="ml-1.5 text-primary hover:underline" onClick={onRetry}>
                      {t("Retry address lookup")}
                    </button>
                  ) : null}
                </span>
              )}
            </dd>
          </div>
        ) : null}
        <Fact title={t("GPS coordinates")} value={coordinateText(latitude, longitude)} wide />
        {details?.altitude != null ? <Fact title={t("Altitude")} value={t("{meters} m", { meters: Math.round(details.altitude) })} wide /> : null}
      </dl>
      <div className="mt-2.5 flex flex-wrap gap-x-3 gap-y-1">
        {links.map(({ url, label }, index) => (
          <a
            key={url}
            className="inline-flex items-center gap-1 text-[12px] font-medium text-primary hover:underline"
            href={url}
            target="_blank"
            rel="noreferrer"
            onClick={(event) => {
              if (!onOpenLink) return;
              event.preventDefault();
              onOpenLink(url);
            }}
          >
            {index === 0 ? <MapPin className="size-3" /> : null}
            {label}
            {index === 0 ? null : <ExternalLink className="size-3" />}
          </a>
        ))}
      </div>
    </section>
  );
}
