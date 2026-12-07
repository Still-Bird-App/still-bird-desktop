import { useEffect, useState, type ComponentProps, type ReactNode } from "react";
import {
  Bird,
  BookOpen,
  CalendarDays,
  Check,
  ChevronDown,
  CalendarClock,
  Copy,
  ChevronRight,
  CircleHelp,
  FolderInput,
  FolderTree,
  FolderOpen,
  Heart,
  Images,
  Layers,
  LayoutGrid,
  Leaf,
  Lock,
  ScanLine,
  ScanSearch,
  RefreshCw,
  Server,
  Smartphone,
  Settings,
  Sparkles,
  Square,
  Star,
  Trash2,
  Video,
  type LucideIcon,
} from "lucide-react";
import { localBirdName } from "@/model/birdNames";
import { dayLabel, type DayCount } from "@/model/dates";
import { locale, plural, t, useLanguage } from "@/lib/i18n";
import {
  BIRD_ROW_LIMIT,
  visibleSpecies,
  type IdentifyProgress,
  type LibraryCounts,
  type LibraryView,
} from "@/model/libraryView";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Separator } from "@/components/ui/separator";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useSettings } from "@/lib/settings";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { cn } from "@/lib/utils";
import { PHONE_SHARING_AVAILABLE } from "../../../shared/mobile";
import { isPhotosAlbumFolder } from "../../../shared/photosLibrary";
import { BrandMark } from "./BrandMark";

type SidebarProps = {
  libraryKey: string | null;
  hasLibrary: boolean;
  busy: boolean;
  identifying: boolean;
  identifyProgress: IdentifyProgress | null;
  canChooseFolder: boolean;
  canReload: boolean;
  canFindBestShots: boolean;
  counts: LibraryCounts;
  days?: DayCount[];
  view: LibraryView;
  onView: (view: LibraryView) => void;
  onHome?: () => void;
  onChooseFolder: () => void;
  onOpenRecent?: (path: string) => void;
  onImportPhotos?: () => void;
  /** Browse the Mac's Photos library in place. */
  onOpenPhotos?: () => void;
  onReload: () => void;
  /** Scan the open folder again, keeping only the photos from chosen dates. */
  onScanByTime?: () => void;
  /** Smart recognition: score the folder, then show the recommended shots. */
  onFindBestShots: () => void;
  onAnalyzeBoth?: () => void;
  /** Smart recognition: identify the birds in the folder and stay in this view. */
  onIdentifyBirds?: () => void;
  /** Stops a running pass; without it the stop button falls back to onFindBestShots, which toggles. */
  onStopIdentifying?: () => void;
  /** Running the burst comparison. */
  pickingFrames?: boolean;
  pickProgress?: IdentifyProgress | null;
  /** Stops the burst comparison; it starts from the Bursts view. */
  onStopPickingFrames?: () => void;
  canOrganize?: boolean;
  onOrganize?: () => void;
  canOrganizeByTaxonomy?: boolean;
  onOrganizeByTaxonomy?: () => void;
  onConnectMobile?: () => void;
  /** Name of the connected phone ("" when unnamed), or null when none is connected. */
  connectedPhone?: string | null;
  onConnectServer?: () => void;
  onSettings?: () => void;
  onGettingStarted?: () => void;
  /** The field guide: species collected, whether its page is showing, and how to open it. */
  fieldGuide?: { count: number; active: boolean; onOpen: () => void };
  /** Labels of species in this folder that the field guide doesn't have yet. */
  newSpecies?: ReadonlySet<string>;
};

const DAY_ROW_LIMIT = 6;

