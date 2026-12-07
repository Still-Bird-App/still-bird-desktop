import { useEffect, useLayoutEffect, useMemo, useRef, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Bird,
  BookOpen,
  BookOpenCheck,
  Check,
  CircleDot,
  Columns2,
  Copy,
  Crop,
  ExternalLink,
  Eye,
  FolderSearch,
  Heart,
  ImageOff,
  Layers,
  PanelRight,
  Play,
  Share2,
  Sparkles,
  SquareArrowOutUpRight,
  Star,
  Trash2,
} from "lucide-react";
import { birdStatusTitle, eBirdUrl, type BirdInsight } from "@/model/browse";
import type { BurstIndex } from "@/model/bursts";
import { guideStatus, type GuideIndex, type GuideStatus } from "@/model/fieldGuide";
import { locale, plural, t } from "@/lib/i18n";
import { durationLabel } from "@/lib/videoPoster";
import { photoTime } from "@/model/libraryView";
import { fileSize } from "@/model/trash";
import { photoName, photoRows, ROW_HEIGHT, type GridState, type Mark, type ShortcutEvent } from "@/model/shortcuts";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { currentChrome, keyLabel, revealLabel } from "@/lib/platform";
import { cn } from "@/lib/utils";

export type ReviewKeyEvent = ShortcutEvent & {
  preventDefault(): void;
};

export type PhotoFileInfo = {
  bytes: number;
  modifiedUnixMs: number;
  photosModifiedUnixMs?: number | null;
  extension: string;
  width?: number;
  height?: number;
  capturedAt?: string | null;
  media?: "photo" | "video";
  latitude?: number | null;
  longitude?: number | null;
  camera?: string | null;
  lens?: string | null;
  /** Seconds, once a video's metadata is read. */
  duration?: number;
};

/** Actions offered by a photo's right-click menu, beyond reviewing. */
export type PhotoMenuActions = {
  onPreview?: (index: number) => void;
  onInspect?: (index: number) => void;
  onFocusIndex?: (index: number) => void;
  onReveal?: (path: string) => void;
  onCopyPath?: (path: string) => void;
  onOpenLink?: (url: string) => void;
  onEdit?: (path: string) => void;
  onExternalEditor?: (path: string) => void;
  onShare?: (path: string) => void;
  /** Share a burst frame as a Live Photo that plays its burst. */
  onLivePhoto?: (path: string) => void;
  onChooseSpecies?: (path: string) => void;
  /** Compare the selected photos; offered when two or more are selected. */
  onCompare?: () => void;
  selectedCount?: number;
  onOpenBurst?: (id: string) => void;
  /** Add a photo with a species to the field guide. */
  onCollect?: (path: string) => void;
  /** Open the field guide at the species of a photo it holds. */
  onShowInGuide?: (path: string) => void;
};

type PhotoGridProps = PhotoMenuActions & {
  state: GridState;
  minimumWidth?: number;
  onColumnsChange?: (columns: number) => void;
  onReviewKey: (event: ReviewKeyEvent) => void;
  thumbnails?: Readonly<Record<string, string>>;
  thumbnailErrors?: Readonly<Record<string, string>>;
  birds?: Readonly<Record<string, BirdInsight>>;
  files?: Readonly<Record<string, PhotoFileInfo>>;
  onNeedThumbnail?: (path: string) => void;
  onSelectPaths: (paths: string[], focusPath: string, additive: boolean) => void;
  onSelectIndex?: (index: number) => void;
  onToggleSelected?: (index: number) => void;
  onToggleKeep?: (index: number) => void;
  onToggleTrash?: (index: number) => void;
  onRate?: (index: number, rating: number) => void;
  canReview?: boolean;
  autoFocus?: boolean;
  focusToken?: string;
  bursts?: BurstIndex | null;
  /** Bursts show as one card each. */
  collapsedBursts?: boolean;
  /** The field guide, to mark what each photo is to it. */
  guide?: GuideIndex | null;
  /** Mark photos of species the guide doesn't have yet. */
  newBirdBadges?: boolean;
};

/** Horizontal padding of the scrolling grid, in px. */
const GRID_PADDING = 22;