export function Sidebar({
  libraryKey,
  hasLibrary,
  busy,
  identifying,
  identifyProgress,
  canChooseFolder,
  canReload,
  canFindBestShots,
  counts,
  days = [],
  view,
  onView,
  onHome,
  onChooseFolder,
  onOpenRecent,
  onImportPhotos,
  onOpenPhotos,
  onReload,
  onScanByTime,
  onFindBestShots,
  onAnalyzeBoth,
  onIdentifyBirds,
  onStopIdentifying,
  pickingFrames = false,
  pickProgress = null,
  onStopPickingFrames,
  canOrganize = false,
  onOrganize,
  canOrganizeByTaxonomy = false,
  onOrganizeByTaxonomy,
  onConnectMobile,
  connectedPhone = null,
  onConnectServer,
  onSettings,
  onGettingStarted,
  fieldGuide,
  newSpecies,
}: SidebarProps) {
  useLanguage();
  const { recentFolders } = useSettings();
  const otherFolders = recentFolders.filter((path) => path !== libraryKey);
  const offersRecentFolders = Boolean(onOpenRecent);
  const offersSources = (offersRecentFolders && hasLibrary) || Boolean(onImportPhotos || onOpenPhotos || onConnectServer);
  const phoneComingSoon = t("Connect phone (Coming soon)");
  const [libraryOpen, setLibraryOpen] = useState(true);
  const [datesOpen, setDatesOpen] = useState(false);
  const [showAllDays, setShowAllDays] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(true);
  const [ratingsOpen, setRatingsOpen] = useState(true);
  const [birdsOpen, setBirdsOpen] = useState(true);
  const [bestOpen, setBestOpen] = useState(true);
  const [showAllBirds, setShowAllBirds] = useState(false);
  useEffect(() => {
    setShowAllBirds(false);
    setShowAllDays(false);
  }, [libraryKey]);
  const selectedDay = view.kind === "day" ? view.day : null;
  const shownDays = showAllDays ? days : days.filter((item, index) => index < DAY_ROW_LIMIT || item.day === selectedDay);

  const selectedSpecies = view.kind === "species" ? view.label : null;
  const shownSpecies = visibleSpecies(counts.species, selectedSpecies, showAllBirds);
  const hiddenSpecies = counts.species.length - shownSpecies.length;

  function chooseSpecies(label: string) {
    if (view.kind === "species" && view.label === label) onView({ kind: "all" });
    else onView({ kind: "species", label });
  }

  const folderButton = (
    <NavButton
      icon={FolderOpen}
      title={busy ? t("Scanning…") : hasLibrary ? t("Change folder") : t("Choose folder")}
      label={busy ? t("Scanning…") : hasLibrary ? t("Change folder") : t("Choose folder")}
      hint={offersSources ? t("More photo sources") : t("Open a photo folder")}
      emphasis
      disabled={!canChooseFolder}
      onClick={offersSources ? undefined : onChooseFolder}
      status={offersSources ? <ChevronDown className="ml-auto size-3.5 shrink-0" /> : undefined}
      className="min-w-0 flex-1"
    />
  );

  return (
    <aside
      className="flex w-[248px] shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground"
      aria-label={t("Sidebar")}
      data-testid="sidebar"
    >
      <div className="flex items-center gap-2.5 px-4 pt-4 pb-3">
        <button type="button" onClick={onHome} disabled={!onHome || !canChooseFolder}
          aria-label={t("Back to home")} title={t("Back to home")}
          className="grid size-9 place-items-center rounded-[10px] bg-primary/10 outline-none hover:bg-primary/20 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50">
          <BrandMark className="size-8" />
        </button>
        <div className="leading-tight">
          <p className="text-[15px] font-semibold tracking-[-0.02em]">Still</p>
          <p className="text-[11px] text-muted-foreground">{t("Bird photography")}</p>
        </div>
      </div>
      <div className="flex flex-col gap-0.5 px-2.5 pb-2.5">
        {/* Where photos come from: the folder, scanning it again, and the rarer sources in one menu. */}
        <div className="flex items-center gap-0.5">
          {offersSources ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild disabled={!canChooseFolder}>{folderButton}</DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-80 max-w-[calc(100vw-2rem)]">
                {offersRecentFolders ? (
                  <>
                    <DropdownMenuLabel>{t("Recent folders")}</DropdownMenuLabel>
                    {otherFolders.length === 0 ? (
                      <p className="px-2 py-1.5 text-xs text-muted-foreground">{t("No other recent folders.")}</p>
                    ) : otherFolders.map((path) => {
                      const album = isPhotosAlbumFolder(path);
                      return (
                        <DropdownMenuItem key={path} title={album ? t("An album in your Photos library") : path} disabled={!canChooseFolder} onSelect={() => onOpenRecent?.(path)}>
                          {album ? <Images /> : <FolderOpen />}
                          <span className="min-w-0">
                            <span className="block truncate">{path.split(/[\\/]/).filter(Boolean).pop() || path}</span>
                            <span className="block truncate text-xs text-muted-foreground">{album ? t("Photos library") : path}</span>
                          </span>
                        </DropdownMenuItem>
                      );
                    })}
                    <DropdownMenuSeparator />
                  </>
                ) : null}
                <DropdownMenuItem disabled={!canChooseFolder} onSelect={onChooseFolder}>
                  <FolderOpen />
                  {hasLibrary ? t("Choose another folder…") : t("Choose folder")}
                </DropdownMenuItem>
                {onImportPhotos || onOpenPhotos || onConnectServer ? <DropdownMenuSeparator /> : null}
                {onOpenPhotos ? (
                  <DropdownMenuItem
                    disabled={!canChooseFolder}
                    onSelect={onOpenPhotos}
                    title={t("Browse an album where it is. Nothing is copied or moved.")}
                  >
                    <Images />
                    {t("Open Photos library…")}
                  </DropdownMenuItem>
                ) : null}
                {onImportPhotos ? (
                  <DropdownMenuItem disabled={!canChooseFolder} onSelect={onImportPhotos}>
                    <Copy />
                    {t("Import copies from Photos…")}
                  </DropdownMenuItem>
                ) : null}
                {onConnectServer ? (
                  <DropdownMenuItem
                    disabled={!canChooseFolder}
                    onSelect={onConnectServer}
                    title={t("Open bird photos on a NAS or another SMB file server.")}
                  >
                    <Server />
                    {t("Connect to server…")}
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : folderButton}
          <IconButton icon={RefreshCw} label={t("Reload")} hint={t("Scan this folder again")} disabled={!canReload} onClick={onReload} />
          {onScanByTime ? (
            <IconButton icon={CalendarClock} label={t("Scan by time…")} hint={t("Scan this folder again, keeping only photos from the dates you choose")} disabled={!canReload} onClick={onScanByTime} />
          ) : null}
        </div>
        {onConnectMobile ? (
          !PHONE_SHARING_AVAILABLE ? (
            <NavButton icon={Smartphone} disabled
              title={phoneComingSoon}
              label={phoneComingSoon}
              hint={phoneComingSoon}
              className="text-muted-foreground disabled:opacity-100"
            />
          ) : connectedPhone === null ? (
            <NavButton icon={Smartphone} disabled={false} title={t("Connect phone")} label={t("Connect phone")} hint={t("Browse this folder on your phone.")} onClick={onConnectMobile} />
          ) : (
            <NavButton icon={Smartphone} disabled={false} emphasis
              title={t("Connected phone: {name}", { name: connectedPhone || t("Phone") })}
              label={connectedPhone || t("Phone connected")}
              hint={t("{name} is connected. Only one phone can be connected at a time.", { name: connectedPhone || t("A phone") })}
              status={<span aria-hidden className="ml-auto size-2 shrink-0 rounded-full bg-emerald-500" />}
              onClick={onConnectMobile}
            />
          )
        ) : null}
        {/* The first step of the workflow stays in reach however long the albums below grow. */}
        <div className="px-1 pt-1.5">
          {identifying ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="w-full rounded-full"
              onClick={onStopIdentifying ?? onFindBestShots}
              disabled={!canFindBestShots}
            >
              <Square className="size-3 fill-current" />
              {t("Stop")}
            </Button>
          ) : (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  size="sm"
                  className="w-full rounded-full"
                  disabled={!canFindBestShots}
                  title={t("Find best shots or identify birds in this folder")}
                >
                  <Sparkles />
                  {t("Smart recognition")}
                  <ChevronDown className="size-3.5 opacity-80" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-(--radix-dropdown-menu-trigger-width) min-w-56">
                <DropdownMenuItem
                  onSelect={onFindBestShots}
                  title={t("Score sharpness, exposure, and bird detail without identifying species")}
                >
                  <Sparkles />
                  {t("Find best shots")}
                </DropdownMenuItem>
                {onIdentifyBirds ? (
                  <DropdownMenuItem onSelect={onIdentifyBirds} title={t("Suggest a species for each photo with a bird")}>
                    <ScanSearch />
                    {t("Bird identification")}
                  </DropdownMenuItem>
                ) : null}
                {onAnalyzeBoth ? (
                  <DropdownMenuItem onSelect={onAnalyzeBoth} title={t("Identify bird species and find best shots")}>
                    <Sparkles />
                    {t("Both")}
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
        {identifying && identifyProgress ? (
          <div className="flex flex-col gap-1.5 px-2.5 pt-1.5" data-testid="best-shot-progress">
            <Progress
              value={(identifyProgress.done / Math.max(identifyProgress.total, 1)) * 100}
              aria-label={t("Smart recognition progress")}
              className="h-1.5 bg-sidebar-accent"
            />
            <p className="text-[11.5px] tabular-nums text-muted-foreground">
              {t("Checked {done} of {total} photos…", { done: identifyProgress.done, total: identifyProgress.total })}
            </p>
          </div>
        ) : null}
      </div>
      <Separator className="bg-sidebar-border" />
      <div className="min-h-0 flex-1 overflow-y-auto px-2.5 pt-2 pb-3">
        {fieldGuide ? (
          <div className="pb-2">
            <button
              type="button"
              aria-label={t("Field guide")}
              aria-current={fieldGuide.active ? "page" : undefined}
              title={t("Your collection: up to three photos of every species")}
              onClick={fieldGuide.onOpen}
              className={cn(
                "flex h-10 w-full items-center gap-2.5 rounded-lg border px-2.5 text-left text-[13px] font-medium outline-none transition-colors",
                "hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring/50",
                fieldGuide.active ? "border-primary/40 bg-sidebar-accent text-sidebar-accent-foreground" : "border-sidebar-border bg-background/50",
              )}
            >
              <BookOpen className="size-4 shrink-0 text-primary" strokeWidth={1.8} />
              <span className="min-w-0 flex-1 truncate">{t("Field guide")}</span>
              <span className="rounded-full bg-primary/12 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-primary">
                {plural(fieldGuide.count, "{count} species", "{count} species")}
              </span>
            </button>
          </div>
        ) : null}
        <Section title={t("Bird library")} expanded={libraryOpen} onToggle={() => setLibraryOpen((open) => !open)}>
          <NavRow icon={LayoutGrid} title={t("All photos")} count={hasLibrary ? counts.all : null} active={hasLibrary && view.kind === "all"} disabled={!hasLibrary} onClick={() => onView({ kind: "all" })} />
          <NavRow icon={Heart} title={t("Favorites")} count={hasLibrary ? counts.favorites : null} active={hasLibrary && view.kind === "favorites"} disabled={!hasLibrary} onClick={() => onView({ kind: "favorites" })} />
          <NavRow icon={Heart} title={t("Not favorited")} count={hasLibrary ? counts.all - counts.favorites : null} active={hasLibrary && view.kind === "notFavorites"} disabled={!hasLibrary} onClick={() => onView({ kind: "notFavorites" })} />
          <NavRow icon={Trash2} title={t("For Trash")} count={hasLibrary ? counts.trash : null} active={hasLibrary && view.kind === "trash"} disabled={!hasLibrary} onClick={() => onView({ kind: "trash" })} />
          {hasLibrary && counts.videos > 0 ? (
            <NavRow icon={Video} title={t("Videos")} count={counts.videos} active={view.kind === "videos"} disabled={false} onClick={() => onView({ kind: "videos" })} />
          ) : null}
        </Section>
        <Section title={t("Rating albums")} expanded={ratingsOpen} onToggle={() => setRatingsOpen((open) => !open)}>
          {[5, 4, 3, 2, 1, 0].map((rating) => (
            <NavRow
              key={rating}
              icon={Star}
              title={rating === 0 ? t("Unrated") : plural(rating, "{count} star", "{count} stars")}
              count={hasLibrary ? counts.ratings[rating] : null}
              active={hasLibrary && view.kind === "rating" && view.rating === rating}
              disabled={!hasLibrary}
              onClick={() => onView({ kind: "rating", rating })}
            />
          ))}
        </Section>
        <Section title={t("Birds")} expanded={birdsOpen} onToggle={() => setBirdsOpen((open) => !open)}>
          <NavRow icon={Bird} title={t("Birds detected")} count={hasLibrary ? counts.birdsDetected : null} active={hasLibrary && view.kind === "birdsDetected"} disabled={!hasLibrary} onClick={() => onView({ kind: "birdsDetected" })} />
          <NavRow icon={ScanLine} title={t("No bird found")} count={hasLibrary ? counts.noBird : null} active={hasLibrary && view.kind === "noBird"} disabled={!hasLibrary} onClick={() => onView({ kind: "noBird" })} />
          {hasLibrary && counts.species.length === 0 ? (
            <p className="px-2.5 py-1.5 text-[12px] text-muted-foreground">{t("No species yet.")}</p>
          ) : null}
          {shownSpecies.map((bird) => {
            const active = hasLibrary && selectedSpecies === bird.label;
            return (
              <ContextMenu key={bird.label}>
                <ContextMenuTrigger asChild disabled={!hasLibrary}>
                  <NavRow
                    icon={active ? Check : Bird}
                    title={localBirdName(bird.label, counts.codes?.[bird.label])}
                    count={bird.count}
                    fresh={newSpecies?.has(bird.label)}
                    active={active}
                    disabled={!hasLibrary}
                    onClick={() => chooseSpecies(bird.label)}
                  />
                </ContextMenuTrigger>
                <ContextMenuContent className="w-52">
                  <ContextMenuItem onSelect={() => onView({ kind: "species", label: bird.label })}>
                    {plural(bird.count, "Show {count} photo", "Show {count} photos")}
                  </ContextMenuItem>
                  {active ? <ContextMenuItem onSelect={() => onView({ kind: "all" })}>{t("Show all photos")}</ContextMenuItem> : null}
                </ContextMenuContent>
              </ContextMenu>
            );
          })}
          {counts.species.length > BIRD_ROW_LIMIT && hiddenSpecies > 0 ? (
            <button type="button" className="px-2.5 py-1 text-left text-[12px] font-medium text-primary hover:underline" onClick={() => setShowAllBirds(true)}>
              {t("Show {count} more", { count: hiddenSpecies })}
            </button>
          ) : null}
          {showAllBirds && counts.species.length > BIRD_ROW_LIMIT ? (
            <button type="button" className="px-2.5 py-1 text-left text-[12px] font-medium text-primary hover:underline" onClick={() => setShowAllBirds(false)}>
              {t("Show fewer")}
            </button>
          ) : null}
        </Section>
        {hasLibrary && days.length > 0 ? (
          <Section title={t("Dates")} expanded={datesOpen} onToggle={() => setDatesOpen((open) => !open)}>
            {shownDays.map((item) => (
              <NavRow
                key={item.day}
                icon={selectedDay === item.day ? Check : CalendarDays}
                title={dayLabel(item.day, locale())}
                count={item.count}
                active={selectedDay === item.day}
                disabled={false}
                onClick={() => onView(selectedDay === item.day ? { kind: "all" } : { kind: "day", day: item.day })}
              />
            ))}
            {days.length > DAY_ROW_LIMIT ? (
              <button type="button" className="px-2.5 py-1 text-left text-[12px] font-medium text-primary hover:underline" onClick={() => setShowAllDays(!showAllDays)}>
                {showAllDays ? t("Show fewer") : t("Show {count} more", { count: days.length - shownDays.length })}
              </button>
            ) : null}
          </Section>
        ) : null}
        <Separator className="my-2 bg-sidebar-border" />
        <Section title={t("Your best shots")} expanded={bestOpen} onToggle={() => setBestOpen((open) => !open)}>
          <NavRow icon={Sparkles} title={t("Recommended shots")} count={hasLibrary ? counts.best : null} active={hasLibrary && view.kind === "best"} disabled={!hasLibrary} onClick={() => onView({ kind: "best" })} />
          <NavRow icon={Trash2} title={t("Recommended for deletion")} count={hasLibrary ? counts.recommendedDelete : null} active={hasLibrary && view.kind === "recommendedDelete"} disabled={!hasLibrary} onClick={() => onView({ kind: "recommendedDelete" })} />
          <NavRow
            icon={Layers}
            title={t("Bursts")}
            count={hasLibrary ? counts.bursts : null}
            active={hasLibrary && (view.kind === "bursts" || view.kind === "burst")}
            disabled={!hasLibrary}
            onClick={() => onView({ kind: "bursts" })}
          />
          {pickingFrames && pickProgress ? (
            <div className="flex items-center gap-2 px-2.5 pt-1.5">
              <p className="min-w-0 flex-1 text-[11.5px] tabular-nums text-muted-foreground">
                {t("Compared {done} of {total} frames…", { done: pickProgress.done, total: pickProgress.total })}
              </p>
              {onStopPickingFrames ? (
                <button
                  type="button"
                  className="shrink-0 rounded text-[11.5px] font-medium text-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-sidebar-ring/50"
                  aria-label={t("Stop comparing frames")}
                  onClick={onStopPickingFrames}
                >
                  {t("Stop")}
                </button>
              ) : null}
            </div>
          ) : null}
        </Section>
        {hasLibrary && (onOrganize || onOrganizeByTaxonomy) ? (
          <Section title={t("Photo tools")} expanded={toolsOpen} onToggle={() => setToolsOpen((open) => !open)}>
            {onOrganize ? <NavRow icon={FolderInput} title={t("Organize by date…")} count={null} active={false} disabled={!canOrganize} onClick={onOrganize} /> : null}
            {onOrganizeByTaxonomy ? (
              <NavRow icon={FolderTree} title={t("Organize by taxonomy…")} count={null} active={false} disabled={!canOrganizeByTaxonomy} onClick={onOrganizeByTaxonomy} />
            ) : null}
          </Section>
        ) : null}
      </div>
      {hasLibrary ? null : (
        <div className="mx-3 mb-2 rounded-xl border border-sidebar-border bg-background/60 p-3.5 [@media(max-height:940px)]:hidden">
          <Leaf className="mb-2 size-4 text-primary" />
          <p className="text-[13px] leading-snug font-semibold whitespace-pre-line">{`${t("Every bird.")}\n${t("A story to keep.")}`}</p>
          <p className="mt-1 text-[11.5px] text-muted-foreground">{t("Your bird photography, thoughtfully organized.")}</p>
        </div>
      )}
      <div className="flex items-center gap-1.5 border-t border-sidebar-border px-4 py-2 text-[11px] text-muted-foreground">
        <Lock className="size-3" />
        <span className="flex-1">{t("Private by design")}</span>
        {onGettingStarted ? (
          <button type="button" className="grid size-6 place-items-center rounded hover:bg-sidebar-accent hover:text-foreground" aria-label={t("Quick start")} title={t("Quick start")} onClick={onGettingStarted}>
            <CircleHelp className="size-3.5" />
          </button>
        ) : null}
        {onSettings ? (
          <button type="button" className="grid size-6 place-items-center rounded hover:bg-sidebar-accent hover:text-foreground" aria-label={t("Settings")} title={t("Settings")} onClick={onSettings}>
            <Settings className="size-3.5" />
          </button>
        ) : null}
      </div>
    </aside>
  );
}

function Section({ title, expanded, onToggle, children }: { title: string; expanded: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-px pb-1.5">
      <button
        type="button"
        className="group flex h-7 items-center justify-between rounded-md px-2.5 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring/50"
        aria-expanded={expanded}
        onClick={onToggle}
      >
        <span className="eyebrow">{title}</span>
        <ChevronRight className={cn("size-3.5 transition-transform duration-150", expanded && "rotate-90")} />
      </button>
      {expanded ? children : null}
    </section>
  );
}

function NavButton({
  icon: Icon,
  title,
  label,
  hint,
  emphasis = false,
  disabled,
  onClick,
  status,
  className,
  ...rest
}: {
  icon: LucideIcon;
  title: string;
  label: string;
  hint: string;
  emphasis?: boolean;
  disabled: boolean;
  onClick?: () => void;
  status?: ReactNode;
  className?: string;
} & Omit<ComponentProps<"button">, "title" | "onClick">) {
  return (
    <button
      type="button"
      {...rest}
      aria-label={title}
      title={hint}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13px] font-medium outline-none transition-colors",
        "hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring/50 disabled:opacity-45 disabled:hover:bg-transparent",
        emphasis && "text-primary",
        className,
      )}
    >
      <Icon className="size-4 shrink-0" strokeWidth={1.8} />
      <span className="min-w-0 truncate">{label}</span>
      {status}
    </button>
  );
}

type IconButtonProps = {
  icon: LucideIcon;
  label: string;
  hint: string;
  disabled: boolean;
} & Omit<ComponentProps<"button">, "title" | "disabled">;

/** A square companion to a [NavButton]; a menu trigger passes its own handlers through. */
function IconButton({ icon: Icon, label, hint, disabled, className, ...rest }: IconButtonProps) {
  return (
    <button
      type="button"
      {...rest}
      aria-label={label}
      title={hint}
      disabled={disabled}
      className={cn(
        "grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground outline-none transition-colors",
        "hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring/50 disabled:opacity-45 disabled:hover:bg-transparent",
        className,
      )}
    >
      <Icon className="size-4" strokeWidth={1.8} />
    </button>
  );
}

type NavRowProps = {
  icon: LucideIcon;
  title: string;
  count: number | null;
  active: boolean;
  disabled: boolean;
  onClick: () => void;
  /** A species the field guide doesn't have yet. */
  fresh?: boolean;
} & Omit<ComponentProps<"button">, "title" | "onClick">;

function NavRow({ icon: Icon, title, count, active, disabled, onClick, fresh, className, ...rest }: NavRowProps) {
  return (
    <button
      type="button"
      {...rest}
      aria-label={title}
      aria-current={active ? "page" : undefined}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "group flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] outline-none transition-colors",
        "hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring/50 disabled:opacity-45 disabled:hover:bg-transparent",
        active && "bg-sidebar-accent font-medium text-sidebar-accent-foreground",
        className,
      )}
    >
      <Icon className={cn("size-4 shrink-0", active ? "text-primary" : "text-muted-foreground")} strokeWidth={1.8} />
      <span className="min-w-0 flex-1 truncate">{title}</span>
      {fresh ? <span className="size-1.5 shrink-0 rounded-full bg-[#e0b020]" title={t("Not in your field guide yet")} data-testid="new-species-dot" /> : null}
      {count !== null ? (
        <span className="text-[11.5px] tabular-nums text-muted-foreground" aria-hidden="true">
          {count}
        </span>
      ) : null}
    </button>
  );
}