export function PhotoGrid({
  state,
  minimumWidth = 232,
  onColumnsChange,
  onReviewKey,
  thumbnails,
  thumbnailErrors,
  birds,
  files,
  onNeedThumbnail,
  onSelectPaths,
  onSelectIndex,
  onToggleSelected,
  onToggleKeep,
  onToggleTrash,
  onRate,
  canReview = true,
  autoFocus,
  focusToken,
  bursts,
  collapsedBursts = false,
  guide,
  newBirdBadges = true,
  ...menu
}: PhotoGridProps) {
  const parentRef = useRef<HTMLDivElement>(null);
  const latestState = useRef(state);
  latestState.current = state;
  const inspectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  function cancelInspect() {
    if (inspectTimer.current !== null) clearTimeout(inspectTimer.current);
    inspectTimer.current = null;
  }
  useEffect(() => {
    cancelInspect();
    return cancelInspect;
  }, [focusToken, state.preview]);
  useLayoutEffect(() => {
    const element = parentRef.current;
    if (!element || !onColumnsChange) return;
    const measure = () => {
      const style = getComputedStyle(element);
      const width = element.clientWidth - parseFloat(style.paddingLeft || "0") - parseFloat(style.paddingRight || "0");
      if (width > 0) onColumnsChange(gridColumns(width, minimumWidth));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [minimumWidth, onColumnsChange]);
  const layout = useMemo(() => photoRows(state), [state.count, state.columns, state.groups]);
  const rows = layout.length;
  const virtualizer = useVirtualizer({
    count: rows,
    getScrollElement: () => parentRef.current,
    estimateSize: (index) => ROW_HEIGHT + (layout[index]?.group ? 40 : 0),
    overscan: 4,
  });

  useLayoutEffect(() => { virtualizer.measure?.(); }, [layout, virtualizer]);

  useEffect(() => {
    if (state.count === 0) return;
    virtualizer.scrollToIndex(layout.findIndex(row => state.focus >= row.start && state.focus < row.start + row.count), { align: "auto" });
  }, [state.focus, layout, virtualizer]);

  useEffect(() => {
    if (autoFocus) parentRef.current?.focus();
  }, [autoFocus, focusToken]);

  const wasPreview = useRef(state.preview);
  useEffect(() => {
    if (wasPreview.current && !state.preview) parentRef.current?.focus();
    wasPreview.current = state.preview;
  }, [state.preview]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    cancelInspect();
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

  const anchor = useRef<string | undefined>(undefined);
  useEffect(() => { anchor.current = undefined; }, [focusToken]);

  function selectPhoto(index: number, event: MouseEvent) {
    parentRef.current?.focus({ preventScroll: true });
    cancelInspect();
    const paths = state.paths;
    const path = paths?.[index];
    const additive = currentChrome() === "mac" ? event.metaKey : event.ctrlKey;
    if (paths && path && event.shiftKey) {
      const position = anchor.current ? paths.indexOf(anchor.current) : -1;
      const start = position < 0 ? state.focus : position;
      anchor.current = paths[start];
      onSelectPaths(paths.slice(Math.min(start, index), Math.max(start, index) + 1), path, additive);
      return;
    }
    anchor.current = path;
    if (additive) {
      onToggleSelected?.(index);
      return;
    }
    if (path) onSelectPaths([path], path, false);
    // Let a double-click finish before the inspector
    // changes grid columns and moves the card out from under the pointer.
    if (menu.onPreview && path) {
      inspectTimer.current = setTimeout(() => {
        inspectTimer.current = null;
        if (latestState.current.focus === index && latestState.current.paths?.[index] === path) onSelectIndex?.(index);
      }, 500);
    } else onSelectIndex?.(index);
  }

  return (
    <div
      ref={parentRef}
      className="min-h-0 flex-1 overflow-y-auto pb-3 outline-none"
      style={{ paddingLeft: GRID_PADDING, paddingRight: GRID_PADDING - 10 }}
      role="grid"
      aria-multiselectable="true"
      tabIndex={0}
      aria-label={t("Photo grid")}
      aria-rowcount={rows}
      aria-colcount={state.columns}
      data-photo-count={state.count}
      data-focus={state.focus}
      onKeyDown={onKeyDown}
      onPointerDownCapture={cancelInspect}
      onContextMenu={cancelInspect}
      onDoubleClickCapture={cancelInspect}
    >
      <div className="relative w-full" style={{ height: virtualizer.getTotalSize(), minWidth: minimumWidth }}>
        {virtualizer.getVirtualItems().map((virtualRow) => (
          <div
            key={virtualRow.key}
            role="row"
            className="absolute top-0 left-0 grid w-full content-start gap-3"
            data-index={virtualRow.index}
            style={{
              transform: `translateY(${virtualRow.start}px)`,
              height: ROW_HEIGHT + (layout[virtualRow.index]?.group ? 40 : 0),
              gridTemplateColumns: `repeat(${state.columns}, minmax(0, 1fr))`,
            }}
          >
            {layout[virtualRow.index]?.group && <div role="gridcell" className="col-span-full flex h-7 items-center text-sm font-medium">
              <h3>{layout[virtualRow.index].group!.label} · {plural(layout[virtualRow.index].group!.total, "{count} photo", "{count} photos")}</h3>
            </div>}
            {Array.from({ length: state.columns }, (_, column) => {
              const row = layout[virtualRow.index];
              const index = (row?.start ?? state.count) + column;
              if (!row || column >= row.count || index >= state.count) return <div key={column} />;
              const path = state.paths?.[index];
              const name = state.names?.[index] ?? photoName(index);
              const burst = path ? bursts?.byPath.get(path) : undefined;
              return (
                <PhotoCard
                  key={path ?? index}
                  index={index}
                  name={name}
                  path={path}
                  focused={index === state.focus}
                  rating={state.ratings[index] ?? 0}
                  mark={state.marks[index] ?? "none"}
                  selected={state.selected[index] ?? false}
                  thumbnailSrc={path ? thumbnails?.[path] : undefined}
                  failed={path ? thumbnailErrors?.[path] !== undefined : false}
                  failure={path ? thumbnailErrors?.[path] : undefined}
                  insight={path ? birds?.[path] : undefined}
                  file={path ? files?.[path] : undefined}
                  guideStatus={guide ? guideStatus(path, path ? birds?.[path] : undefined, guide) : null}
                  newBirdBadge={newBirdBadges}
                  canReview={canReview}
                  onNeedThumbnail={onNeedThumbnail}
                  onSelect={(event) => selectPhoto(index, event)}
                  onToggleSelected={() => { anchor.current = path; onToggleSelected?.(index); }}
                  onToggleKeep={() => onToggleKeep?.(index)}
                  onToggleTrash={() => onToggleTrash?.(index)}
                  onRate={(rating) => onRate?.(index, rating)}
                  menu={menu}
                  burst={
                    burst
                      ? { id: burst.id, count: burst.frames.length, best: bursts?.best.get(burst.id) === path, collapsed: collapsedBursts }
                      : undefined
                  }
                />
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

type PhotoCardProps = {
  index?: number;
  name: string;
  path?: string;
  focused: boolean;
  rating: number;
  mark: Mark;
  selected: boolean;
  thumbnailSrc?: string;
  failed?: boolean;
  /** Why the thumbnail couldn't be made, shown on hover. */
  failure?: string;
  insight?: BirdInsight;
  file?: PhotoFileInfo;
  canReview?: boolean;
  onNeedThumbnail?: (path: string) => void;
  onSelect?: (event: MouseEvent) => void;
  onToggleSelected?: () => void;
  onToggleKeep?: () => void;
  onToggleTrash?: () => void;
  onRate?: (rating: number) => void;
  menu?: PhotoMenuActions;
  burst?: { id: string; count: number; best: boolean; collapsed: boolean };
  /** What the photo is to the field guide. */
  guideStatus?: GuideStatus;
  newBirdBadge?: boolean;
};

export function PhotoCard({
  index = 0,
  name,
  path,
  focused,
  rating,
  mark,
  selected,
  thumbnailSrc,
  failed,
  failure,
  insight,
  file,
  canReview = true,
  onNeedThumbnail,
  onSelect,
  onToggleSelected,
  onToggleKeep,
  onToggleTrash,
  onRate,
  menu = {},
  burst,
  guideStatus: guide = null,
  newBirdBadge = true,
}: PhotoCardProps) {
  const video = file?.media === "video";
  const pending = Boolean(path) && !thumbnailSrc && !failed;
  useEffect(() => {
    if (path && pending) onNeedThumbnail?.(path);
  }, [path, pending, onNeedThumbnail]);

  function stop(event: MouseEvent) {
    event.stopPropagation();
  }

  const kept = mark === "keep";
  const trashMarked = mark === "trash";
  const facts = file ? fileFacts(file) : "";
  const species = insight?.speciesCode ? eBirdUrl(insight.speciesCode) : null;

  const card = (
    <article
      role="gridcell"
      className={cn(
        "group/card relative h-[256px] overflow-hidden rounded-[11px] border bg-card shadow-[0_3px_8px_rgb(0_0_0/0.04)] transition-shadow duration-200 hover:shadow-[0_9px_18px_rgb(0_0_0/0.12)]",
        (focused || selected) && "border-primary shadow-[0_0_0_1px_var(--primary),0_3px_8px_rgb(0_0_0/0.06)]",
        trashMarked && "opacity-80",
      )}
      aria-selected={selected}
      data-mark={mark}
      data-focused={focused || undefined}
      onClick={onSelect}
      onDoubleClick={(event) => {
        if (event.shiftKey || event.metaKey || event.ctrlKey) return;
        if (event.target instanceof HTMLElement && event.target.closest("button, a")) return;
        menu.onPreview?.(index);
      }}
      onContextMenu={() => menu.onFocusIndex?.(index)}
    >
      {thumbnailSrc ? (
        <img className="absolute inset-0 size-full object-cover" src={thumbnailSrc} alt={name} draggable={false} />
      ) : path ? (
        <div className="absolute inset-0 grid size-full place-items-center bg-photo-well text-[12px] text-muted-foreground">
          {failed ? (
            <span className="flex flex-col items-center gap-1.5" title={failure}>
              <ImageOff className="size-5" strokeWidth={1.6} />
              {t("No preview")}
            </span>
          ) : (
            <span className="animate-pulse">{t("Loading")}</span>
          )}
        </div>
      ) : (
        <div className="absolute inset-0 size-full bg-photo-well" style={{ background: sampleBackground(name) }} />
      )}
      <div
        className="pointer-events-none absolute inset-0 bg-[linear-gradient(to_bottom,rgb(0_0_0/0.18),transparent_32%,transparent_52%,rgb(0_0_0/0.3))]"
        aria-hidden="true"
      />
      <button
        type="button"
        className={cn(
          "absolute top-[11px] left-[11px] z-[3] grid size-7 place-items-center rounded-full text-white/90 outline-none focus-visible:ring-2 focus-visible:ring-white disabled:opacity-45",
          selected ? "bg-primary text-primary-foreground" : "bg-black/20 hover:bg-black/35",
        )}
        aria-pressed={selected}
        aria-label={selected ? t("Deselect {name}", { name }) : t("Select {name}", { name })}
        disabled={!canReview}
        onClick={(event) => {
          stop(event);
          onToggleSelected?.();
        }}
      >
        {selected ? <Check className="size-4" strokeWidth={2.4} /> : <span className="size-4 rounded-full border-[1.8px] border-current" />}
      </button>
      <div className="absolute top-[11px] right-[11px] z-[3] flex flex-col items-end gap-1">
        {guide === "new" && newBirdBadge && path ? (
          <button
            type="button"
            className="flex items-center gap-1 rounded-full bg-[#f2c94c] px-2 py-[5px] text-[9.5px] leading-none font-semibold text-[#3a2c00] shadow-[0_2px_8px_rgb(0_0_0/0.25)] outline-none hover:bg-[#f7d76b] focus-visible:ring-2 focus-visible:ring-white disabled:pointer-events-none"
            data-testid="new-bird-badge"
            disabled={!menu.onCollect}
            aria-label={t("New bird. Add {name} to the field guide", { name })}
            title={t("Not in your field guide yet. Click to add this photo.")}
            onClick={(event) => {
              stop(event);
              menu.onCollect?.(path);
            }}
          >
            <Sparkles className="size-3" />
            {t("New bird")}
          </button>
        ) : null}
        {guide === "collected" && path ? (
          <button
            type="button"
            className="flex items-center gap-1 rounded-full bg-primary px-2 py-[5px] text-[9.5px] leading-none font-semibold text-primary-foreground outline-none hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-white disabled:pointer-events-none"
            data-testid="in-guide-badge"
            disabled={!menu.onShowInGuide}
            aria-label={t("{name} is in the field guide. Show it there", { name })}
            title={t("In your field guide")}
            onClick={(event) => {
              stop(event);
              menu.onShowInGuide?.(path);
            }}
          >
            <BookOpenCheck className="size-3" />
            {t("In field guide")}
          </button>
        ) : null}
        {insight?.recommended ? (
          <span className="rounded-full bg-black/65 px-2 py-[5px] text-[9.5px] leading-none font-semibold text-white">{t("Recommended shot")}</span>
        ) : null}
        {insight?.recommendedDelete && !kept ? (
          <span className="rounded-full bg-amber-100 px-2 py-[5px] text-[9.5px] leading-none font-semibold text-amber-950">{t("Recommended for deletion")}</span>
        ) : null}
        {burst?.best ? (
          <span className="rounded-full bg-primary px-2 py-[5px] text-[9.5px] leading-none font-semibold text-primary-foreground">{t("Best in burst")}</span>
        ) : null}
        {burst && menu.onOpenBurst ? (
          <button
            type="button"
            className="flex items-center gap-1 rounded-full bg-black/65 px-2 py-[5px] text-[9.5px] leading-none font-semibold text-white outline-none hover:bg-black/80 focus-visible:ring-2 focus-visible:ring-white"
            onClick={(event) => {
              stop(event);
              menu.onOpenBurst?.(burst.id);
            }}
            aria-label={plural(burst.count, "Show the {count} frame of this burst", "Show the {count} frames of this burst")}
            title={t("See every frame")}
          >
            <Layers className="size-3" />
            {burst.collapsed ? t("Burst · {count}", { count: burst.count }) : t("Burst")}
          </button>
        ) : null}
        {video ? (
          <span className="flex items-center gap-1 rounded-full bg-black/65 px-2 py-[5px] text-[9.5px] leading-none font-semibold text-white" data-testid="video-badge">
            <Play className="size-3 fill-current" />
            {file?.duration ? durationLabel(file.duration) : t("Video")}
          </span>
        ) : null}
      </div>
      <div className="absolute inset-x-0 bottom-0 z-[2]">
        <div className="flex items-end gap-[5px] p-2.5">
          {kept ? (
            <span className="rounded-full bg-primary px-2.5 py-1.5 text-[9.5px] leading-none font-semibold text-primary-foreground">{t("Favorite")}</span>
          ) : (
            <span />
          )}
          <span className="flex-1" />
          <RoundButton
            label={trashMarked ? t("Unmark {name} for Trash", { name }) : t("Mark {name} for Trash", { name })}
            on={trashMarked}
            tone="trash"
            disabled={!canReview}
            onClick={(event) => {
              stop(event);
              onToggleTrash?.();
            }}
          >
            <Trash2 className={cn("size-4", trashMarked && "fill-current/20")} strokeWidth={1.8} />
          </RoundButton>
          <RoundButton
            label={kept ? t("Remove {name} from Favorites", { name }) : t("Add {name} to Favorites", { name })}
            on={kept}
            tone="heart"
            disabled={!canReview}
            onClick={(event) => {
              stop(event);
              onToggleKeep?.();
            }}
          >
            <Heart className={cn("size-4", kept && "fill-current")} strokeWidth={1.8} />
          </RoundButton>
        </div>
        <div className="flex flex-col gap-[3px] bg-black/55 px-3 pt-2.5 pb-1.5 text-white backdrop-blur-[2px]">
          <span className="truncate text-[12px] font-semibold" data-testid={insight ? "bird-insight" : undefined}>
            {video ? t("Video") : insight ? birdStatusTitle(insight) : t("Not identified")}
          </span>
          <span className="truncate text-[10.5px] font-medium text-white/90" title={name}>
            {name}
          </span>
          {facts ? <span className="truncate text-[10px] text-white/75 tabular-nums">{facts}</span> : null}
          {file ? (
            <span className="text-[10px] text-white/75" title={file.capturedAt ? t("Date taken") : t("File modification date (capture date unavailable)")}>
              {photoDateLabel(photoTime(file))}
            </span>
          ) : null}
          <span className="-ml-0.5 flex" aria-label={t("{count} stars", { count: rating })}>
            {Array.from({ length: 5 }, (_, starIndex) => {
              const stars = starIndex + 1;
              const filled = stars <= rating;
              return (
                <button
                  key={stars}
                  type="button"
                  className="grid size-[18px] place-items-center rounded-sm text-[#f2c94c] outline-none focus-visible:ring-1 focus-visible:ring-white disabled:opacity-45"
                  aria-label={plural(stars, "Rate {name} {count} star", "Rate {name} {count} stars", { name })}
                  disabled={!canReview}
                  onClick={(event) => {
                    stop(event);
                    onRate?.(stars);
                  }}
                >
                  <Star className={cn("size-3", filled ? "fill-current" : "opacity-80")} strokeWidth={filled ? 1.5 : 1.8} />
                </button>
              );
            })}
          </span>
        </div>
      </div>
    </article>
  );

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{card}</ContextMenuTrigger>
      <ContextMenuContent className="w-60" aria-label={t("Actions for {name}", { name })}>
        <ContextMenuItem onSelect={() => menu.onPreview?.(index)}>
          {video ? <Play /> : <Eye />}
          {video ? t("Play") : t("Preview")}
          <ContextMenuShortcut>Space</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => menu.onInspect?.(index)}>
          <PanelRight />
          {t("Show details")}
        </ContextMenuItem>
        {menu.onCompare && (menu.selectedCount ?? 0) >= 2 ? (
          <ContextMenuItem onSelect={() => menu.onCompare?.()}>
            <Columns2 />
            {t("Compare {count} selected", { count: menu.selectedCount ?? 0 })}
          </ContextMenuItem>
        ) : null}
        {burst && menu.onOpenBurst ? (
          <ContextMenuItem onSelect={() => menu.onOpenBurst?.(burst.id)}>
            <Layers />
            {plural(burst.count, "Show {count} burst frame", "Show {count} burst frames")}
          </ContextMenuItem>
        ) : null}
        <ContextMenuSeparator />
        <ContextMenuSub>
          <ContextMenuSubTrigger disabled={!canReview} className="gap-2">
            <Star />
            {t("Rating")}
          </ContextMenuSubTrigger>
          <ContextMenuSubContent className="w-44">
            <ContextMenuRadioGroup value={String(rating)} onValueChange={(value) => onRate?.(Number(value))}>
              {[5, 4, 3, 2, 1, 0].map((stars) => (
                <ContextMenuRadioItem key={stars} value={String(stars)}>
                  {stars === 0 ? t("No rating") : plural(stars, "{count} star", "{count} stars")}
                  <ContextMenuShortcut>{stars}</ContextMenuShortcut>
                </ContextMenuRadioItem>
              ))}
            </ContextMenuRadioGroup>
          </ContextMenuSubContent>
        </ContextMenuSub>
        <ContextMenuItem disabled={!canReview} onSelect={() => onToggleKeep?.()}>
          <Heart />
          {kept ? t("Remove from Favorites") : t("Add to Favorites")}
          <ContextMenuShortcut>K</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuItem disabled={!canReview} variant={trashMarked ? "default" : "destructive"} onSelect={() => onToggleTrash?.()}>
          <Trash2 />
          {trashMarked ? t("Unmark for Trash") : t("Mark for Trash")}
          <ContextMenuShortcut>{keyLabel("trash")}</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuItem disabled={!canReview} onSelect={() => onToggleSelected?.()}>
          <Check />
          {selected ? t("Deselect") : t("Select")}
        </ContextMenuItem>
        {path && !video && (menu.onChooseSpecies || menu.onEdit || menu.onExternalEditor || menu.onShare) ? (
          <>
            <ContextMenuSeparator />
            {menu.onChooseSpecies ? (
              <ContextMenuItem disabled={!canReview} onSelect={() => menu.onChooseSpecies?.(path)}>
                <Bird />
                {t("Choose bird species…")}
              </ContextMenuItem>
            ) : null}
            {guide && guide !== "collected" && menu.onCollect ? (
              <ContextMenuItem onSelect={() => menu.onCollect?.(path)}>
                <BookOpen />
                {t("Add to field guide")}
              </ContextMenuItem>
            ) : null}
            {guide === "collected" && menu.onShowInGuide ? (
              <ContextMenuItem onSelect={() => menu.onShowInGuide?.(path)}>
                <BookOpenCheck />
                {t("Show in field guide")}
              </ContextMenuItem>
            ) : null}
            {menu.onEdit ? (
              <ContextMenuItem onSelect={() => menu.onEdit?.(path)}>
                <Crop />
                {t("Edit photo…")}
              </ContextMenuItem>
            ) : null}
            {menu.onExternalEditor ? (
              <ContextMenuItem onSelect={() => menu.onExternalEditor?.(path)}>
                <SquareArrowOutUpRight />
                {t("Open in external editor")}
              </ContextMenuItem>
            ) : null}
            {menu.onShare ? (
              <ContextMenuItem onSelect={() => menu.onShare?.(path)}>
                <Share2 />
                {t("Share…")}
              </ContextMenuItem>
            ) : null}
            {menu.onLivePhoto && burst && burst.count > 1 ? (
              <ContextMenuItem onSelect={() => menu.onLivePhoto?.(path)}>
                <CircleDot />
                {t("Make Live Photo…")}
              </ContextMenuItem>
            ) : null}
          </>
        ) : null}
        {path ? (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={() => menu.onReveal?.(path)} disabled={!menu.onReveal}>
              <FolderSearch />
              {revealLabel()}
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => menu.onCopyPath?.(path)} disabled={!menu.onCopyPath}>
              <Copy />
              {t("Copy file path")}
            </ContextMenuItem>
          </>
        ) : null}
        {species ? (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={() => menu.onOpenLink?.(species)} disabled={!menu.onOpenLink}>
              <ExternalLink />
              {t("{name} on eBird", { name: insight?.label ?? "" })}
            </ContextMenuItem>
          </>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
}

function RoundButton({
  label,
  on,
  tone,
  disabled,
  onClick,
  children,
}: {
  label: string;
  on: boolean;
  tone: "trash" | "heart";
  disabled: boolean;
  onClick: (event: MouseEvent) => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={on}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "grid size-7 place-items-center rounded-full outline-none transition-colors focus-visible:ring-2 focus-visible:ring-white disabled:opacity-45",
        !on && "bg-black/55 text-white hover:bg-black/70",
        on && tone === "heart" && "bg-primary text-primary-foreground",
        on && tone === "trash" && "bg-card text-destructive",
      )}
    >
      {children}
    </button>
  );
}

function fileFacts(file: PhotoFileInfo): string {
  const size = file.width && file.height ? `${file.width} × ${file.height}` : t("Dimensions unavailable");
  return `${size} · ${fileSize(file.bytes)}`;
}

function photoDateLabel(modifiedUnixMs: number): string {
  if (!Number.isFinite(modifiedUnixMs) || modifiedUnixMs <= 0) return "";
  return new Intl.DateTimeFormat(locale(), { dateStyle: "medium" }).format(new Date(modifiedUnixMs));
}

function sampleBackground(name: string): string {
  const index = Number(name.replace(/\D/g, "")) || 0;
  const tone = 28 + (index % 7) * 8;
  return `linear-gradient(160deg, hsl(148 ${36 + (index % 5) * 4}% ${tone}%), hsl(42 28% ${78 - (index % 4) * 6}%))`;
}

/** Native grid minima, including the 12px gutter between cards. */
export function gridColumns(width: number, minimumWidth: number): number {
  return Math.max(1, Math.floor((width + 12) / (minimumWidth + 12)));
}
