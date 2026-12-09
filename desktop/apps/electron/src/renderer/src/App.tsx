import { resolveGroupSort, taxonomicGrouping, type PhotoGrouping, type GroupSort, type WithinSort, type Direction } from "../../shared/photoOrder";
import { PHONE_SHARING_AVAILABLE } from "../../shared/mobile";
import { FirstOpenScanDialog } from "@/components/FirstOpenScanDialog";
import { FolderRegionDialog } from "@/components/FolderRegionDialog";
import { BirdModelsDialog } from "@/components/BirdModelsDialog";
import { SoftwareUpdate } from "@/components/SoftwareUpdate";
import { MobileSharingDialog } from "@/components/MobileSharingDialog";
import { editedCopyFilename, editedCopyPath, exportExtension, isInsideFolder, isSamePath } from "@/model/editedCopy";
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { ArrowDownWideNarrow, BookOpen, CalendarClock, CircleDot, CirclePause, Columns2, FilterX, Grid2x2, Grid3x3, Images, Keyboard, Layers, Search, Square, Trash2, Undo2, Wand2, X } from "lucide-react";
import {
  canBulkMarkForTrash,
  forgetRemoved,
  recommendedTrashIndices,
  insertPhotos,
  rememberTrash,
  removePhotos,
  trashCandidates,
  trashConfirmation,
  trashResultMessage,
  type PhotoStamp,
} from "@/model/trash";
import {
  addScannedPhotos,
  createThumbnailLoader,
  electronBrowser,
  errorMessage,
  gridFromPhotos,
  photoCountLabel,
  settleScannedPhotos,
  type ReadyPhotos,
  type ScannedPhoto,
  type BirdInsight,
  type AnalysisMode,
  needsAnalysis,
  type ExportFormat,
  type FolderBrowser,
  type FolderScan,
  type FolderInspection,
  type ScanAnalysis,
  folderTitle,
  type ScanProgress,
  type PhotoDetails,
  type PhotoDetailsState,
  type PhotoEditSpec,
  type SpeciesList,
  type ThumbnailPayload,
  type TrashPlan,
} from "@/model/browse";
import { localBirdName, setChineseNames } from "@/model/birdNames";
import { regionOption, regionOptions } from "@/model/regionDownloads";
import {
  detectBursts,
  framesBelowBest,
  indexBursts,
  remainingBursts,
  wholeFrameRank,
  type FrameRank,
} from "@/model/bursts";
import { dayCounts, photoDay, type DateRange } from "@/model/dates";
import {
  commitVisibleChange,
  libraryCounts,
  retargetFocus,
  showBurstCovers,
  visibleGrid,
  reviewChanges,
  workspaceSubtitle,
  workspaceTitle,
  type LibraryView,
  type BrowseOptions,
  type SortOrder,
} from "@/model/libraryView";
import { canvasBytes, shareImageName } from "@/model/shareCard";
import { liveFrames } from "@/model/liveVideo";
import type { LivePhotoFiles } from "@/model/liveShare";
import {
  applyShortcut,
  createGrid,
  focusSummary,
  isUndoShortcut,
  rememberReview,
  undoReview,
  UNDO_LIMIT,
  type GridState,
  type Mark,
  type UndoEntry,
} from "@/model/shortcuts";
import { ComparisonView, hideInComparison, retainInComparison, startComparison, visibleInComparison, type Comparison } from "@/components/ComparisonView";
import { ConnectServerDialog } from "@/components/ConnectServerDialog";
import { DateFilter } from "@/components/DateFilter";
import { GettingStarted } from "@/components/GettingStarted";
import { FieldGuideView } from "@/components/FieldGuideView";
import { OrganizeTaxonomyDialog } from "@/components/OrganizeTaxonomyDialog";
import { planTaxonomy, taxonomySortPreferences, type TaxonomySort, type TaxonomyPlan } from "@/model/organizeTaxonomy";
import type { TaxonLevel } from "../../shared/birdTaxonomy";
import { FieldGuideToast, NewBirdsDialog, ReplaceDialog, type GuideToast } from "@/components/FieldGuideDialogs";
import {
  collectable,
  collectRequest,
  FIELD_GUIDE_LIMIT,
  fieldGuide,
  fieldGuideAvailable,
  fieldGuideRequest,
  guideName,
  guideStatus,
  indexGuide,
  insightKey,
  loadFieldGuide,
  newBirds,
  pictureUrl,
  useFieldGuide,
  type NewBird,
} from "@/model/fieldGuide";
import { Inspector } from "@/components/Inspector";
import { PhotoEditor } from "@/components/PhotoEditor";
import { PhotoGrid, type PhotoFileInfo, type ReviewKeyEvent } from "@/components/PhotoGrid";
import { PhotoPreview } from "@/components/PhotoPreview";
import { PhotosAlbumDialog, type PhotosAlbumsState } from "@/components/PhotosAlbumDialog";
import { ScanFilterDialog } from "@/components/ScanFilterDialog";
import { scanFilterLabel, type ScanTimeFilter } from "@/model/scanFilter";
import { SettingsDialog } from "@/components/SettingsDialog";
import { ShareDialog, type ShareFacts, type ShareLive } from "@/components/ShareDialog";
import { ImageExtensionNotice } from "@/components/ImageExtensionNotice";
import { ScanStatus } from "@/components/ScanStatus";
import { Sidebar } from "@/components/Sidebar";
import { SpeciesPicker } from "@/components/SpeciesPicker";
import { TextFieldMenu } from "@/components/TextFieldMenu";
import { Titlebar } from "@/components/Titlebar";
import { WelcomeView } from "@/components/WelcomeView";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { language, plural, t, useLanguage } from "@/lib/i18n";
import { keyLabel } from "@/lib/platform";
import { rememberFolder, settings, updateSettings, useSettings } from "@/lib/settings";
import { cn } from "@/lib/utils";
import { videoPoster } from "@/lib/videoPoster";
import type { ImageExtension, UsageEvent, UsageFeature } from "../../shared/ipc";
import type { PhotosAlbum, PhotosOrganizeRecord } from "../../shared/photosLibrary";

/** Grid densities as the narrowest card each allows, smallest cards first. */
const DENSITIES = [
  { width: 192, label: "Compact", icon: Grid3x3 },
  { width: 232, label: "Comfortable", icon: Grid2x2 },
  { width: 280, label: "Large", icon: Square },
] as const;

type AppProps = {
  browser?: FolderBrowser | null;
};

type PendingTrash = {
  title: string;
  action: string;
  message: string;
  plan: TrashPlan;
};

type PendingOrganize = {
  files: Array<{ path: string; bytes: number; modifiedUnixMs: number; day: string }>;
  folders: number;
  /** Organizing the Photos library adds to date albums instead of moving files. */
  library?: "photos";
};

type AddressState = { status: "loading" | "ready" | "failed"; text: string | null };

function track(event: UsageEvent) {
  if (typeof window !== "undefined") window.still?.track(event);
}

function feature(name: UsageFeature) {
  track({ name: "feature", feature: name });
}

function baseName(path: string): string {
  return path.split(/[/\\]/).pop() ?? path;
}

function folderOf(path: string): string {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return cut > 0 ? path.slice(0, cut) : path;
}

const seconds = (started: number) => (Date.now() - started) / 1000;

/** A quick scan ends before any of its photos are shown, so the grid doesn't flash a few and then all. */
const SHOW_SCAN_AFTER_MS = 300;

export function App({ browser: browserProp }: AppProps) {
  useLanguage();
  const browser = useMemo(() => (browserProp === undefined ? electronBrowser() : browserProp), [browserProp]);
  const browserRef = useRef(browser);
  browserRef.current = browser;
  const preferences = useSettings();
  const [state, setState] = useState(() => createGrid(0));
  const [undoStack, setUndoStack] = useState<UndoEntry[]>([]);
  const [folderPath, setFolderPath] = useState<string | null>(null);
  const [missingExtensions, setMissingExtensions] = useState<ImageExtension[]>([]);
  /** Set while the open folder stands for an album of the Mac's Photos library. */
  const [library, setLibrary] = useState<"photos" | null>(null);
  const libraryRef = useRef(library);
  libraryRef.current = library;
  const inPhotos = library === "photos";
  /** The dates the open folder was scanned by, when its scan was narrowed. The grid holds only those photos. */
  const [scanFilter, setScanFilter] = useState<ScanTimeFilter | null>(null);
  const scanFilterRef = useRef<ScanTimeFilter | null>(null);
  const [scanFilterOpen, setScanFilterOpen] = useState(false);
  const [albumPicker, setAlbumPicker] = useState<PhotosAlbumsState | null>(null);
  const [openingAlbum, setOpeningAlbum] = useState(false);
  const [homeOpen, setHomeOpen] = useState(false);
  const atHome = homeOpen || folderPath === null;
  const [message, setMessage] = useState<string | null>(null);
  const [revealFailure, setRevealFailure] = useState<{ path: string; text: string } | null>(null);
  const revealRequest = useRef(0);
  const [notice, updateNotice] = useState<{ text: string; lifetime: "transient" | "persistent" } | null>(null);
  const setNotice = useCallback((text: string | null, lifetime: "transient" | "persistent" = "persistent") => {
    updateNotice(text === null ? null : { text, lifetime });
  }, []);
  useEffect(() => {
    if (notice?.lifetime !== "transient") return;
    const timeout = window.setTimeout(() => {
      updateNotice(current => current === notice ? null : current);
    }, 4000);
    return () => window.clearTimeout(timeout);
  }, [notice]);
  const [busy, setBusy] = useState(false);
  /** The folder being scanned and how far the scan is, for the status panel. */
  const [scanning, setScanning] = useState<{ path: string; progress: ScanProgress | null } | null>(null);
  /** The grid already shows the photos the scan in flight has finished with. */
  const [showingScan, setShowingScan] = useState(false);
  const showingScanRef = useRef(false);
  /** Stop was pressed, and the scan is ending with the photos it has. */
  const [stoppingScan, setStoppingScan] = useState(false);
  /** Set when the open folder's scan was stopped: the photos it left unread, and how it was analyzing. */
  const [stoppedScan, setStoppedScan] = useState<{ unscanned: number; analysis?: ScanAnalysis } | null>(null);
  const [moving, setMoving] = useState(false);
  const [pendingTrash, setPendingTrash] = useState<PendingTrash | null>(null);
  const [pendingOrganize, setPendingOrganize] = useState<PendingOrganize | null>(null);
  const [taxonomySort, setTaxonomySort] = useState<TaxonomySort | null>(null);
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({});
  const [thumbnailErrors, setThumbnailErrors] = useState<Record<string, string>>({});
  const [previewImage, setPreviewImage] = useState<{ path: string; url?: string; error?: string } | null>(null);
  const [files, setFiles] = useState<Record<string, PhotoFileInfo>>({});
  const [inspected, setInspected] = useState(false);
  const [details, setDetails] = useState<{ path: string; state: PhotoDetailsState } | null>(null);
  const [birds, setBirds] = useState<Record<string, BirdInsight>>({});
  const [identifying, setIdentifying] = useState(false);
  const [identifyProgress, setIdentifyProgress] = useState<{ done: number; total: number } | null>(null);
  const [view, setView] = useState<LibraryView>({ kind: "all" });
  const [search, setSearch] = useState("");
  const sort = preferences.sort;
  const [burstSort, setBurstSort] = useState<SortOrder>("name");
  const activeSort = view.kind === "burst" ? burstSort : sort;
  const { grouping, groupSort, groupDirection, withinSort, withinDirection } = preferences;
  const [density, setDensity] = useState<number>(232);
  const [dateRange, setDateRange] = useState<DateRange | null>(null);
  const [frameRanks, setFrameRanks] = useState<Record<string, FrameRank>>({});
  const [picking, setPicking] = useState(false);
  const [pickProgress, setPickProgress] = useState<{ done: number; total: number } | null>(null);
  const [species, setSpecies] = useState<SpeciesList | null>(null);
  const [speciesError, setSpeciesError] = useState<string | null>(null);
  const [speciesLoading, setSpeciesLoading] = useState(false);
  const speciesRef = useRef<SpeciesList | null>(null);
  const [firstOpen, setFirstOpen] = useState<{ path: string; info: FolderInspection; ticket: number; notice?: string } | null>(null);
  const openIntent = useRef(0);
  const [regionPrompt, setRegionPrompt] = useState<{ folder: string; goal?: AnalysisMode } | null>(null);
  /** The bird models are being offered for download; `goal` continues once they are installed. */
  const [modelsPrompt, setModelsPrompt] = useState<{ goal?: AnalysisMode } | null>(null);
  const [modelsInstalled, setModelsInstalled] = useState(0);
  const [regionBusy, setRegionBusy] = useState(false);
  const [regionError, setRegionError] = useState<string | null>(null);
  const [pickerPath, setPickerPath] = useState<string | null>(null);
  const [savingSpecies, setSavingSpecies] = useState(false);
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [editorPath, setEditorPath] = useState<string | null>(null);
  const [editorSrc, setEditorSrc] = useState<string | undefined>(undefined);
  const [editorSaving, setEditorSaving] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);
  const shareRequest = useRef(0);
  const [sharePath, setSharePath] = useState<string | null>(null);
  const [shareSrc, setShareSrc] = useState<string | undefined>(undefined);
  const [shareFacts, setShareFacts] = useState<ShareFacts>({});
  const [shareLive, setShareLive] = useState<ShareLive | null>(null);
  const [shareBusy, setShareBusy] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [guidePage, setGuidePage] = useState<"tour" | "shortcuts">("tour");
  function openGuide(page: "tour" | "shortcuts") {
    setGuidePage(page);
    setGuideOpen(true);
  }
  const [mobileOpen, setMobileOpen] = useState(false);
  /** The connected phone's name ("" when it did not report one), or null when no phone is connected. */
  const [connectedPhone, setConnectedPhone] = useState<string | null>(null);
  const [connectOpen, setConnectOpen] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [addresses, setAddresses] = useState<Record<string, AddressState>>({});
  const [addressRetry, setAddressRetry] = useState(0);
  /** The field guide's page is showing in place of the library. */
  const [fieldGuideOpen, setFieldGuideOpen] = useState(false);
  const [guideFocus, setGuideFocus] = useState<string | null>(null);
  const [guideError, setGuideError] = useState<string | null>(null);
  const [newBirdsPrompt, setNewBirdsPrompt] = useState<NewBird[] | null>(null);
  const [replacePrompt, setReplacePrompt] = useState<{ path: string; key: string } | null>(null);
  const [collecting, setCollecting] = useState(false);
  const [guideToast, setGuideToast] = useState<GuideToast | null>(null);
  const dismissGuideToast = useCallback(() => setGuideToast(null), []);
  const clearGuideFocus = useCallback(() => setGuideFocus(null), []);
  const guide = useFieldGuide();
  const guideIndex = useMemo(() => indexGuide(guide), [guide]);
  const guideIndexRef = useRef(guideIndex);
  guideIndexRef.current = guideIndex;
  const hasFieldGuide = fieldGuideAvailable();
  useEffect(() => {
    void loadFieldGuide();
  }, []);

  const scannedBursts = useMemo(
    () =>
      detectBursts(
        Object.entries(files).map(([path, file]) => ({
          path,
          name: baseName(path),
          extension: file.extension,
          width: file.width,
          height: file.height,
          capturedAt: file.capturedAt,
          // Photos doesn't report the camera without reading each original, and keeps each item
          // in a folder of its own. Frames of one size and format taken within a second still form a burst.
          camera: file.camera ?? (inPhotos ? "Photos" : undefined),
          folder: inPhotos ? "" : undefined,
          lens: file.lens,
          media: file.media,
        })),
      ),
    [files, inPhotos],
  );
  // Metadata stays cached for Undo, but removed frames must leave counts and covers immediately.
  const bursts = useMemo(() => remainingBursts(scannedBursts, state.paths ?? []), [scannedBursts, state.paths]);
  const rank = useCallback(
    (path: string): FrameRank | null => {
      const bird = birds[path];
      if (bird && bird.qualityScore != null && bird.focusScore != null && bird.exposureScore != null) {
        return {
          basis: "birdQuality",
          score: bird.qualityScore,
          focusScore: bird.focusScore,
          exposureScore: bird.exposureScore,
          subjectSizeScore: bird.subjectSizeScore ?? 0,
        };
      }
      return frameRanks[path] ?? null;
    },
    [birds, frameRanks],
  );
  const favoritePaths = useMemo(() => {
    const kept = new Set<string>();
    state.paths?.forEach((path, index) => {
      if (state.marks[index] === "keep") kept.add(path);
    });
    return kept;
  }, [state.paths, state.marks]);
  const burstIndex = useMemo(() => indexBursts(bursts, rank, (path) => favoritePaths.has(path)), [bursts, rank, favoritePaths]);
  const [previousPositions, setPreviousPositions] = useState<ReadonlyMap<string, number>>();
  const options = useMemo<BrowseOptions>(
    () => ({ search, sort: activeSort, grouping, groupSort, groupDirection, withinSort, withinDirection, previousPositions, files, dateRange, bursts: burstIndex, collapseBursts: preferences.collapseBursts, rank }),
    [search, activeSort, grouping, groupSort, groupDirection, withinSort, withinDirection, previousPositions, files, dateRange, burstIndex, preferences.collapseBursts, rank],
  );
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const onColumnsChange = useCallback((columns: number) => {
    setState((current) => current.columns === columns ? current : { ...current, columns });
  }, []);
  const generation = useRef(0);
  const scanStarted = useRef(0);
  const loaderRef = useRef<((path: string) => Promise<string>) | null>(null);
  const previewLoaderRef = useRef<((path: string) => Promise<string>) | null>(null);
  const saveQueue = useRef<Promise<void>>(Promise.resolve());
  const stamps = useRef(new Map<string, PhotoStamp>());
  const stateRef = useRef(state);
  stateRef.current = state;
  const pendingRef = useRef(pendingTrash);
  pendingRef.current = pendingTrash;
  const birdsRef = useRef(birds);
  birdsRef.current = birds;
  const viewRef = useRef(view);
  viewRef.current = view;
  const folderRef = useRef(folderPath);
  folderRef.current = folderPath;
  const movingRef = useRef(moving);
  movingRef.current = moving;
  const filesRef = useRef(files);
  filesRef.current = files;
  const identifyingRef = useRef(false);
  const stopIdentify = useRef(false);
  const pickingRef = useRef(false);
  const stopPicking = useRef(false);
  const reviewEpoch = useRef(0);
  const canChooseRef = useRef(false);
  const canReloadRef = useRef(false);
  const [dropping, setDropping] = useState(false);

  useEffect(() => {
    const still = typeof window === "undefined" ? undefined : window.still;
    if (!still) return;
    still.setLanguage(language());
  }, []);

  // Offer the quick start once, on the first launch.
  useEffect(() => {
    if (browser && !settings().didOfferTour) {
      openGuide("tour");
      updateSettings({ didOfferTour: true });
    }
  }, [browser]);

  const loadSpecies = useCallback(async () => {
    const load = browserRef.current?.speciesList;
    if (!load) return;
    const ticket = generation.current;
    setSpeciesLoading(true);
    try {
      const list = await load();
      if (ticket !== generation.current) return;
      speciesRef.current = list;
      setSpecies(list);
      setChineseNames(Object.fromEntries(list.species.filter((entry) => entry.chineseName).map((entry) => [entry.code, entry.chineseName!])));
      setSpeciesError(null);
    } catch (error) {
      if (ticket !== generation.current) return;
      speciesRef.current = null;
      setSpecies(null);
      setSpeciesError(errorMessage(error));
    } finally {
      if (ticket === generation.current) setSpeciesLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSpecies();
  }, [browser, loadSpecies]);

  /**
   * Scan `path` and show it. `timeFilter` narrows the scan to some dates and `null` scans
   * everything. Left out, the open folder is scanned again by the dates it was scanned by,
   * so a reload, a saved edit, or organizing doesn't quietly widen what is shown; another
   * folder starts with no filter. The filter in use changes only when a scan finishes.
   */
  const loadFolder = useCallback(async (path: string, keep?: { undo: UndoEntry[]; reveal?: string }, analysis?: ScanAnalysis, notice?: string, timeFilter?: ScanTimeFilter | null) => {
    openIntent.current++;
    setFirstOpen(null);
    setScanFilterOpen(false);
    const current = browserRef.current;
    if (!current) return;
    const filter = timeFilter === undefined ? (folderRef.current === path ? scanFilterRef.current : null) : timeFilter;
    const ticket = generation.current + 1;
    generation.current = ticket;
    setRegionPrompt(null);
    setBusy(true);
    setScanning({ path, progress: null });
    revealRequest.current++;
    setRevealFailure(null);
    setMessage(null);
    const started = Date.now();
    scanStarted.current = started;
    track({ name: "libraryStarted" });
    // Whether the grid already holds this scan's photos, shown before the scan finished.
    let shown = false;
    try {
      const onProgress = (progress: ScanProgress) => {
        if (ticket === generation.current) setScanning((now) => (now ? { ...now, progress } : now));
      };
      const videos = new Set<string>();
      let fromPhotos = false;
      const fetchThumb = (photoPath: string): Promise<ThumbnailPayload> => {
        // Photos keeps a poster frame for each video, so the movie itself isn't fetched for the grid.
        if (!videos.has(photoPath) || fromPhotos) return current.thumbnail(photoPath);
        // Chromium reads the poster frame; the engine never decodes movies.
        return videoPoster(photoPath).then((poster) => {
          if (ticket === generation.current) {
            setFiles((existing) =>
              existing[photoPath]
                ? { ...existing, [photoPath]: { ...existing[photoPath], width: poster.width, height: poster.height, duration: poster.duration } }
                : existing,
            );
          }
          return { jpegBase64: poster.url.slice(poster.url.indexOf(",") + 1), width: poster.width, height: poster.height };
        });
      };
      const fileOf = (photo: ScannedPhoto): PhotoFileInfo => ({ ...photo, media: photo.media ?? "photo" });
      const stampOf = (photo: ScannedPhoto): PhotoStamp => ({
        bytes: photo.bytes,
        modifiedUnixMs: photo.modifiedUnixMs,
        relativePath: photo.relativePath,
        extension: photo.extension,
      });
      const noteVideos = (photos: ScannedPhoto[]) => {
        for (const photo of photos) if (photo.media === "video") videos.add(photo.path);
      };
      /** Put the folder in the window, in place of what it held: all of its photos, or the first ones the scan finished with. */
      const show = (photos: ScannedPhoto[], found: BirdInsight[]) => {
        noteVideos(photos);
        loaderRef.current = createThumbnailLoader(fetchThumb);
        previewLoaderRef.current = current.preview
          ? createThumbnailLoader((photoPath) => (videos.has(photoPath) ? fetchThumb(photoPath) : current.preview!(photoPath)), 1)
          : null;
        setThumbnails({});
        setThumbnailErrors({});
        setPreviewImage(null);
        setInspected(false);
        setDetails(null);
        setFrameRanks({});
        setComparison(null);
        setFiles(Object.fromEntries(photos.map((photo) => [photo.path, fileOf(photo)])));
        birdsRef.current = Object.fromEntries(found.map((bird) => [bird.path, bird]));
        setBirds(birdsRef.current);
        stopIdentify.current = true;
        stopPicking.current = true;
        setIdentifying(false);
        setIdentifyProgress(null);
        setPicking(false);
        setPickProgress(null);
        if (folderRef.current !== path) {
          setView({ kind: "all" });
          setSearch("");
          setDateRange(null);
        }
        setUndoStack(keep?.undo ?? []);
        setPendingTrash(null);
        stamps.current = new Map(photos.map((photo) => [photo.path, stampOf(photo)]));
        const nextGrid = gridFromPhotos(photos, stateRef.current.columns);
        const savedIndex = keep?.reveal ? nextGrid.paths?.indexOf(keep.reveal) ?? -1 : -1;
        if (savedIndex >= 0) {
          nextGrid.focus = savedIndex;
          nextGrid.selected = nextGrid.selected.map((_, index) => index === savedIndex);
          setView({ kind: "all" });
          setSearch("");
          setDateRange(null);
        }
        setState(nextGrid);
        if (folderRef.current !== path) setPreviousPositions(undefined);
        folderRef.current = path;
        setFolderPath(path);
        scanFilterRef.current = filter;
        setScanFilter(filter);
        setHomeOpen(false);
        setFieldGuideOpen(false);
        rememberFolder(path);
      };
      const addPhotos = (ready: ReadyPhotos) => {
        if (!shown) {
          shown = true;
          show(ready.photos, ready.birds);
          libraryRef.current = null;
          setLibrary(null);
          setMissingExtensions([]);
          setStoppedScan(null);
          setNotice(notice ?? null);
          showingScanRef.current = true;
          setShowingScan(true);
          return;
        }
        noteVideos(ready.photos);
        setFiles((existing) => ({ ...existing, ...Object.fromEntries(ready.photos.map((photo) => [photo.path, fileOf(photo)])) }));
        birdsRef.current = { ...birdsRef.current, ...Object.fromEntries(ready.birds.map((bird) => [bird.path, bird])) };
        setBirds(birdsRef.current);
        for (const photo of ready.photos) stamps.current.set(photo.path, stampOf(photo));
        setState((grid) => addScannedPhotos(grid, ready.photos));
      };
      // Photos that arrive before a quick scan would have ended wait here, and are dropped if it does end.
      let held: ReadyPhotos | null = null;
      let holding: number | undefined;
      // A reload after files moved keeps the grid it has until the scan ends; opening a folder shows photos as they are ready.
      const onPhotos = keep ? undefined : (ready: ReadyPhotos) => {
        if (ticket !== generation.current || ready.photos.length === 0) return;
        if (held) {
          held = { photos: held.photos.concat(ready.photos), birds: held.birds.concat(ready.birds) };
          return;
        }
        const wait = shown ? 0 : started + SHOW_SCAN_AFTER_MS - Date.now();
        if (wait <= 0) {
          addPhotos(ready);
          return;
        }
        held = ready;
        holding = window.setTimeout(() => {
          const waited = held;
          held = null;
          if (waited && ticket === generation.current) addPhotos(waited);
        }, wait);
      };
      const unwatch = onPhotos ? current.onScanPhotos?.(onPhotos) : undefined;
      const scan: FolderScan = await (filter
        ? current.scanFolder(path, onProgress, analysis, filter)
        : analysis ? current.scanFolder(path, onProgress, analysis) : current.scanFolder(path, onProgress)
      ).finally(() => {
        unwatch?.();
        held = null;
        window.clearTimeout(holding);
      });
      if (ticket !== generation.current) return;
      setScanning(null);
      showingScanRef.current = false;
      setShowingScan(false);
      fromPhotos = scan.library === "photos";
      if (shown) {
        // The grid already holds most of these. What was done to them meanwhile stays.
        noteVideos(scan.photos);
        setFiles((existing) =>
          Object.fromEntries(
            scan.photos.map((photo) => {
              const file = fileOf(photo);
              const had = existing[photo.path];
              // A video's size and length came from its poster frame, not from the scan.
              return [photo.path, had && file.media === "video" ? { ...file, width: had.width, height: had.height, duration: had.duration } : file];
            }),
          ),
        );
        birdsRef.current = Object.fromEntries((scan.birds ?? []).map((bird) => [bird.path, bird]));
        setBirds(birdsRef.current);
        stamps.current = new Map(scan.photos.map((photo) => [photo.path, stampOf(photo)]));
        setState((grid) => settleScannedPhotos(grid, scan.photos));
      } else {
        show(scan.photos, scan.birds ?? []);
      }
      if (!keep) {
        const messages = notice ? [notice] : [];
        if (scan.analysisSummary) {
          const { mode, analyzed, skipped, failed } = scan.analysisSummary;
          messages.push(plural(analyzed, "Analyzed {count} photo.", "Analyzed {count} photos."),
            t("Skipped {count}.", { count: skipped }), t("Failed {count}.", { count: failed }));
          if (mode !== "identify") {
            messages.push(t("Recommended shots: {best}. Recommended for deletion: {discard}.", {
              best: scan.birds?.filter(bird => bird.recommended).length ?? 0,
              discard: scan.birds?.filter(bird => bird.recommendedDelete).length ?? 0,
            }));
          }
        }
        setNotice(messages.join(" ") || null);
        if (scan.analysisSummary && scan.analysisSummary.mode !== "best") offerNewBirds(scan.photos.map((photo) => photo.path), birdsRef.current);
      }
      libraryRef.current = scan.library ?? null;
      setMissingExtensions(scan.missingImageExtensions ?? []);
      setLibrary(scan.library ?? null);
      setStoppedScan(scan.unscanned ? { unscanned: scan.unscanned, analysis } : null);
      const loader = loaderRef.current!;
      await loadSpecies();
      if (ticket !== generation.current) return;
      if (scan.reviewWarning) setMessage(scan.reviewWarning);
      track({ name: "libraryFinished", outcome: scan.unscanned ? "cancelled" : "completed", count: scan.photos.length, seconds: seconds(started) });
      let thumbnailBytes = 0;
      // A video poster can take a while; the scan finishes on the first photo instead.
      const first = scan.photos.find((item) => !videos.has(item.path)) ?? scan.photos[0];
      if (first && !videos.has(first.path)) {
        try {
          const url = await loader(first.path);
          if (ticket !== generation.current) return;
          thumbnailBytes = url.length;
          // Added to what the grid has loaded meanwhile. Replacing the map here dropped pictures
          // that arrived in the same render, and their cards never asked again.
          setThumbnails((existing) => (existing[first.path] === url ? existing : { ...existing, [first.path]: url }));
        } catch (error) {
          if (ticket !== generation.current) return;
          const text = errorMessage(error);
          setThumbnailErrors((existing) => (existing[first.path] === text ? existing : { ...existing, [first.path]: text }));
        }
      }
      await current.noteStatus?.({
        count: scan.photos.length,
        firstName: first?.relativePath ?? "",
        thumbnailBytes,
      });
      return ticket === generation.current;
    } catch (error) {
      if (ticket !== generation.current) return;
      const text = errorMessage(error);
      // The engine has no folder open for the photos shown so far, so the window lets go of them.
      if (shown) leaveFolder();
      setMessage(text);
      track({ name: "libraryFinished", outcome: "failed", count: 0, seconds: seconds(started) });
      await current.noteStatus?.({ count: 0, firstName: text, thumbnailBytes: 0 });
    } finally {
      if (ticket === generation.current) {
        setBusy(false);
        setScanning(null);
        showingScanRef.current = false;
        setShowingScan(false);
        setStoppingScan(false);
      }
    }
  }, []);

  /** Back to the start page, holding no folder. */
  function leaveFolder() {
    loaderRef.current = null;
    previewLoaderRef.current = null;
    folderRef.current = null;
    setFolderPath(null);
    scanFilterRef.current = null;
    setScanFilter(null);
    setStoppedScan(null);
    libraryRef.current = null;
    setLibrary(null);
    setMissingExtensions([]);
    setState((grid) => createGrid(0, grid.columns));
    setFiles({});
    birdsRef.current = {};
    setBirds({});
    stamps.current = new Map();
    setThumbnails({});
    setThumbnailErrors({});
    setPreviewImage(null);
    setInspected(false);
    setDetails(null);
    setComparison(null);
    setUndoStack([]);
    setNotice(null);
  }

  /**
   * Stop the scan in flight. Once the grid shows its photos, the scan ends with those and the
   * folder stays open on them. Before that, the window stays on what it was showing.
   */
  const cancelScan = useCallback(() => {
    const stop = browserRef.current?.stopScan;
    if (showingScanRef.current && stop) {
      setStoppingScan(true);
      // The pressed button is on its way out; the keyboard goes back to the photos.
      document.querySelector<HTMLElement>('[role="grid"]')?.focus({ preventScroll: true });
      void stop().catch(() => undefined);
      return;
    }
    generation.current += 1;
    setBusy(false);
    setScanning(null);
    showingScanRef.current = false;
    setShowingScan(false);
    track({ name: "libraryFinished", outcome: "cancelled", count: 0, seconds: seconds(scanStarted.current) });
    void browserRef.current?.cancelScan?.().catch(() => undefined);
  }, []);

  useEffect(() => {
    const current = browserRef.current;
    if (!current) return;
    let cancelled = false;
    const intent = openIntent.current;
    current
      .startupFolder()
      .then((path) => {
        if (!cancelled && intent === openIntent.current && path) return loadFolder(path);
        return undefined;
      })
      .catch((error: unknown) => {
        if (!cancelled) setMessage(errorMessage(error));
      });
    return () => {
      cancelled = true;
    };
  }, [browser, loadFolder]);

  useEffect(() => {
    setState((current) => retargetFocus(current, view, birds, options));
  }, [view, birds, options]);

  // Photos that left the library leave the comparison too.
  useEffect(() => {
    setComparison((current) => (current ? retainInComparison(current, new Set(state.paths ?? [])) : current));
  }, [state.paths]);

  const focusPath = state.paths?.[state.focus];
  useEffect(() => {
    revealRequest.current++;
    setRevealFailure(null);
  }, [focusPath]);
  const revealAlert = revealFailure?.path === focusPath ? revealFailure?.text : undefined;
  const focusVideo = focusPath ? files[focusPath]?.media === "video" : false;
  const detailsOpen = state.preview || inspected;
  const previewPath = detailsOpen ? focusPath : undefined;
  useEffect(() => {
    if (!previewPath) return;
    const loader = previewLoaderRef.current;
    if (!loader) return;
    const ticket = generation.current;
    const path = previewPath;
    let cancelled = false;
    setPreviewImage({ path });
    loader(path).then(
      (url) => {
        if (cancelled || ticket !== generation.current) return;
        setPreviewImage({ path, url });
      },
      (error: unknown) => {
        if (cancelled || ticket !== generation.current) return;
        setPreviewImage({ path, error: errorMessage(error) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [state.preview, inspected, previewPath]);

  useEffect(() => {
    if (!detailsOpen || !focusPath) return;
    if (focusVideo) {
      setDetails({ path: focusPath, state: { status: "unavailable" } });
      return;
    }
    const load = browserRef.current?.photoDetails;
    if (!load) {
      setDetails({ path: focusPath, state: { status: "unavailable" } });
      return;
    }
    let cancelled = false;
    const path = focusPath;
    const ticket = generation.current;
    setDetails({ path, state: { status: "loading" } });
    load(path).then(
      (info) => {
        if (!cancelled && ticket === generation.current) setDetails({ path, state: { status: "ready", info } });
      },
      (error: unknown) => {
        if (!cancelled && ticket === generation.current) {
          const message = error instanceof Error ? error.message : typeof error === "string" ? error : t("Please reopen the photo to try again.");
          setDetails({ path, state: { status: "error", message } });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [detailsOpen, focusPath, focusVideo, browser]);

  // The capture address, looked up once per place and language.
  const focusDetails = details && details.path === focusPath && details.state.status === "ready" ? details.state.info : undefined;
  const focusLatitude = focusDetails?.latitude ?? (focusPath ? files[focusPath]?.latitude : null) ?? null;
  const focusLongitude = focusDetails?.longitude ?? (focusPath ? files[focusPath]?.longitude : null) ?? null;
  const addressKey = focusLatitude != null && focusLongitude != null ? `${focusLatitude.toFixed(4)},${focusLongitude.toFixed(4)},${language()}` : null;
  useEffect(() => {
    if (import.meta.env.VITE_STILL_DISABLE_AUTOMATIC_MAPS === "1") return;
    if (!detailsOpen || !addressKey || focusLatitude == null || focusLongitude == null) return;
    const lookup = typeof window === "undefined" ? undefined : window.still?.lookupAddress;
    if (!lookup) return;
    const existing = addresses[addressKey];
    if (existing && existing.status !== "failed") return;
    if (existing?.status === "failed" && addressRetry === 0) return;
    let cancelled = false;
    setAddresses((current) => ({ ...current, [addressKey]: { status: "loading", text: null } }));
    lookup(focusLatitude, focusLongitude, language()).then(
      (text) => !cancelled && setAddresses((current) => ({ ...current, [addressKey]: { status: "ready", text } })),
      () => !cancelled && setAddresses((current) => ({ ...current, [addressKey]: { status: "failed", text: null } })),
    );
    return () => {
      cancelled = true;
    };
  }, [detailsOpen, addressKey, addressRetry]); // addresses omitted: the lookup writes it.

  const onNeedThumbnail = useCallback((path: string) => {
    const loader = loaderRef.current;
    if (!loader) return;
    const ticket = generation.current;
    loader(path).then(
      (url) => {
        if (ticket !== generation.current) return;
        setThumbnails((current) => (current[path] === url ? current : { ...current, [path]: url }));
      },
      (error: unknown) => {
        if (ticket !== generation.current) return;
        const text = errorMessage(error);
        setThumbnailErrors((current) => (current[path] === text ? current : { ...current, [path]: text }));
      },
    );
  }, []);

  useEffect(() => {
    if (!PHONE_SHARING_AVAILABLE) return;
    const still = typeof window === "undefined" ? undefined : window.still;
    if (typeof still?.mobile !== "function") return;
    let active = true;
    const poll = () => void still.mobile("status").then(
      (state) => { if (active) setConnectedPhone(state?.paired && state.device ? state.device.name ?? "" : null); },
      () => {},
    );
    poll();
    const timer = setInterval(poll, 3000);
    return () => { active = false; clearInterval(timer); };
  }, [folderPath]);

  useEffect(() => window.still?.onReviewChanged?.((review) => {
    reviewEpoch.current += 1;
    setState((current) => {
      const index = current.paths?.indexOf(review.path) ?? -1;
      if (index < 0) return current;
      const ratings = current.ratings.slice(), marks = current.marks.slice();
      ratings[index] = review.rating;
      marks[index] = review.mark;
      return { ...current, ratings, marks };
    });
    // An old undo entry must not overwrite a phone's newer decision.
    if (review.source !== "desktop") setUndoStack(stack => stack.filter(entry => entry.kind !== "review" || entry.path !== review.path));
  }), []);

  function enqueueSave(path: string, rating: number, mark: Mark, previous?: { rating: number; mark: Mark }) {
    const save = browserRef.current?.saveReview;
    if (!save) return;
    saveQueue.current = saveQueue.current.then(async () => {
      try {
        await save(path, rating, mark);
        setMessage((current) => (current?.startsWith(t("Couldn't save this review")) ? null : current));
      } catch (error) {
        setMessage(`${t("Couldn't save this review")}: ${errorMessage(error)}`);
        if (!previous) return;
        reviewEpoch.current += 1;
        setState((current) => {
          const index = current.paths?.indexOf(path) ?? -1;
          if (index < 0) return current;
          if (current.ratings[index] !== rating || current.marks[index] !== mark) return current;
          const ratings = current.ratings.slice();
          const marks = current.marks.slice();
          ratings[index] = previous.rating;
          marks[index] = previous.mark;
          return { ...current, ratings, marks };
        });
        setUndoStack((stack) => {
          const top = stack[stack.length - 1];
          if (
            !top ||
            top.kind !== "review" ||
            top.path !== path ||
            top.rating !== previous.rating ||
            top.mark !== previous.mark
          ) {
            return stack;
          }
          return stack.slice(0, -1);
        });
      }
    });
  }

  function pushUndo(entry: UndoEntry) {
    setUndoStack((stack) => {
      const next = [...stack, entry];
      return next.length > UNDO_LIMIT ? next.slice(next.length - UNDO_LIMIT) : next;
    });
  }

  function undoReviewChange() {
    const undone = undoReview(state, undoStack);
    if (!undone) return false;
    setUndoStack(undone.stack);
    if (undone.state !== state) setState(retargetFocus(undone.state, viewRef.current, birdsRef.current, optionsRef.current));
    if (undone.entry.kind === "review" && undone.entry.path) {
      const index = state.paths?.indexOf(undone.entry.path) ?? -1;
      const previous =
        index >= 0 ? { rating: state.ratings[index] ?? 0, mark: state.marks[index] ?? "none" } : undefined;
      enqueueSave(undone.entry.path, undone.entry.rating, undone.entry.mark, previous);
    }
    return true;
  }

  function undoMarks(entry: Extract<UndoEntry, { kind: "marks" }>) {
    setUndoStack((stack) => stack.filter((item) => item !== entry));
    const current = stateRef.current;
    const marks = current.marks.slice();
    const indices = new Map(current.paths?.map((path, index) => [path, index]));
    let cleared = 0;
    for (const change of entry.changes) {
      const index = indices.get(change.path);
      if (index === undefined || marks[index] !== "trash") continue;
      const rating = current.ratings[index] ?? 0;
      marks[index] = change.mark;
      enqueueSave(change.path, rating, change.mark, { rating, mark: "trash" });
      cleared += 1;
    }
    setState(retargetFocus({ ...current, marks }, viewRef.current, birdsRef.current, optionsRef.current));
    setNotice(plural(cleared, "Cleared {count} Trash mark.", "Cleared {count} Trash marks."), "transient");
  }

  async function undoOrganize(entry: Extract<UndoEntry, { kind: "organize" }>) {
    const restore = browserRef.current?.restoreOrganize;
    const folder = folderRef.current;
    if (!restore || !folder) return;
    setMoving(true);
    try {
      if (entry.record) {
        await restore(entry.moved, entry.createdFolders, entry.record);
        setUndoStack((stack) => stack.filter((item) => item !== entry));
        setNotice(
          entry.albums === "taxonomy"
            ? plural(entry.moved.length, "Took {count} item out of its taxonomy album in Photos.", "Took {count} items out of their taxonomy albums in Photos.")
            : plural(entry.moved.length, "Took {count} item out of its date album in Photos.", "Took {count} items out of their date albums in Photos."),
          "transient",
        );
        return;
      }
      const result = await restore(entry.moved, entry.createdFolders);
      const restored = new Set(result.moved.map((move) => move.to));
      const left = entry.moved.filter((move) => !restored.has(move.to));
      const stack = undoStack.filter((item) => item !== entry);
      await loadFolder(folder, { undo: left.length > 0 ? [...stack, { ...entry, moved: left }] : stack });
      setNotice(plural(result.moved.length, "Moved {count} file back to its original folder.", "Moved {count} files back to their original folders."), "transient");
      setMessage(result.failures.length > 0 ? result.failures.join("\n\n") : null);
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setMoving(false);
    }
  }

  async function undoTrashMove(entry: Extract<UndoEntry, { kind: "trash" }>) {
    const restore = browserRef.current?.restoreTrash;
    if (!restore) {
      setMessage(t("Open the Still Bird window to restore these files."));
      return;
    }
    setMoving(true);
    setMessage(null);
    try {
      const result = await restore(entry.files.map((file) => ({ path: file.path, trashPath: file.trashPath })));
      const restored = new Set(result.restored);
      const back = entry.files.filter((file) => restored.has(file.path));
      const left = entry.files.filter((file) => !restored.has(file.path));
      if (back.length > 0) {
        const photos = back.map((file) => ({
          name: file.relativePath,
          relativePath: file.relativePath,
          path: file.path,
          bytes: file.bytes,
          modifiedUnixMs: file.modifiedUnixMs,
          extension: file.extension,
          rating: file.rating,
          mark: "none" as const,
        }));
        for (const photo of photos) {
          stamps.current.set(photo.path, {
            bytes: photo.bytes,
            modifiedUnixMs: photo.modifiedUnixMs,
            relativePath: photo.relativePath,
            extension: photo.extension,
          });
        }
        setFiles((current) => {
          const next = { ...current };
          for (const photo of photos) {
            next[photo.path] = {
              ...current[photo.path],
              bytes: photo.bytes,
              modifiedUnixMs: photo.modifiedUnixMs,
              extension: photo.extension,
            };
          }
          return next;
        });
        setState((current) => retargetFocus(insertPhotos(current, photos), viewRef.current, birdsRef.current, optionsRef.current));
        setNotice(plural(back.length, "Restored {count} photo to the original folder.", "Restored {count} photos to the original folder."), "transient");
      }
      setUndoStack((stack) => {
        const without = stack.filter((item) => item !== entry);
        return left.length === 0 ? without : rememberTrash(without, left);
      });
      setMessage(result.failures.length > 0 ? result.failures.join("\n\n") : null);
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setMoving(false);
    }
  }

  function undo() {
    if (atHome) return false;
    if (pendingRef.current || moving) return false;
    const top = undoStack[undoStack.length - 1];
    if (!top) return false;
    if (top.kind === "trash") {
      void undoTrashMove(top);
      return true;
    }
    if (top.kind === "reviews") {
      const current = stateRef.current;
      const ratings = current.ratings.slice();
      const marks = current.marks.slice();
      const indices = new Map(current.paths?.map((path, index) => [path, index]));
      for (const change of top.changes) {
        const index = indices.get(change.path);
        if (index === undefined) continue;
        ratings[index] = change.rating;
        marks[index] = change.mark;
        enqueueSave(change.path, change.rating, change.mark, { rating: current.ratings[index], mark: current.marks[index] });
      }
      setUndoStack(stack => stack.slice(0, -1));
      setState(retargetFocus({ ...current, ratings, marks }, viewRef.current, birdsRef.current, optionsRef.current));
      return true;
    }
    if (top.kind === "marks") {
      undoMarks(top);
      return true;
    }
    if (top.kind === "organize") {
      void undoOrganize(top);
      return true;
    }
    return undoReviewChange();
  }

  function selectPhoto(index: number) {
    setInspected(true);
    setState((current) => {
      const visible = visibleGrid(current, viewRef.current, birdsRef.current, optionsRef.current);
      const path = visible.paths?.[index];
      if (!path) return current;
      const libraryIndex = current.paths?.indexOf(path) ?? -1;
      if (libraryIndex < 0 || libraryIndex === current.focus) return current;
      return { ...current, focus: libraryIndex };
    });
  }

  function reviewPath(path: string, next: { rating?: number; mark?: Mark }) {
    if (pendingRef.current || movingRef.current) return;
    const current = stateRef.current;
    const libraryIndex = current.paths?.indexOf(path) ?? -1;
    if (libraryIndex < 0) return;
    const before = {
      rating: current.ratings[libraryIndex] ?? 0,
      mark: current.marks[libraryIndex] ?? "none",
    };
    const rating = next.rating ?? before.rating;
    const mark = next.mark ?? before.mark;
    if (before.rating === rating && before.mark === mark) {
      if (current.focus !== libraryIndex) setState({ ...current, focus: libraryIndex });
      return;
    }
    const ratings = current.ratings.slice();
    const marks = current.marks.slice();
    ratings[libraryIndex] = rating;
    marks[libraryIndex] = mark;
    if (rating !== before.rating) feature("rating");
    if (mark === "keep" && before.mark !== "keep") feature("favorite");
    setUndoStack((stack) => rememberReview(stack, { ...current, focus: libraryIndex }));
    enqueueSave(path, rating, mark, before);
    setState(retargetFocus({ ...current, ratings, marks, focus: libraryIndex }, viewRef.current, birdsRef.current, optionsRef.current));
  }

  function reviewAt(visibleIndex: number, next: { rating?: number; mark?: Mark }) {
    const visibleNow = visibleGrid(stateRef.current, viewRef.current, birdsRef.current, optionsRef.current);
    const path = visibleNow.paths?.[visibleIndex];
    if (path) reviewPath(path, next);
  }

  function selectPaths(paths: string[], focusPath: string, additive: boolean) {
    const range = new Set(paths);
    setState((current) => {
      const focus = current.paths?.indexOf(focusPath) ?? -1;
      if (!current.paths || focus < 0) return current;
      const selected = current.paths.map((path, index) => range.has(path) || (additive && current.selected[index]));
      return { ...current, selected, focus };
    });
  }

  function toggleSelected(visibleIndex: number) {
    setState((current) => {
      const visibleNow = visibleGrid(current, viewRef.current, birdsRef.current, optionsRef.current);
      const path = visibleNow.paths?.[visibleIndex];
      if (!path) return current;
      const libraryIndex = current.paths?.indexOf(path) ?? -1;
      if (libraryIndex < 0) return current;
      const selected = current.selected.slice();
      selected[libraryIndex] = !selected[libraryIndex];
      return { ...current, selected, focus: libraryIndex };
    });
  }

  function chooseView(next: LibraryView) {
    setHomeOpen(false);
    setFieldGuideOpen(false);
    if (next.kind === "species") feature("birdAlbums");
    if (next.kind === "day") feature("dateAlbums");
    if (next.kind === "rating") feature("ratingAlbums");
    if (next.kind === "burst") setBurstSort("name");
    setView(next);
    setState((current) => retargetFocus(current, next, birdsRef.current, optionsRef.current));
  }

  function onReviewKey(event: ReviewKeyEvent) {
    if (pendingRef.current) {
      if (event.key === "Escape") {
        event.preventDefault();
        setPendingTrash(null);
      }
      return;
    }
    if (isUndoShortcut(event)) {
      if (!undo()) return;
      event.preventDefault();
      return;
    }
    const current = stateRef.current;
    const viewNow = viewRef.current;
    const visible = visibleGrid(current, viewNow, birdsRef.current, optionsRef.current);
    const nextVisible = applyShortcut(visible, event);
    if (nextVisible === visible) return;
    event.preventDefault();
    const next = commitVisibleChange(current, nextVisible, viewNow, birdsRef.current, optionsRef.current);
    setState(next);
    if (nextVisible.ratings === visible.ratings && nextVisible.marks === visible.marks) return;
    const changes = reviewChanges(current, next);
    if (changes.length === 0) return;
    if (changes.length === 1) {
      setUndoStack(stack => rememberReview(stack, { ...current, focus: changes[0].index }));
    } else {
      pushUndo({ kind: "reviews", changes });
    }
    if (nextVisible.ratings !== visible.ratings) feature("rating");
    if (changes.some(({ index }) => next.marks[index] === "keep" && current.marks[index] !== "keep")) feature("favorite");
    for (const change of changes) {
      enqueueSave(change.path, next.ratings[change.index], next.marks[change.index], change);
    }
  }

  async function requestTrash() {
    const current = browserRef.current;
    if (!current?.planTrash || moving || pendingRef.current) return;
    setMoving(true);
    setMessage(null);
    setNotice(null);
    const epoch = reviewEpoch.current;
    const files = trashCandidates(stateRef.current, stamps.current);
    try {
      await saveQueue.current;
      if (epoch !== reviewEpoch.current) {
        setMessage(t("Couldn't save the Trash mark, so nothing was moved."));
        return;
      }
      if (files.length === 0) {
        setMessage(t("Mark a photo for Trash before moving it."));
        return;
      }
      const plan = await current.planTrash(files);
      const copy = trashConfirmation(plan);
      if (!copy) {
        setMessage(t("Mark a photo for Trash before moving it."));
        return;
      }
      setPendingTrash({ ...copy, plan });
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setMoving(false);
    }
  }

  async function confirmTrash() {
    const pending = pendingTrash;
    const commit = browserRef.current?.commitTrash;
    if (!pending || !commit) return;
    setMoving(true);
    setMessage(null);
    setNotice(null);
    try {
      const files = [
        ...pending.plan.local.map((file) => ({ ...file, permanent: false })),
        ...pending.plan.permanent.map((file) => ({ ...file, permanent: true })),
      ];
      const result = await commit(files);
      if (result.cancelled) {
        setNotice(trashResultMessage(result, pending.plan.trashLabel), "transient");
        setPendingTrash(null);
        return;
      }
      feature("trash");
      const removedPaths = [...result.moved.map((file) => file.path), ...result.deleted, ...result.missing];
      const snapshot = removePhotos(stateRef.current, removedPaths);
      setState(retargetFocus(snapshot.state, viewRef.current, birdsRef.current, optionsRef.current));
      const restorable = result.moved.flatMap((file) => {
        if (!file.trashPath) return [];
        const removed = snapshot.removed.find((photo) => photo.path === file.path);
        const stamp = stamps.current.get(file.path);
        if (!removed || !stamp) return [];
        return [
          {
            path: file.path,
            trashPath: file.trashPath,
            relativePath: removed.relativePath,
            bytes: stamp.bytes,
            modifiedUnixMs: stamp.modifiedUnixMs,
            extension: stamp.extension,
            rating: removed.rating,
          },
        ];
      });
      if (restorable.length > 0) setUndoStack((stack) => rememberTrash(stack, restorable));
      if (result.library === "photos") setUndoStack((stack) => forgetRemoved(stack, removedPaths));
      setNotice(trashResultMessage(result, pending.plan.trashLabel));
      setMessage(result.failures.length > 0 ? result.failures.join("\n\n") : null);
      setPendingTrash(null);
    } catch (error) {
      setMessage(errorMessage(error));
      setPendingTrash(null);
    } finally {
      setMoving(false);
    }
  }

  /**
   * After identification, offer the species the field guide lacks. Only the photos this pass
   * looked at count, so a species the person passed over isn't offered again on every run.
   */
  function offerNewBirds(paths: readonly string[], results: Readonly<Record<string, BirdInsight>>) {
    if (!fieldGuideAvailable() || !settings().fieldGuidePrompt) return;
    const found = newBirds(paths, results, guideIndexRef.current);
    if (found.length === 0) return;
    // Every photo of a new species is offered, not only the ones just identified.
    const all = newBirds(stateRef.current.paths ?? paths, results, guideIndexRef.current);
    const keys = new Set(found.map((bird) => bird.key));
    setNewBirdsPrompt(all.filter((bird) => keys.has(bird.key)));
  }

  /** Copy photos into the field guide. Answers how many species the guide gained. */
  async function collectPhotos(items: Array<{ path: string; replace?: string }>): Promise<{ added: number; gained: string[] } | null> {
    const before = new Set(guideIndexRef.current.species.keys());
    const requests = [];
    for (const item of items) {
      const insight = birdsRef.current[item.path];
      if (!collectable(insight)) continue;
      const file = filesRef.current[item.path];
      requests.push(collectRequest({
        path: item.path,
        insight,
        picture: await loadPreviewUrl(item.path),
        capturedAt: file?.capturedAt,
        width: file?.width,
        height: file?.height,
        camera: file?.camera,
        replace: item.replace,
      }));
    }
    if (requests.length === 0) return null;
    const next = await fieldGuideRequest({ action: "add", photos: requests });
    if (!next) return null;
    return { added: requests.length, gained: next.species.map((species) => species.key).filter((key) => !before.has(key)) };
  }

  /** Celebrate what joined the guide, with a way to it. */
  function celebrate(key: string, replaced = false) {
    const index = indexGuide(fieldGuide());
    const species = index.species.get(key);
    if (!species) return;
    const number = index.number.get(key) ?? 0;
    const first = species.photos.length === 1 && !replaced;
    setGuideToast({
      id: Date.now(),
      key,
      picture: pictureUrl(species.photos[species.photos.length - 1].previewPath),
      title: first ? t("New species collected: {name}", { name: guideName(species) }) : replaced ? t("Replaced a photo of {name}", { name: guideName(species) }) : t("Added to {name}", { name: guideName(species) }),
      detail: first
        ? t("No. {number} in your field guide", { number })
        : t("{count} of 3 photos", { count: species.photos.length }),
    });
  }

  /** Add one photo to the field guide; a species that is full asks which photo to replace. */
  async function addToGuide(path: string | undefined) {
    const insight = path ? birdsRef.current[path] : undefined;
    if (!path || !collectable(insight) || collecting) return;
    const key = insightKey(insight);
    const index = guideIndexRef.current;
    if (index.sources.has(path)) {
      openFieldGuide(key);
      return;
    }
    if ((index.species.get(key)?.photos.length ?? 0) >= FIELD_GUIDE_LIMIT) {
      onNeedThumbnail(path);
      setReplacePrompt({ path, key });
      return;
    }
    setCollecting(true);
    try {
      await collectPhotos([{ path }]);
      setMessage(null);
      celebrate(key);
    } catch (error) {
      setMessage(t(errorMessage(error)));
    } finally {
      setCollecting(false);
    }
  }

  async function replaceInGuide(photo: string) {
    const pending = replacePrompt;
    if (!pending) return;
    setCollecting(true);
    try {
      await collectPhotos([{ path: pending.path, replace: photo }]);
      setReplacePrompt(null);
      setMessage(null);
      celebrate(pending.key, true);
    } catch (error) {
      setMessage(t(errorMessage(error)));
    } finally {
      setCollecting(false);
    }
  }

  async function collectNewBirds(paths: string[]) {
    setCollecting(true);
    try {
      const result = await collectPhotos(paths.map((path) => ({ path })));
      setNewBirdsPrompt(null);
      setMessage(null);
      if (result) {
        const first = result.gained[0];
        const index = indexGuide(fieldGuide());
        const cover = first ? index.species.get(first)?.photos[0].previewPath : undefined;
        if (result.gained.length === 1 && first) celebrate(first);
        else setGuideToast({
          id: Date.now(),
          title: plural(result.gained.length, "{count} new species collected", "{count} new species collected"),
          detail: plural(index.species.size, "Your field guide now has {count} species", "Your field guide now has {count} species"),
          picture: cover ? pictureUrl(cover) : undefined,
        });
      }
    } catch (error) {
      setMessage(t(errorMessage(error)));
    } finally {
      setCollecting(false);
    }
  }

  function openFieldGuide(key?: string) {
    setGuideError(null);
    setGuideFocus(key ?? null);
    setInspected(false);
    setState((current) => (current.preview ? { ...current, preview: false } : current));
    setFieldGuideOpen(true);
  }

  function stopIdentifying() {
    if (identifyingRef.current) stopIdentify.current = true;
  }

  /** Run only the requested analysis, retaining completed work from other modes. */
  async function runSmartRecognition(goal: AnalysisMode) {
    if (identifyingRef.current) {
      stopIdentify.current = true;
      return;
    }
    const current = browserRef.current;
    const identify = current?.identifyPhoto;
    const paths = stateRef.current.paths;
    if (!current || !identify || !paths) return;
    if (paths.length === 0) {
      setNotice(t("No photos in this folder."));
      return;
    }
    const folder = folderRef.current;
    // The installer does not carry the bird models. Offer them before asking for anything else.
    const models = await window.still?.birdModels?.("status").catch(() => null);
    if (folderRef.current !== folder) return;
    if (models && !models.installed) {
      setModelsPrompt({ goal });
      return;
    }
    const region = speciesRef.current;
    if (goal !== "best" && current.setRegion && (!region || region.confirmed === false || !region.regions.some((choice) => choice.id === region.regionId))) {
      if (folder) setRegionPrompt({ folder, goal });
      return;
    }
    const ticket = generation.current;
    const context = folder ? { folder, region: goal === "best" ? undefined : region?.regionId } : undefined;
    try {
      const status = await current.birdStatus?.(goal);
      if (ticket !== generation.current) return;
      if (status && !status.ready) {
        setMessage(status.detail);
        return;
      }
    } catch (error) {
      setMessage(errorMessage(error));
      return;
    }
    function finishAnalysis(message: string, results: Record<string, BirdInsight>, stopped = false) {
      if (goal !== "identify") {
        const paths = stateRef.current.paths ?? [];
        const best = paths.filter(path => results[path]?.recommended).length;
        const discard = paths.filter(path => results[path]?.recommendedDelete).length;
        message += ` ${t("Recommended shots: {best}. Recommended for deletion: {discard}.", { best, discard })}`;
        if (!stopped && best > 0) chooseView({ kind: "best" });
        else if (!stopped && discard > 0) chooseView({ kind: "recommendedDelete" });
      }
      setNotice(message);
    }
    const pending = paths.filter((path) => needsAnalysis(birdsRef.current[path], goal) && filesRef.current[path]?.media !== "video");
    if (pending.length === 0) {
      finishAnalysis(t("Every photo in this folder already has the selected analysis."), birdsRef.current);
      // Asking again is a fine moment to offer the species still missing from the field guide.
      if (goal !== "best") offerNewBirds(paths, birdsRef.current);
      return;
    }
    identifyingRef.current = true;
    stopIdentify.current = false;
    setIdentifying(true);
    setIdentifyProgress({ done: 0, total: pending.length });
    setMessage(null);
    const started = Date.now();
    track({ name: "identificationStarted" });
    let local = { ...birdsRef.current };
    let done = 0;
    let failed = 0;
    try {
      for (const path of pending) {
        if (stopIdentify.current || ticket !== generation.current) break;
        setNotice(t("Analyzing {done} of {total}", { done: done + 1, total: pending.length }));
        setIdentifyProgress({ done, total: pending.length });
        try {
          const insight = await identify(path, goal, context);
          if (ticket !== generation.current) return;
          local = { ...local, [path]: insight };
          birdsRef.current = local;
          setBirds(local);
          done += 1;
          setIdentifyProgress({ done, total: pending.length });
        } catch (error) {
          failed += 1;
          if (ticket !== generation.current) return;
          setMessage(errorMessage(error));
        }
      }
    } finally {
      identifyingRef.current = false;
      track({
        name: "identificationFinished",
        outcome: stopIdentify.current ? "cancelled" : "completed",
        succeeded: done,
        failed,
        seconds: seconds(started),
      });
      if (ticket === generation.current) {
        setIdentifying(false);
        setIdentifyProgress(null);
        const stopped = stopIdentify.current ? `${t("Stopped.")} ` : "";
        const skipped = failed > 0 ? ` ${t("Skipped {count}.", { count: failed })}` : "";
        const analyzed = goal === "identify"
          ? plural(done, "Identified {count} photo.", "Identified {count} photos.")
          : plural(done, "Analyzed {count} photo.", "Analyzed {count} photos.");
        finishAnalysis(`${stopped}${analyzed}${skipped}`, local, stopIdentify.current);
        if (goal !== "best") offerNewBirds(pending, local);
      }
    }
  }

  /**
   * Compare every burst frame: score unchecked frames first when the detector
   * is installed, then measure whole-frame sharpness and exposure for frames
   * that still have no bird score.
   */
  async function pickBestFrames() {
    if (pickingRef.current) {
      stopPicking.current = true;
      return;
    }
    const current = browserRef.current;
    if (!current || bursts.length === 0) return;
    const ticket = generation.current;
    const context = folderRef.current ? { folder: folderRef.current } : undefined;
    const frames = bursts.flatMap((burst) => burst.frames);
    let canIdentify = Boolean(current.identifyPhoto);
    if (canIdentify) {
      try {
        const status = await current.birdStatus?.("best");
        canIdentify = !status || status.ready;
      } catch {
        canIdentify = false;
      }
    }
    if (ticket !== generation.current) return;
    pickingRef.current = true;
    stopPicking.current = false;
    setPicking(true);
    setPickProgress({ done: 0, total: frames.length });
    setMessage(null);
    const started = Date.now();
    track({ name: "checksStarted" });
    let done = 0;
    let localBirds = { ...birdsRef.current };
    const measured: Record<string, FrameRank> = {};
    try {
      for (const path of frames) {
        if (stopPicking.current || ticket !== generation.current) break;
        try {
          if (canIdentify && needsAnalysis(localBirds[path], "best") && current.identifyPhoto) {
            const insight = await current.identifyPhoto(path, "best", context);
            if (ticket !== generation.current) return;
            localBirds = { ...localBirds, [path]: insight };
            birdsRef.current = localBirds;
            setBirds(localBirds);
          }
          const bird = localBirds[path];
          if ((!bird || bird.qualityScore == null) && !frameRanks[path] && current.measurePhoto) {
            const quality = await current.measurePhoto(path);
            if (ticket !== generation.current) return;
            measured[path] = wholeFrameRank(quality.focusScore, quality.exposureScore);
            setFrameRanks((existing) => ({ ...existing, [path]: measured[path] }));
          }
        } catch (error) {
          if (ticket !== generation.current) return;
          setMessage(errorMessage(error));
        }
        done += 1;
        setPickProgress({ done, total: frames.length });
      }
    } finally {
      pickingRef.current = false;
      track({ name: "checksFinished", outcome: stopPicking.current ? "cancelled" : "completed", count: done, seconds: seconds(started) });
      if (ticket === generation.current) {
        setPicking(false);
        setPickProgress(null);
        const stopped = stopPicking.current ? `${t("Stopped.")} ` : "";
        setNotice(`${stopped}${plural(bursts.length, "Compared the frames of {count} burst.", "Compared the frames of {count} bursts.")} ${t("Each burst's cover now shows its best frame.")}`);
      }
    }
  }

  function markIndicesForTrash(current: GridState, targets: number[]) {
    const marks = current.marks.slice();
    const changes = targets.map(index => {
      const path = current.paths![index];
      const mark = current.marks[index] ?? "none";
      const rating = current.ratings[index] ?? 0;
      marks[index] = "trash";
      enqueueSave(path, rating, "trash", { mark, rating });
      return { path, mark };
    });
    pushUndo({ kind: "marks", changes });
    setState(retargetFocus({ ...current, marks }, viewRef.current, birdsRef.current, optionsRef.current));
  }

  function markRecommendedForTrash() {
    const current = stateRef.current;
    const targets = recommendedTrashIndices(current, birdsRef.current);
    if (!targets.length) {
      setNotice(t("No suggested photos need marking. Favorites, rated photos, and existing Trash marks are skipped."));
      return;
    }
    markIndicesForTrash(current, targets);
    setNotice(plural(targets.length, "Marked {count} photo for Trash.", "Marked {count} photos for Trash."));
  }

  function markOthersForTrash() {
    const current = stateRef.current;
    const indices = new Map(current.paths?.map((path, index) => [path, index]));
    const targets = framesBelowBest(burstIndex, rank, path => !canBulkMarkForTrash(current, indices.get(path) ?? -1));
    if (targets.length === 0) {
      setNotice(t("No measured frames below a best frame need marking. Pick best frames first, or every frame is protected."));
      return;
    }
    markIndicesForTrash(current, targets.map(path => indices.get(path)!));
    setNotice(
      `${plural(targets.length, "Marked {count} frame for Trash.", "Marked {count} frames for Trash.")} ${t("Best frames, favorites, and rated photos stay unmarked. Undo clears just these marks; nothing moves until you confirm Move to Trash.")}`,
    );
  }

  async function openFolder(path: string, notice?: string, timeFilter?: ScanTimeFilter | null) {
    const ticket = ++openIntent.current;
    const inspect = browserRef.current?.inspectFolder;
    if (inspect) {
      // A library error still allows the normal read-only scan and its warning.
      const info = await inspect(path).catch(() => null);
      if (ticket !== openIntent.current) return;
      if (info?.isFirstOpen && (info.qualityReady || info.speciesReady)) {
        setFirstOpen({ path, info, ticket, notice });
        return;
      }
    }
    await loadFolder(path, undefined, undefined, notice, timeFilter);
  }

  async function importPhotos() {
    if (!window.still || !canChooseFolder) return;
    setBusy(true);
    setMessage(null);
    try {
      const result = await window.still.importPhotos();
      if (result) {
        await openFolder(result.folder, t("Imported {count} copies from Photos. Originals are unchanged. Failed: {failed}.", { count: result.imported, failed: result.failed }));
      }
    } catch (error) {
      setMessage(errorMessage(error));
    } finally { setBusy(false); }
  }

  /**
   * Show the albums of the Mac's Photos library. The first time, macOS asks for access; before
   * it does, the list says what to choose and that photos stay on this Mac. `allowed` is the
   * person going on from that note.
   */
  async function openPhotosLibrary(allowed = false) {
    const photos = window.still?.photosLibrary;
    if (!photos || !canChooseRef.current) return;
    setAlbumPicker({ status: "loading" });
    try {
      let access = await photos.access();
      const asking = access === "notDetermined";
      if (asking && !allowed) {
        setAlbumPicker((current) => (current ? { status: "permission" } : current));
        return;
      }
      if (asking) setAlbumPicker((current) => (current ? { status: "loading", asking } : current));
      const albums = await photos.albums();
      if (asking) access = await photos.access();
      setAlbumPicker((current) => (current ? { status: "ready", albums, limited: access === "limited" } : current));
    } catch (error) {
      setAlbumPicker((current) => (current ? { status: "error", message: errorMessage(error) } : current));
    }
  }

  /** Open an album in place, like a folder: all of it, or only the items between the chosen dates. */
  async function openAlbum(album: PhotosAlbum, timeFilter?: ScanTimeFilter) {
    const photos = window.still?.photosLibrary;
    if (!photos || openingAlbum) return;
    setOpeningAlbum(true);
    try {
      const folder = await photos.open({ id: album.id, title: album.title });
      setAlbumPicker(null);
      await openFolder(folder, undefined, timeFilter ?? null);
    } catch (error) {
      setAlbumPicker({ status: "error", message: errorMessage(error) });
    } finally {
      setOpeningAlbum(false);
    }
  }

  async function chooseFolder() {
    const current = browserRef.current;
    if (!current) return;
    try {
      const selected = await current.pickFolder();
      if (selected) await openFolder(selected);
    } catch (error) {
      setMessage(errorMessage(error));
    }
  }

  async function connectServer(address: string) {
    const still = typeof window === "undefined" ? undefined : window.still;
    if (!still) return;
    setConnecting(true);
    setConnectError(null);
    try {
      const folder = await still.connectServer(address);
      setConnectOpen(false);
      if (folder) await openFolder(folder);
    } catch (error) {
      setConnectError(errorMessage(error));
    } finally {
      setConnecting(false);
    }
  }

  async function changeRegion(region: string, folder = folderRef.current): Promise<boolean> {
    const set = browserRef.current?.setRegion;
    if (!set || !folder) return false;
    const ticket = generation.current;
    setRegionBusy(true);
    setRegionError(null);
    try {
      // A country is saved under its own ID, and its species come from the pack that lists it.
      const option = regionOption(regionOptions(speciesRef.current), region);
      if (option?.download !== undefined) {
        await window.still!.installRegion(option.id);
        if (ticket !== generation.current) return false;
      }
      await set(region, folder);
      if (ticket !== generation.current) return false;
      const loaded = await loadFolder(folder, { undo: undoStack });
      if (!loaded || folderRef.current !== folder || !speciesRef.current) return false;
      setNotice(t("Region changed. Photos identified for another region are waiting for identification again."));
      return true;
    } catch (error) {
      // Region download failures arrive as fixed English text from the main process.
      const message = t(errorMessage(error));
      setRegionError(message);
      setMessage(message);
      return false;
    } finally {
      setRegionBusy(false);
    }
  }

  async function confirmFolderRegion(region: string) {
    const prompt = regionPrompt;
    if (!prompt) return;
    if (await changeRegion(region, prompt.folder)) {
      setRegionPrompt(null);
      if (prompt.goal) await runSmartRecognition(prompt.goal);
    }
  }

  function openSpeciesPicker(path: string) {
    // Saving a species waits for the folder to be open, which a scan holds until it ends.
    if (scanning || files[path]?.media === "video") return;
    setPickerPath(path);
    if (!species && !speciesLoading) void loadSpecies();
  }

  async function chooseSpecies(code: string) {
    const path = pickerPath;
    const select = browserRef.current?.selectSpecies;
    if (!path || !select) return;
    setSavingSpecies(true);
    try {
      const insight = await select(path, code);
      const next = { ...birdsRef.current, [path]: insight };
      birdsRef.current = next;
      setBirds(next);
      setPickerPath(null);
      setNotice(t("Saved {name} for this photo.", { name: localBirdName(insight.label, insight.speciesCode) }), "transient");
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setSavingSpecies(false);
    }
  }

  async function clearSpecies() {
    const path = pickerPath;
    const clear = browserRef.current?.clearSpecies;
    if (!path || !clear) return;
    setSavingSpecies(true);
    try {
      const restored = await clear(path);
      const next = { ...birdsRef.current };
      if (restored) {
        next[path] = restored;
        setNotice(t("Restored the model's suggestion."), "transient");
      } else {
        delete next[path];
        setNotice(t("Removed your species choice. Identify the photo to get a suggestion."));
      }
      birdsRef.current = next;
      setBirds(next);
      setPickerPath(null);
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setSavingSpecies(false);
    }
  }

  function selectedPaths(): string[] {
    const current = stateRef.current;
    return (current.paths ?? []).filter((_, index) => current.selected[index]);
  }

  function compareSelected() {
    const next = startComparison(selectedPaths());
    if (!next) {
      setNotice(t("Select two or more photos to compare them side by side."));
      return;
    }
    feature("compare");
    setComparison(next);
  }

  function loadPreviewUrl(path: string): Promise<string> {
    const loader = previewLoaderRef.current ?? loaderRef.current;
    return loader ? loader(path) : Promise.reject(new Error(t("Open a folder first.")));
  }

  function openEditor(path: string | undefined) {
    // An edited copy is saved into the open folder, which a scan holds until it ends.
    if (scanning || !path || files[path]?.media === "video" || !browserRef.current?.exportEdit) return;
    setEditorPath(path);
    setEditorError(null);
    setEditorSrc(undefined);
    loadPreviewUrl(path).then(setEditorSrc, (error: unknown) => setEditorError(errorMessage(error)));
  }

  async function commitEditExport(run: (path: string) => Promise<{ saved: string; reload: boolean; notice: string } | null>) {
    const path = editorPath;
    if (!path) return;
    setEditorError(null);
    setEditorSaving(true);
    try {
      const outcome = await run(path);
      if (!outcome) return;
      feature("edit");
      feature("export");
      setEditorPath(null);
      if (outcome.reload) {
        await loadFolder(folderRef.current ?? folderOf(path), { undo: undoStack, reveal: outcome.saved });
      }
      setNotice(outcome.notice, "transient");
    } catch (error) {
      setEditorError(errorMessage(error));
    } finally {
      setEditorSaving(false);
    }
  }

  function saveEdit(edit: PhotoEditSpec, format: ExportFormat, filename: string) {
    return commitEditExport(async (path) => {
      const still = typeof window === "undefined" ? undefined : window.still;
      const exportEdit = browserRef.current?.exportEdit;
      if (!still || !exportEdit) return null;
      const destination = editedCopyPath(path, filename, format);
      const saved = await exportEdit(path, edit, format, destination);
      return {
        saved,
        reload: true,
        notice: libraryRef.current === "photos"
          ? t("Added {name} to Photos as a new item. The original is unchanged.", { name: baseName(saved) })
          : t("Saved {name} in the original folder.", { name: baseName(saved) }),
      };
    });
  }

  function saveEditAs(edit: PhotoEditSpec, format: ExportFormat, filename: string) {
    return commitEditExport(async (path) => {
      const still = typeof window === "undefined" ? undefined : window.still;
      const exportEdit = browserRef.current?.exportEdit;
      if (!still?.saveDialog || !exportEdit) return null;
      const inPhotosNow = libraryRef.current === "photos";
      let defaultName: string;
      try {
        defaultName = editedCopyFilename(filename, format);
      } catch {
        defaultName = editedCopyFilename(`${baseName(path).replace(/\.[^.]+$/, "")} ${t("edited")}`, format);
      }
      const startFolder = preferences.editSaveFolder ?? (inPhotosNow ? undefined : folderOf(path));
      const destination = await still.saveDialog({
        title: t("Save edited copy"),
        defaultName,
        extensions: [exportExtension(format)],
        ...(startFolder ? { folder: startFolder } : {}),
      });
      if (!destination) return null;
      const saved = await exportEdit(path, edit, format, destination, {
        overwrite: true,
        ...(inPhotosNow ? { toDisk: true } : {}),
      });
      const savedFolder = folderOf(saved);
      updateSettings({ editSaveFolder: savedFolder });
      const openRoot = folderRef.current;
      const reload = !inPhotosNow && !!openRoot && isInsideFolder(saved, openRoot);
      const notice = !inPhotosNow && isSamePath(saved, path)
        ? t("Overwrote {name}.", { name: baseName(saved) })
        : !inPhotosNow && isSamePath(savedFolder, folderOf(path))
          ? t("Saved {name} in the original folder.", { name: baseName(saved) })
          : t("Saved {name} to {folder}.", { name: baseName(saved), folder: folderTitle(savedFolder) });
      return { saved, reload, notice };
    });
  }

  function overwriteEdit(edit: PhotoEditSpec, format: ExportFormat) {
    return commitEditExport(async (path) => {
      const still = typeof window === "undefined" ? undefined : window.still;
      const exportEdit = browserRef.current?.exportEdit;
      if (!still || !exportEdit) return null;
      const saved = await exportEdit(path, edit, format, path, { overwrite: true });
      return {
        saved,
        reload: true,
        notice: t("Overwrote {name}.", { name: baseName(saved) }),
      };
    });
  }

  async function openExternal(path: string | undefined) {
    const still = typeof window === "undefined" ? undefined : window.still;
    if (!path || !still || files[path]?.media === "video" || libraryRef.current === "photos") return;
    try {
      await still.openWith(path, settings().externalEditor?.path ?? null);
    } catch (error) {
      setMessage(errorMessage(error));
    }
  }

  /** Show the photo in Finder or File Explorer, or say why it can't be. */
  async function revealPhoto(path: string | undefined) {
    if (!path || !browser?.reveal || libraryRef.current === "photos") return;
    const request = ++revealRequest.current;
    setRevealFailure(null);
    try {
      await browser.reveal(path);
    } catch (error) {
      if (request === revealRequest.current) setRevealFailure({ path, text: errorMessage(error) });
    }
  }

  async function chooseEditor() {
    const still = typeof window === "undefined" ? undefined : window.still;
    if (!still) return;
    try {
      const editor = await still.chooseEditor();
      if (editor) updateSettings({ externalEditor: editor });
    } catch (error) {
      setMessage(errorMessage(error));
    }
  }

  /** A burst frame's preview as JPEG bytes. Read straight from the engine, so a long burst isn't kept in the preview cache. */
  async function loadShareFrame(path: string): Promise<Blob> {
    const load = browserRef.current?.preview;
    if (!load) throw new Error(t("Open a folder first."));
    const binary = atob((await load(path)).jpegBase64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return new Blob([bytes], { type: "image/jpeg" });
  }

  /** Share a photo. With `live`, open on the Live Photo its burst makes. */
  async function openShare(path: string | undefined, live = false) {
    if (!path || files[path]?.media === "video") return;
    const request = ++shareRequest.current;
    setSharePath(path);
    setShareError(null);
    setShareSrc(undefined);
    // A burst frame can also be shared as a Live Photo that plays the burst.
    const burst = browserRef.current?.preview && window.still?.livePhotoDialog ? burstIndex.byPath.get(path) : undefined;
    const sequence = burst ? liveFrames(burst.frames, path) : null;
    setShareLive(sequence && sequence.paths.length > 1 ? { ...sequence, loadFrame: loadShareFrame, start: live } : null);
    const insight = birdsRef.current[path];
    const found = insight && insight.level !== "noBird" ? insight : undefined;
    const name = found ? localBirdName(found.label, found.speciesCode) : null;
    const facts: ShareFacts = {
      bird: found && name
        ? {
            name: found.level === "unknown" ? t("Unknown bird") : name,
            englishName: found.level === "species" && name !== found.label ? found.label : null,
            scientificName: found.scientificName ?? null,
          }
        : null,
    };
    setShareFacts(facts);
    loadPreviewUrl(path).then(
      (src) => { if (request === shareRequest.current) setShareSrc(src); },
      (error: unknown) => { if (request === shareRequest.current) setShareError(errorMessage(error)); },
    );
    const load = browserRef.current?.photoDetails;
    if (!load) return;
    try {
      const info: PhotoDetails = await load(path);
      if (request !== shareRequest.current) return;
      const settingsLine = [info.focalLength, info.shutter, info.aperture, info.iso ? `ISO ${info.iso}` : null].filter(Boolean).join(" · ");
      let location: string | null = null;
      if (info.latitude != null && info.longitude != null) {
        const key = `${info.latitude.toFixed(4)},${info.longitude.toFixed(4)},${language()}`;
        location = addresses[key]?.text ?? `${info.latitude.toFixed(5)}, ${info.longitude.toFixed(5)}`;
      }
      setShareFacts({ ...facts, camera: [info.camera, info.lens].filter(Boolean).join(" · ") || null, settings: settingsLine || null, location });
    } catch {
      // The card works without camera details.
    }
  }

  async function saveShare(canvas: HTMLCanvasElement) {
    const still = typeof window === "undefined" ? undefined : window.still;
    if (!still || !sharePath) return;
    setShareBusy(true);
    setShareError(null);
    try {
      const destination = await still.saveDialog({
        title: t("Save share image"),
        defaultName: shareImageName(sharePath),
        extensions: ["jpg"],
      });
      if (!destination) return;
      await still.saveFile(destination, await canvasBytes(canvas, "image/jpeg", 0.94));
      feature("share");
      setNotice(t("Saved {name}.", { name: baseName(destination) }), "transient");
    } catch (error) {
      setShareError(errorMessage(error));
    } finally {
      setShareBusy(false);
    }
  }

  async function saveLiveShare(render: () => Promise<LivePhotoFiles>) {
    const still = typeof window === "undefined" ? undefined : window.still;
    if (!still?.livePhotoDialog || !sharePath) return;
    setShareBusy(true);
    setShareError(null);
    try {
      // Choose the place first: drawing and encoding a burst takes a while.
      const destination = await still.livePhotoDialog({
        title: t("Save Live Photo"),
        defaultName: shareImageName(sharePath),
        extensions: ["jpg"],
      });
      if (!destination) return;
      const files = await render();
      await still.saveFile(destination.movie, files.movie);
      await still.saveFile(destination.photo, files.photo);
      feature("share");
      setNotice(t("Saved the Live Photo: {photo} and {movie}. Import both together; the video alone is an ordinary video.", { photo: baseName(destination.photo), movie: baseName(destination.movie) }), "transient");
    } catch (error) {
      setShareError(errorMessage(error));
    } finally {
      setShareBusy(false);
    }
  }

  /** Put the Live Photo in the Mac's Photos library, where the photo and its movie are one item. */
  async function saveLiveShareToPhotos(render: () => Promise<LivePhotoFiles>) {
    const photos = typeof window === "undefined" ? undefined : window.still?.livePhotoToPhotos;
    if (!photos || !sharePath) return;
    setShareBusy(true);
    setShareError(null);
    try {
      // Settle access first: macOS may ask, and drawing and encoding a burst takes a while.
      await photos.allow();
      await photos.add(shareImageName(sharePath), await render());
      feature("share");
      setNotice(t("Added the Live Photo to Photos."), "transient");
    } catch (error) {
      setShareError(t(errorMessage(error)));
    } finally {
      setShareBusy(false);
    }
  }

  async function copyShare(canvas: HTMLCanvasElement) {
    const still = typeof window === "undefined" ? undefined : window.still;
    if (!still) return;
    setShareBusy(true);
    setShareError(null);
    try {
      await still.copyImage(await canvasBytes(canvas, "image/png"));
      feature("share");
      setNotice(t("Copied the share image."), "transient");
    } catch (error) {
      setShareError(errorMessage(error));
    } finally {
      setShareBusy(false);
    }
  }

  function requestOrganize() {
    const folder = folderRef.current;
    if (!folder) return;
    const current = stateRef.current;
    if (libraryRef.current === "photos") {
      // Albums are lists: every item is offered, and Photos skips the ones already in their album.
      const items = (current.paths ?? []).flatMap((path) => {
        const file = filesRef.current[path];
        return file ? [{ path, bytes: file.bytes, modifiedUnixMs: file.modifiedUnixMs, day: photoDay(file) }] : [];
      });
      if (items.length > 0) setPendingOrganize({ files: items, folders: new Set(items.map((item) => item.day)).size, library: "photos" });
      return;
    }
    const entries = (current.paths ?? []).flatMap((path) => {
      const file = filesRef.current[path];
      if (!file) return [];
      const day = photoDay(file);
      // Files already directly inside their date folder stay put.
      if (folderOf(path) === `${folder}${folder.includes("\\") ? "\\" : "/"}${day}`) return [];
      return [{ path, bytes: file.bytes, modifiedUnixMs: file.modifiedUnixMs, day }];
    });
    if (entries.length === 0) {
      setNotice(t("Every file is already in its date folder."));
      return;
    }
    setPendingOrganize({ files: entries, folders: new Set(entries.map((entry) => entry.day)).size });
  }

  const planByTaxonomy = useCallback(
    (level: TaxonLevel) => planTaxonomy(folderPath ?? "", state.paths ?? [], files, birds, level, inPhotos ? taxonomySort ?? undefined : undefined, state),
    [folderPath, state, files, birds, inPhotos, taxonomySort],
  );

  async function confirmTaxonomyOrganize(plan: TaxonomyPlan) {
    const organize = browserRef.current?.organizeIntoFolders;
    const folder = folderRef.current;
    if (!organize || !folder || plan.files.length === 0) return;
    setMoving(true);
    setMessage(null);
    try {
      await saveQueue.current;
      const result = await organize(plan.files);
      feature("organize");
      setTaxonomySort(null);
      if (result.library === "photos") {
        // Albums are lists: the open album is as it was, so there is nothing to read again.
        const record: PhotosOrganizeRecord | undefined = result.record;
        if (record && result.moved.length > 0) pushUndo({ kind: "organize", moved: result.moved, createdFolders: result.createdFolders, record, albums: "taxonomy" });
        setNotice(
          result.moved.length === 0
            ? t("Every item is already in its taxonomy album in Photos.")
            : `${plural(result.moved.length, "Added {count} item to its taxonomy album in Photos.", "Added {count} items to their taxonomy albums in Photos.")} ${t("Find the albums in the Still Bird folder in Photos. Undo takes the items out again.")}`,
        );
        setMessage(result.failures.length > 0 ? result.failures.join("\n\n") : null);
        return;
      }
      const stack: UndoEntry[] =
        result.moved.length > 0 ? [...undoStack, { kind: "organize", moved: result.moved, createdFolders: result.createdFolders }] : undoStack;
      await loadFolder(folder, { undo: stack });
      setNotice(
        `${plural(result.moved.length, "Moved {count} file into taxonomy folders.", "Moved {count} files into taxonomy folders.")} ${t("Undo moves them back.")}`,
      );
      setMessage(result.failures.length > 0 ? result.failures.join("\n\n") : null);
    } catch (error) {
      setMessage(errorMessage(error));
      setTaxonomySort(null);
    } finally {
      setMoving(false);
    }
  }

  async function confirmOrganize() {
    const pending = pendingOrganize;
    const organize = browserRef.current?.organizeByDate;
    const folder = folderRef.current;
    if (!pending || !organize || !folder) return;
    setMoving(true);
    setMessage(null);
    try {
      await saveQueue.current;
      const result = await organize(pending.files);
      feature("organize");
      setPendingOrganize(null);
      if (result.library === "photos") {
        const record: PhotosOrganizeRecord | undefined = result.record;
        if (record && result.moved.length > 0) pushUndo({ kind: "organize", moved: result.moved, createdFolders: result.createdFolders, record });
        setNotice(
          result.moved.length === 0
            ? t("Every item is already in its date album in Photos.")
            : `${plural(result.moved.length, "Added {count} item to its date album in Photos.", "Added {count} items to their date albums in Photos.")} ${t("Find the albums in the Still Bird folder in Photos. Undo takes the items out again.")}`,
        );
        setMessage(result.failures.length > 0 ? result.failures.join("\n\n") : null);
        return;
      }
      const stack: UndoEntry[] =
        result.moved.length > 0 ? [...undoStack, { kind: "organize", moved: result.moved, createdFolders: result.createdFolders }] : undoStack;
      await loadFolder(folder, { undo: stack });
      setNotice(
        `${plural(result.moved.length, "Moved {count} file into date folders.", "Moved {count} files into date folders.")} ${t("Undo moves them back.")}`,
      );
      setMessage(result.failures.length > 0 ? result.failures.join("\n\n") : null);
    } catch (error) {
      setMessage(errorMessage(error));
      setPendingOrganize(null);
    } finally {
      setMoving(false);
    }
  }

  const visible = useMemo(() => visibleGrid(state, view, birds, options), [state, view, birds, options]);
  useEffect(() => {
    if (!inspected) return;
    if (!focusPath || !visible.paths?.includes(focusPath)) setInspected(false);
  }, [inspected, focusPath, visible.paths]);
  const counts = useMemo(() => libraryCounts(state, birds, { files, bursts: burstIndex, rank }), [state, birds, files, burstIndex, rank]);
  const suggestedForTrash = useMemo(() => view.kind === "trash" ? recommendedTrashIndices(state, birds).length : 0, [view.kind, state, birds]);
  const days = useMemo(() => dayCounts(Object.values(files)), [files]);
  const selectedCount = state.selected.filter(Boolean).length;
  const countLabel = photoCountLabel(atHome ? 0 : visible.count);
  const trashCount = atHome ? 0 : trashCandidates(state, stamps.current).length;
  const title = workspaceTitle(view, atHome ? null : folderPath, counts.codes);
  // Species in this folder the field guide doesn't have yet: the gallery marks them and the guide points at them.
  const folderNewBirds = useMemo(
    () => (hasFieldGuide && !atHome ? newBirds(state.paths ?? [], birds, guideIndex) : []),
    [hasFieldGuide, atHome, state.paths, birds, guideIndex],
  );
  const guideInFolder = useMemo(() => new Map(folderNewBirds.map((bird) => [bird.key, { label: bird.label, count: bird.paths.length }])), [folderNewBirds]);
  const newSpeciesLabels = useMemo(() => new Set(folderNewBirds.map((bird) => bird.label)), [folderNewBirds]);
  // Search and the date range narrow whichever album is showing.
  const filtered = search.trim() !== "" || dateRange !== null;
  function clearFilters() {
    setSearch("");
    setDateRange(null);
  }
  const lede = !atHome ? workspaceSubtitle(view) : null;
  const focusToken =
    view.kind === "species" ? `species:${view.label}` : view.kind === "rating" ? `rating:${view.rating}` : view.kind === "day" ? `day:${view.day}` : view.kind === "burst" ? `burst:${view.id}` : view.kind;
  const working = firstOpen !== null || busy || moving || identifying || picking || regionBusy;
  const canChooseFolder = Boolean(browser) && !working;
  const canReload = canChooseFolder && folderPath !== null;
  canChooseRef.current = canChooseFolder;
  canReloadRef.current = canReload;
  const canFindBestShots = Boolean(browser) && !atHome && !busy && !moving && !picking && !regionBusy && pendingTrash === null;
  // Photos a scan has already shown can be reviewed while it reads the rest.
  const canReview = !atHome && (!busy || showingScan) && !moving && pendingTrash === null;
  const visibleIndex = focusPath ? (visible.paths?.indexOf(focusPath) ?? -1) : -1;
  const showInspector = !atHome && inspected && visibleIndex >= 0;
  const previewName = state.names?.[state.focus];
  const previewSrc = previewImage && previewImage.path === previewPath ? previewImage.url : undefined;
  const previewStatus =
    previewImage && previewImage.path === previewPath
      ? (previewImage.error ?? (previewSrc ? undefined : t("Loading preview…")))
      : previewPath
        ? t("Loading preview…")
        : undefined;
  const editorFile = editorPath ? files[editorPath] : undefined;
  const burstView = view.kind === "bursts" || view.kind === "burst";
  const sortedDays = days.map((item) => item.day);

  function focusPhoto(index: number) {
    setState((current) => {
      const path = visibleGrid(current, viewRef.current, birdsRef.current, optionsRef.current).paths?.[index];
      const libraryIndex = path ? (current.paths?.indexOf(path) ?? -1) : -1;
      if (libraryIndex < 0 || libraryIndex === current.focus) return current;
      return { ...current, focus: libraryIndex };
    });
  }

  function previewPhoto(index: number) {
    focusPhoto(index);
    setState((current) => (current.preview ? current : { ...current, preview: true }));
  }

  async function runBridge(work: (() => Promise<void>) | undefined, success?: string) {
    if (!work) return;
    try {
      await work();
      if (success) setNotice(success, "transient");
    } catch (error) {
      setMessage(errorMessage(error));
    }
  }

  const undoRef = useRef(undo);
  undoRef.current = undo;
  const chooseFolderRef = useRef(chooseFolder);
  chooseFolderRef.current = chooseFolder;
  const openPhotosRef = useRef(openPhotosLibrary);
  openPhotosRef.current = openPhotosLibrary;
  const reloadRef = useRef(() => {
    if (folderRef.current && canReloadRef.current) void loadFolder(folderRef.current);
  });
  // Menu and shortcut actions read the latest state through this ref.
  const actionsRef = useRef<Record<string, () => void>>({});
  actionsRef.current = {
    "connect-mobile": () => { if (PHONE_SHARING_AVAILABLE) setMobileOpen(true); },
    "connect-server": () => canChooseFolder && setConnectOpen(true),
    "scan-by-time": () => canReload && setScanFilterOpen(true),
    settings: () => setSettingsOpen(true),
    "getting-started": () => openGuide("tour"),
    "identify-birds": () => canFindBestShots && void runSmartRecognition("identify"),
    "edit-photo": () => !atHome && openEditor(focusPath),
    "external-editor": () => !atHome && void openExternal(focusPath),
    compare: () => !atHome && compareSelected(),
    share: () => !atHome && void openShare(focusPath),
    reveal: () => !atHome && void revealPhoto(focusPath),
    "move-to-trash": () => trashCount > 0 && !working && void requestTrash(),
  };

  // The macOS menu bar and Windows keyboard shortcuts reach the same actions.
  useEffect(() => {
    const still = window.still;
    const editingText = () => {
      const active = document.activeElement;
      return active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement;
    };
    const stopMenu = still?.onMenuCommand((command) => {
      if (command === "undo") {
        if (editingText()) still.edit("undo");
        else undoRef.current();
      } else if (command === "redo") {
        if (editingText()) still.edit("redo");
      } else if (command === "open-folder") {
        if (canChooseRef.current) void chooseFolderRef.current();
      } else if (command === "open-photos") {
        void openPhotosRef.current();
      } else if (command === "reload-folder") {
        reloadRef.current();
      } else {
        actionsRef.current[command]?.();
      }
    });
    function onKey(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.repeat) return;
      // On macOS the menu bar owns these accelerators.
      if (still?.platform === "darwin" && (event.shiftKey || event.altKey || ["k", "e", ","].includes(event.key.toLowerCase()))) return;
      const key = event.key.toLowerCase();
      const plain = !event.altKey && !event.shiftKey;
      if (plain && key === "o") {
        event.preventDefault();
        if (canChooseRef.current) void chooseFolderRef.current();
      } else if (plain && key === "r") {
        event.preventDefault();
        reloadRef.current();
      } else if (plain && key === "k") {
        event.preventDefault();
        actionsRef.current["connect-server"]();
      } else if (plain && key === ",") {
        event.preventDefault();
        actionsRef.current.settings();
      } else if (plain && key === "e" && !editingText()) {
        event.preventDefault();
        actionsRef.current["edit-photo"]();
      } else if (event.altKey && !event.shiftKey && (key === "e" || event.code === "KeyE") && !editingText()) {
        event.preventDefault();
        actionsRef.current["external-editor"]();
      } else if (event.altKey && !event.shiftKey && (key === "r" || event.code === "KeyR") && !editingText()) {
        event.preventDefault();
        actionsRef.current.reveal();
      } else if (event.shiftKey && !event.altKey && key === "i") {
        event.preventDefault();
        actionsRef.current["identify-birds"]();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => {
      stopMenu?.();
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  function onDragOver(event: DragEvent) {
    if (!canChooseRef.current || !event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setDropping(true);
  }

  function onDrop(event: DragEvent) {
    setDropping(false);
    const file = event.dataTransfer.files[0];
    if (!file || !canChooseRef.current) return;
    event.preventDefault();
    const path = window.still?.pathForFile(file);
    if (path) void openFolder(path);
  }

  // The details panel and the large preview's top bar browse and act on the same photo.
  const browsing = {
    atStart: visibleIndex <= 0,
    atEnd: visibleIndex >= visible.count - 1,
    onPrevious: () => onReviewKey({ key: "ArrowLeft", repeat: false, preventDefault() {} }),
    onNext: () => onReviewKey({ key: "ArrowRight", repeat: false, preventDefault() {} }),
  };
  const photoActions = {
    onEdit: browser?.exportEdit && window.still && !scanning ? () => openEditor(focusPath) : undefined,
    // An item in the Photos library has no file of its own to open elsewhere or show in Finder.
    onExternalEditor: window.still && !inPhotos ? () => void openExternal(focusPath) : undefined,
    externalEditorName: preferences.externalEditor?.name ?? null,
    onShare: window.still ? () => void openShare(focusPath) : undefined,
    onReveal: browser?.reveal && !inPhotos ? () => void revealPhoto(focusPath) : undefined,
  };
  const onOpenPhotos = window.still?.photosLibrary ? () => void openPhotosLibrary() : undefined;
  // Apple Maps comes with macOS. Windows no longer ships a map, so it keeps OpenStreetMap.
  const systemMap = window.still?.platform === "darwin" && window.still.mapSnapshot ? window.still.mapSnapshot : undefined;

  const focusGuide = hasFieldGuide ? guideStatus(focusPath, focusPath ? birds[focusPath] : undefined, guideIndex) : null;
  const inspector = visibleIndex >= 0 ? (
    <Inspector
      embedded={state.preview}
      name={visible.names?.[visibleIndex] ?? previewName ?? t("Photo")}
      rating={visible.ratings[visibleIndex] ?? 0}
      mark={visible.marks[visibleIndex] ?? "none"}
      insight={focusPath ? birds[focusPath] : undefined}
      thumbnailSrc={focusPath ? thumbnails[focusPath] : undefined}
      previewSrc={previewImage && previewImage.path === focusPath ? previewImage.url : undefined}
      previewStatus={previewImage && previewImage.path === focusPath ? previewImage.error : t("Loading preview…")}
      file={focusPath ? files[focusPath] : undefined}
      detailsState={details && details.path === focusPath ? details.state : { status: "loading" }}
      {...browsing}
      canReview={canReview}
      onClose={() => setInspected(false)}
      onExpand={() => setState((current) => ({ ...current, preview: true }))}
      onRate={(rating) => reviewAt(visibleIndex, { rating })}
      onToggleKeep={() => reviewAt(visibleIndex, { mark: (visible.marks[visibleIndex] ?? "none") === "keep" ? "none" : "keep" })}
      onToggleTrash={() => reviewAt(visibleIndex, { mark: (visible.marks[visibleIndex] ?? "none") === "trash" ? "none" : "trash" })}
      onOpenLink={browser?.openExternal ? (url) => void runBridge(() => browser.openExternal!(url)) : undefined}
      video={focusVideo}
      duration={focusPath ? files[focusPath]?.duration : undefined}
      address={addressKey ? addresses[addressKey] : undefined}
      onRetryAddress={() => setAddressRetry((count) => count + 1)}
      systemMap={systemMap}
      onChooseSpecies={browser?.selectSpecies && focusPath && !scanning ? () => openSpeciesPicker(focusPath) : undefined}
      guide={focusGuide ? {
        status: focusGuide,
        count: focusPath && birds[focusPath] ? guideIndex.species.get(insightKey(birds[focusPath]))?.photos.length ?? 0 : 0,
        onCollect: () => void addToGuide(focusPath),
        onShow: () => focusPath && birds[focusPath] && openFieldGuide(insightKey(birds[focusPath])),
      } : undefined}
      {...photoActions}
    />
  ) : null;

  const previewOpen = state.preview && state.count > 0;
  const noticeInPreview = previewOpen && notice?.lifetime === "transient";
  const noticeBanner = notice ? (
    <div className={cn("flex items-center justify-between gap-2 rounded-lg border border-primary/25 bg-secondary px-3 py-2 text-[12.5px] text-secondary-foreground", noticeInPreview ? "mt-3" : "mx-[22px] mb-3")}>
      <p role="status" className="min-w-0 whitespace-pre-wrap break-words">{notice.text}</p>
      {notice.lifetime === "transient" && (
        <Button type="button" variant="ghost" size="icon-xs" aria-label={t("Dismiss notification")} onClick={() => setNotice(null)}>
          <X />
        </Button>
      )}
    </div>
  ) : null;

  const pickerInsight = pickerPath ? birds[pickerPath] : undefined;
  const comparisonPhotos = comparison
    ? visibleInComparison(comparison).flatMap((path) => {
        const index = state.paths?.indexOf(path) ?? -1;
        if (index < 0) return [];
        return [
          {
            path,
            name: state.names?.[index] ?? baseName(path),
            rating: state.ratings[index] ?? 0,
            mark: state.marks[index] ?? "none",
            file: files[path],
            insight: birds[path],
            video: files[path]?.media === "video",
          },
        ];
      })
    : [];

  return (
    <div
      className="flex h-full flex-col bg-background"
      onDragOver={onDragOver}
      onDragLeave={(event) => {
        if (event.currentTarget === event.target) setDropping(false);
      }}
      onDrop={onDrop}
    >
      <Titlebar title={fieldGuideOpen ? t("Field guide") : !atHome ? title : ""} />
      <SoftwareUpdate compact />
      <div className="flex min-h-0 flex-1">
        <Sidebar
          libraryKey={folderPath}
          hasLibrary={folderPath !== null}
          busy={busy}
          identifying={identifying}
          identifyProgress={identifyProgress}
          canChooseFolder={canChooseFolder}
          canReload={canReload}
          canFindBestShots={canFindBestShots}
          counts={counts}
          days={days}
          view={view}
          onView={chooseView}
          onHome={() => {
            if (!canChooseFolder) return;
            setFieldGuideOpen(false);
            setHomeOpen(true);
            setInspected(false);
            setState((current) => ({ ...current, preview: false }));
          }}
          onChooseFolder={() => void chooseFolder()}
          onOpenRecent={(path) => { if (canChooseFolder) void openFolder(path); }}
          onImportPhotos={window.still?.platform === "darwin" ? () => void importPhotos() : undefined}
          onOpenPhotos={onOpenPhotos}
          onReload={() => {
            if (folderPath) void loadFolder(folderPath);
          }}
          onScanByTime={() => setScanFilterOpen(true)}
          onFindBestShots={() => void runSmartRecognition("best")}
          onIdentifyBirds={() => void runSmartRecognition("identify")}
          onAnalyzeBoth={() => void runSmartRecognition("both")}
          onStopIdentifying={stopIdentifying}
          pickingFrames={picking}
          pickProgress={pickProgress}
          onStopPickingFrames={() => void pickBestFrames()}
          canOrganize={Boolean(browser?.organizeByDate) && !atHome && !working && pendingTrash === null}
          onOrganize={browser?.organizeByDate ? requestOrganize : undefined}
          canOrganizeByTaxonomy={Boolean(browser?.organizeIntoFolders) && !atHome && !working && pendingTrash === null}
          onOrganizeByTaxonomy={browser?.organizeIntoFolders ? () => setTaxonomySort(taxonomySortPreferences(preferences)) : undefined}
          onConnectMobile={window.still ? () => setMobileOpen(true) : undefined}
          connectedPhone={connectedPhone}
          onConnectServer={window.still ? () => setConnectOpen(true) : undefined}
          onSettings={() => setSettingsOpen(true)}
          onGettingStarted={() => openGuide("tour")}
          fieldGuide={hasFieldGuide ? { count: guide.species.length, active: fieldGuideOpen, onOpen: () => openFieldGuide() } : undefined}
          newSpecies={preferences.fieldGuideBadges ? newSpeciesLabels : undefined}
        />
        <main className="relative flex min-w-0 flex-1 flex-col">
          <ImageExtensionNotice missing={atHome || scanning || fieldGuideOpen ? [] : missingExtensions} />
          {fieldGuideOpen ? (
            <>
              <header className="flex items-center gap-3 px-[22px] pt-3.5">
                <BookOpen className="size-5 text-primary" strokeWidth={1.8} aria-hidden="true" />
                <h1 className="min-w-0 truncate text-[19px] leading-8 font-semibold tracking-[-0.02em]">{t("Field guide")}</h1>
                <span className="flex-1" />
                {folderPath !== null && !homeOpen ? (
                  <Button type="button" variant="outline" size="sm" className="rounded-full" onClick={() => setFieldGuideOpen(false)}>
                    ← {t("Back to photos")}
                  </Button>
                ) : null}
              </header>
              {guideError ? (
                <p className="mx-[22px] mt-3 rounded-lg border border-destructive/30 bg-destructive/[0.07] px-3 py-2 text-[12.5px] whitespace-pre-wrap text-destructive" role="alert">{guideError}</p>
              ) : null}
              <FieldGuideView
                guide={guide}
                checklist={species}
                inFolder={guideInFolder}
                focusKey={guideFocus}
                onFocusHandled={clearGuideFocus}
                onShowInFolder={(label) => chooseView({ kind: "species", label })}
                onOpenLink={browser?.openExternal ? (url) => void runBridge(() => browser.openExternal!(url)) : undefined}
                onIdentify={canFindBestShots && browser?.identifyPhoto ? () => { setFieldGuideOpen(false); void runSmartRecognition("identify"); } : undefined}
                onError={setGuideError}
              />
            </>
          ) : null}
          <div className={fieldGuideOpen ? "hidden" : "contents"}>
          <header className={cn("flex flex-wrap items-center gap-x-3 gap-y-2 px-[22px] pt-3.5", atHome && "pb-3")}>
            <div className="min-w-0 flex-[1_1_18rem]">
              <div className="flex items-center gap-3">
                <h1 className="min-w-0 truncate text-[19px] leading-8 font-semibold tracking-[-0.02em]" title={title}>{title}</h1>
                <p className="shrink-0 text-[12.5px] tabular-nums text-muted-foreground">{countLabel}</p>
                {!atHome && inPhotos ? (
                  <p
                    className="flex shrink-0 items-center gap-1 rounded-full border bg-card px-2 py-0.5 text-[11.5px] text-muted-foreground"
                    title={t("This album is in your Photos library. Favorites stay in step with Photos; ratings, Trash marks, and bird results are kept in Still Bird.")}
                  >
                    <Images className="size-3" aria-hidden="true" />
                    {t("Photos library")}
                  </p>
                ) : null}
              </div>
              {lede && <p className="text-[12.5px] text-muted-foreground/80">{lede}</p>}
            </div>
            {!atHome && browser?.setRegion ? <Button size="sm" variant="outline" disabled={working || regionBusy || speciesLoading}
              aria-label={t("Folder bird region")} onClick={() => folderPath && setRegionPrompt({ folder: folderPath })}>
              {t("Bird region")}: {species?.confirmed ? t(species.region) : t("Choose…")}
            </Button> : null}
            <div className="ml-auto flex flex-wrap items-center gap-2.5">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="rounded-full"
                    onClick={() => undo()}
                    disabled={atHome || undoStack.length === 0 || moving || pendingTrash !== null}
                  >
                    <Undo2 />
                    {t("Undo")}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{t("Undo the last review change · {shortcut}", { shortcut: keyLabel("undo") })}</TooltipContent>
              </Tooltip>
              {!atHome ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="rounded-full text-destructive hover:text-destructive"
                  onClick={() => void requestTrash()}
                  disabled={!browser || working || pendingTrash !== null || trashCount === 0}
                >
                  <Trash2 />
                  {moving ? t("Moving…") : inPhotos ? t("Delete marked from Photos") : t("Move marked to Trash")}
                </Button>
              ) : null}
            </div>
          </header>
          {!atHome ? (
            <div className="flex flex-wrap items-center gap-2 px-[22px] pt-2.5 pb-3" role="toolbar" aria-label={t("Browse photos")}>
              <div className="relative w-[220px]">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
                <TextFieldMenu>
                  <Input
                    type="search"
                    aria-label={t("Search photos")}
                    placeholder={t("Search files or birds")}
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    className="h-8 rounded-full bg-card pl-8 text-[13px]"
                  />
                </TextFieldMenu>
              </div>
              {((!burstView && grouping === "none") || view.kind === "burst") && <Select value={activeSort} onValueChange={value => view.kind === "burst" ? setBurstSort(value as SortOrder) : updateSettings({ sort: value as SortOrder })}>
                <SelectTrigger size="sm" aria-label={t("Sort photos")} className="h-8 w-auto justify-start gap-1.5 rounded-full bg-card text-[13px]">
                  <ArrowDownWideNarrow className="text-muted-foreground" />
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" align="start">
                  <SelectItem value="name">{t(view.kind === "burst" ? "Best frame first" : "Filename")}</SelectItem>
                  <SelectItem value="date">{t("Date taken: newest first")}</SelectItem>
                  <SelectItem value="date_asc">{t("Date taken: oldest first")}</SelectItem>
                  {view.kind !== "burst" && <>
                    <SelectItem value="size">{t("Largest first")}</SelectItem>
                    <SelectItem value="rating">{t("Highest rated")}</SelectItem>
                    <SelectItem value="quality">{t("Best quality")}</SelectItem>
                  </>}
                </SelectContent>
              </Select>}
              {!burstView && <>
                <Select value={grouping} onValueChange={value => {
                  const next = value as PhotoGrouping;
                  updateSettings({ grouping: next, groupSort: next === "none" ? "default" : resolveGroupSort(next, groupSort) });
                }}>
                  <SelectTrigger size="sm" aria-label={t("Group photos")} className="h-8 w-auto rounded-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">{t("No grouping")}</SelectItem>
                    <SelectItem value="date">{t("Group by date")}</SelectItem>
                    <SelectItem value="rating">{t("Group by rating")}</SelectItem>
                    <SelectSeparator />
                    <SelectItem value="order">{t("Group by order")}</SelectItem>
                    <SelectItem value="family">{t("Group by family")}</SelectItem>
                    <SelectItem value="genus">{t("Group by genus")}</SelectItem>
                    <SelectItem value="species">{t("Group by species")}</SelectItem>
                  </SelectContent>
                </Select>
                {grouping !== "none" && <>
                  <Select value={groupSort === "taxonomy" ? "taxonomy_asc" : `${groupSort}_${groupDirection}`} onValueChange={value => {
                    const [metric, direction] = value.split("_");
                    updateSettings({ groupSort: metric as GroupSort, groupDirection: direction as Direction });
                  }}>
                    <SelectTrigger size="sm" aria-label={t("Sort groups")} className="h-8 w-auto rounded-full"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {grouping === "rating" && <>
                        <SelectItem value="rating_desc">{t("Group rating: highest first")}</SelectItem>
                        <SelectItem value="rating_asc">{t("Group rating: lowest first")}</SelectItem>
                      </>}
                      {grouping === "date" && <>
                        <SelectItem value="date_desc">{t("Group time: newest first")}</SelectItem>
                        <SelectItem value="date_asc">{t("Group time: oldest first")}</SelectItem>
                      </>}
                      {taxonomicGrouping(grouping) && <SelectItem value="taxonomy_asc">{t("Taxonomic order")}</SelectItem>}
                      <SelectItem value="count_desc">{t("Photo count: most first")}</SelectItem>
                      <SelectItem value="count_asc">{t("Photo count: fewest first")}</SelectItem>
                    </SelectContent>
                  </Select>
                  <Select value={`${withinSort}_${withinDirection}`} onValueChange={value => {
                    const [metric, direction] = value.split("_");
                    setPreviousPositions(metric === "qualityScore" || metric === "focusScore"
                      ? new Map(visible.paths?.map((path, index) => [path, index]))
                      : undefined);
                    updateSettings({ withinSort: metric as WithinSort, withinDirection: direction as Direction });
                  }}>
                    <SelectTrigger size="sm" aria-label={t("Sort within groups")} className="h-8 w-auto rounded-full"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="date_desc">{t("Within groups: newest first")}</SelectItem>
                      <SelectItem value="date_asc">{t("Within groups: oldest first")}</SelectItem>
                      <SelectItem value="rating_desc">{t("Within groups: highest rated first")}</SelectItem>
                      <SelectItem value="rating_asc">{t("Within groups: lowest rated first")}</SelectItem>
                      <SelectItem value="qualityScore_desc">{t("Within groups: highest technical score first")}</SelectItem>
                      <SelectItem value="focusScore_desc">{t("Within groups: highest sharpness first")}</SelectItem>
                    </SelectContent>
                  </Select>
                </>}
              </>}
              <DateFilter
                range={dateRange}
                newest={sortedDays[0]}
                oldest={sortedDays[sortedDays.length - 1]}
                onChange={(range) => {
                  if (range) feature("dateAlbums");
                  setDateRange(range);
                }}
              />
              <div role="radiogroup" aria-label={t("Grid density")} className="flex h-8 items-center gap-px rounded-full border bg-card p-[3px]">
                {DENSITIES.map(({ width, label, icon: Icon }) => (
                  <button
                    key={width}
                    type="button"
                    role="radio"
                    aria-checked={density === width}
                    aria-label={t(label)}
                    title={t(label)}
                    onClick={() => setDensity(width)}
                    className={cn(
                      "grid h-full w-8 place-items-center rounded-full text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50",
                      density === width && "bg-secondary text-primary hover:text-primary",
                    )}
                  >
                    <Icon className="size-[15px]" strokeWidth={1.8} />
                  </button>
                ))}
              </div>
              {!burstView && view.kind !== "recommendedDelete" && bursts.length > 0 ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-pressed={preferences.collapseBursts}
                  className={cn("h-8 rounded-full bg-card text-[13px]", preferences.collapseBursts && "border-primary text-primary")}
                  onClick={() => updateSettings({ collapseBursts: !preferences.collapseBursts })}
                  title={t("Show each burst as one card")}
                >
                  <Layers />
                  {t("Collapse bursts")}
                </Button>
              ) : null}
              {selectedCount >= 2 ? (
                <Button type="button" size="sm" className="h-8 rounded-full text-[13px]" onClick={compareSelected}>
                  <Columns2 />
                  {t("Compare {count}", { count: selectedCount })}
                </Button>
              ) : null}
              {view.kind === "recommendedDelete" || suggestedForTrash > 0 ? (
                <Button type="button" variant="outline" size="sm" className="h-8 rounded-full bg-card text-[13px]" disabled={working} onClick={markRecommendedForTrash}>
                  <Trash2 />
                  {view.kind === "recommendedDelete" ? t("Mark all for Trash") : t("Add suggested photos ({count})", { count: suggestedForTrash })}
                </Button>
              ) : null}
              {burstView && bursts.length > 0 ? (
                <>
                  {view.kind === "burst" ? (
                    <Button type="button" variant="ghost" size="sm" className="h-8" onClick={() => chooseView({ kind: "bursts" })}>
                      ← {t("All bursts")}
                    </Button>
                  ) : null}
                  <Button type="button" variant="outline" size="sm" className="h-8 rounded-full bg-card text-[13px]" disabled={!picking && (busy || moving || identifying)} onClick={() => void pickBestFrames()}>
                    <Wand2 />
                    {picking ? t("Stop") : t("Pick best frames")}
                  </Button>
                  {view.kind === "burst" && window.still?.livePhotoDialog && browser?.preview && (burstIndex.bursts.find((burst) => burst.id === view.id)?.frames.length ?? 0) > 1 ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-8 rounded-full bg-card text-[13px]"
                      title={t("Play this burst as one Live Photo, on a share card")}
                      onClick={() => void openShare(burstIndex.cover.get(view.id), true)}
                    >
                      <CircleDot />
                      {t("Make Live Photo…")}
                    </Button>
                  ) : null}
                  <Button type="button" variant="outline" size="sm" className="h-8 rounded-full bg-card text-[13px] text-destructive hover:text-destructive" disabled={working || burstIndex.best.size === 0} onClick={markOthersForTrash}>
                    <Trash2 />
                    {t("Mark others for Trash")}
                  </Button>
                </>
              ) : null}
              {filtered && (visible.count > 0 || dateRange !== null) ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 rounded-full text-[13px] text-primary hover:text-primary"
                  title={t("Show every photo in this view again")}
                  onClick={clearFilters}
                >
                  <FilterX />
                  {t("Clear filters")}
                </Button>
              ) : null}
            </div>
          ) : null}
          {!atHome && scanFilter ? (
            <div
              role="group"
              aria-label={t("Scan filter")}
              data-testid="scan-filter-status"
              className="mx-[22px] mb-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-primary/25 bg-card px-3 py-2 text-[12.5px]"
            >
              <CalendarClock className="size-4 shrink-0 text-primary" strokeWidth={1.8} aria-hidden="true" />
              <p className="min-w-0 flex-1">
                <span className="font-medium">{scanFilterLabel(scanFilter, library)}</span>
                <span className="text-muted-foreground"> · {t("Photos outside these dates were not scanned.")}</span>
              </p>
              <Button type="button" variant="outline" size="xs" className="rounded-full" disabled={!canReload} onClick={() => setScanFilterOpen(true)}>
                {t("Change")}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="rounded-full text-primary hover:text-primary"
                disabled={!canReload}
                onClick={() => { if (folderPath) void loadFolder(folderPath, undefined, undefined, undefined, null); }}
              >
                {t("Clear and scan all")}
              </Button>
            </div>
          ) : null}
          {!atHome && stoppedScan && !scanning ? (
            <div
              role="group"
              aria-label={t("Scan stopped")}
              data-testid="scan-stopped-status"
              className="mx-[22px] mb-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-primary/25 bg-card px-3 py-2 text-[12.5px]"
            >
              <CirclePause className="size-4 shrink-0 text-primary" strokeWidth={1.8} aria-hidden="true" />
              <p className="min-w-0 flex-1">
                <span className="font-medium">{t("Scanning was stopped.")}</span>
                <span className="text-muted-foreground"> · {plural(stoppedScan.unscanned, "{count} photo in this folder has not been scanned yet.", "{count} photos in this folder have not been scanned yet.")}</span>
              </p>
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="rounded-full"
                disabled={!canReload}
                onClick={() => { if (folderPath) void loadFolder(folderPath, undefined, stoppedScan.analysis); }}
              >
                {t("Scan the rest")}
              </Button>
            </div>
          ) : null}
          {!noticeInPreview && noticeBanner}
          {(revealAlert || message) ? (
            <p className="mx-[22px] mb-3 rounded-lg border border-destructive/30 bg-destructive/[0.07] px-3 py-2 text-[12.5px] whitespace-pre-wrap text-destructive" role="alert">
              {revealAlert ? t(revealAlert) : message}
            </p>
          ) : null}
          {scanning ? (
            <ScanStatus
              key={scanning.path}
              folder={folderTitle(scanning.path)}
              progress={scanning.progress}
              showing={showingScan}
              stopping={stoppingScan}
              onCancel={browser?.cancelScan ? cancelScan : undefined}
            />
          ) : null}
          {atHome ? (
            <p className="sr-only" data-testid="focus-summary">
              {focusSummary(visible)}
            </p>
          ) : null}
          {atHome ? (
            <WelcomeView
              canOpen={canChooseFolder}
              onOpen={() => void chooseFolder()}
              onOpenRecent={(path) => { if (canChooseFolder) void openFolder(path); }}
              onImportPhotos={window.still?.platform === "darwin" ? () => void importPhotos() : undefined}
              onOpenPhotos={onOpenPhotos}
              onConnectServer={window.still ? () => setConnectOpen(true) : undefined}
              onGettingStarted={() => openGuide("tour")}
            />
          ) : (
            <>
              {visible.count === 0 && search.trim() ? (
                <div className="flex items-center gap-3 px-[22px] text-[13px] text-muted-foreground">
                  <p role="status">{t("No photos match your search.")}</p>
                  <Button variant="outline" size="sm" onClick={() => setSearch("")}>{t("Clear search")}</Button>
                </div>
              ) : state.count === 0 ? (
                <p className="px-[22px] text-[13px] text-muted-foreground" role={scanFilter ? "status" : undefined}>
                  {scanFilter ? t("No photos match the scan filter. Change its dates, or clear it to scan everything.") : t("No photos in this folder.")}
                </p>
              ) : visible.count === 0 ? (
                <p className="px-[22px] text-[13px] text-muted-foreground">
                  {filtered ? t("No photos match the search or date filter.") : t("No photos in this view.")}
                </p>
              ) : null}
              {visible.count === 0 ? <div className="flex-1" /> : (
                <PhotoGrid
                  state={visible}
                  minimumWidth={density}
                  onColumnsChange={onColumnsChange}
                  onReviewKey={onReviewKey}
                  thumbnails={thumbnails}
                  thumbnailErrors={thumbnailErrors}
                  birds={birds}
                  files={files}
                  onNeedThumbnail={onNeedThumbnail}
                  onSelectPaths={selectPaths}
                  onSelectIndex={selectPhoto}
                  onToggleSelected={toggleSelected}
                  onToggleKeep={(index) => reviewAt(index, { mark: visible.marks[index] === "keep" ? "none" : "keep" })}
                  onToggleTrash={(index) => reviewAt(index, { mark: visible.marks[index] === "trash" ? "none" : "trash" })}
                  onRate={(index, rating) => reviewAt(index, { rating })}
                  onPreview={previewPhoto}
                  onInspect={selectPhoto}
                  onFocusIndex={focusPhoto}
                  onReveal={browser?.reveal && !inPhotos ? (path) => void revealPhoto(path) : undefined}
                  onCopyPath={browser?.copyText && !inPhotos ? (path) => void runBridge(() => browser.copyText!(path), t("Copied the file path.")) : undefined}
                  onOpenLink={browser?.openExternal ? (url) => void runBridge(() => browser.openExternal!(url)) : undefined}
                  onChooseSpecies={browser?.selectSpecies && !scanning ? openSpeciesPicker : undefined}
                  onEdit={browser?.exportEdit && window.still && !scanning ? openEditor : undefined}
                  onExternalEditor={window.still && !inPhotos ? (path) => void openExternal(path) : undefined}
                  onShare={window.still ? (path) => void openShare(path) : undefined}
                  onLivePhoto={window.still?.livePhotoDialog && browser?.preview ? (path) => void openShare(path, true) : undefined}
                  onCompare={compareSelected}
                  guide={hasFieldGuide ? guideIndex : null}
                  newBirdBadges={preferences.fieldGuideBadges}
                  onCollect={hasFieldGuide ? (path) => void addToGuide(path) : undefined}
                  onShowInGuide={hasFieldGuide ? (path) => birds[path] && openFieldGuide(insightKey(birds[path])) : undefined}
                  selectedCount={selectedCount}
                  onOpenBurst={view.kind === "burst" ? undefined : (id) => chooseView({ kind: "burst", id })}
                  bursts={burstIndex}
                  collapsedBursts={showBurstCovers(view, options)}
                  canReview={canReview}
                  autoFocus
                  focusToken={focusToken}
                />
              )}
              {/* Status bar: the photo in focus on the left, the keys that review it on the right. */}
              <footer className="@container flex items-center gap-3 border-t px-[22px] py-1.5 text-[11.5px] text-muted-foreground">
                <p className="min-w-0 flex-1 truncate tabular-nums" data-testid="focus-summary">
                  {focusSummary(visible)}
                </p>
                <ul className="hidden shrink-0 items-center gap-3 @2xl:flex" aria-label={t("Keyboard shortcuts")}>
                  {[
                    ["Space", t("Preview")],
                    ["K", t("Favorite")],
                    [keyLabel("trash"), t("Trash")],
                    ["1–5", t("Rate")],
                    [keyLabel("undo"), t("Undo")],
                  ].map(([key, action]) => (
                    <li key={key} className="flex items-center gap-1.5">
                      <kbd className="rounded border bg-card px-1.5 py-px font-sans text-[10.5px] font-medium text-foreground/80">{key}</kbd>
                      {action}
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  className="grid size-6 shrink-0 place-items-center rounded outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
                  aria-label={t("All keyboard shortcuts")}
                  title={t("All keyboard shortcuts")}
                  onClick={() => openGuide("shortcuts")}
                >
                  <Keyboard className="size-3.5" />
                </button>
              </footer>
            </>
          )}
          </div>
          {dropping ? (
            <div className="pointer-events-none absolute inset-3 z-30 grid place-items-center rounded-2xl border-2 border-dashed border-primary bg-background/85">
              <p className="text-[15px] font-semibold text-primary">{t("Drop a folder to open it")}</p>
            </div>
          ) : null}
        </main>
        {showInspector && !state.preview ? inspector : null}
      </div>
      {previewOpen ? (
        <PhotoPreview
          notice={noticeInPreview && noticeBanner}
          details={inspector}
          name={previewName ?? t("Photo")}
          path={focusPath}
          rating={state.ratings[state.focus] ?? 0}
          mark={state.marks[state.focus] ?? "none"}
          src={previewSrc}
          status={previewStatus}
          loadRegion={browser?.regionPreview}
          insight={previewPath ? birds[previewPath] : undefined}
          video={focusVideo}
          onClose={() => setState((current) => (current.preview ? { ...current, preview: false } : current))}
          onReviewKey={onReviewKey}
          alert={revealAlert ? t(revealAlert) : undefined}
          onDismissAlert={() => setRevealFailure(null)}
          {...(visibleIndex >= 0 ? { ...browsing, ...photoActions } : {})}
        />
      ) : null}
      {comparison && comparisonPhotos.length >= 2 ? (
        <ComparisonView
          comparison={comparison}
          photos={comparisonPhotos}
          loadRegion={browser?.regionPreview}
          loadPreview={loadPreviewUrl}
          loadDetails={browser?.photoDetails}
          canReview={canReview}
          onHide={(path) => setComparison((current) => (current ? hideInComparison(current, path) : current))}
          onShowAll={() => setComparison((current) => (current ? { ...current, hidden: [] } : current))}
          onRate={(path, rating) => reviewPath(path, { rating })}
          onToggleKeep={(path) => {
            const index = state.paths?.indexOf(path) ?? -1;
            reviewPath(path, { mark: state.marks[index] === "keep" ? "none" : "keep" });
          }}
          onToggleTrash={(path) => {
            const index = state.paths?.indexOf(path) ?? -1;
            reviewPath(path, { mark: state.marks[index] === "trash" ? "none" : "trash" });
          }}
          onClose={() => setComparison(null)}
        />
      ) : null}
      {editorPath ? (
        <PhotoEditor
          key={editorPath}
          name={baseName(editorPath)}
          src={editorSrc}
          birdBox={birds[editorPath]?.birdBox}
          onDetectBird={browser?.identifyPhoto ? async () => {
            const insight = await browser.identifyPhoto!(editorPath, "best", folderRef.current ? { folder: folderRef.current } : undefined);
            return insight.birdBox ?? null;
          } : undefined}
          original={editorFile?.width && editorFile?.height ? { width: editorFile.width, height: editorFile.height } : null}
          inPhotos={inPhotos}
          saveInSameFolder={preferences.editSaveInSameFolder}
          onSaveInSameFolderChange={(editSaveInSameFolder) => updateSettings({ editSaveInSameFolder })}
          saving={editorSaving}
          error={editorError}
          onSave={(edit, format, filename) => void saveEdit(edit, format, filename)}
          onSaveAs={window.still?.saveDialog ? (edit, format, filename) => void saveEditAs(edit, format, filename) : undefined}
          onOverwrite={!inPhotos ? (edit, format) => void overwriteEdit(edit, format) : undefined}
          onClose={() => setEditorPath(null)}
        />
      ) : null}
      {sharePath ? (
        <ShareDialog
          key={sharePath}
          name={baseName(sharePath)}
          src={shareSrc}
          facts={shareFacts}
          busy={shareBusy}
          error={shareError}
          live={shareLive}
          onSave={(canvas) => void saveShare(canvas)}
          onCopy={(canvas) => void copyShare(canvas)}
          onSaveLive={(render) => void saveLiveShare(render)}
          onSaveLiveToPhotos={window.still?.livePhotoToPhotos ? (render) => void saveLiveShareToPhotos(render) : undefined}
          onClose={() => {
            ++shareRequest.current;
            setSharePath(null);
          }}
        />
      ) : null}
      <SpeciesPicker
        open={pickerPath !== null}
        photoName={pickerPath ? baseName(pickerPath) : ""}
        list={species}
        loading={speciesLoading}
        error={speciesError}
        insight={pickerInsight}
        saving={savingSpecies}
        onChoose={(code) => void chooseSpecies(code)}
        onClear={() => void clearSpecies()}
        onClose={() => setPickerPath(null)}
      />
      {PHONE_SHARING_AVAILABLE && window.still ? (
        <MobileSharingDialog
          open={mobileOpen}
          onClose={() => setMobileOpen(false)}
          onStateChange={(mobile) => setConnectedPhone(mobile.paired && mobile.device ? mobile.device.name ?? "" : null)}
        />
      ) : null}
      {firstOpen && <FirstOpenScanDialog key={firstOpen.ticket} info={firstOpen.info} species={species}
        onClose={() => { ++openIntent.current; setFirstOpen(null); }}
        onScan={(analysis, timeFilter) => {
          if (firstOpen.ticket === openIntent.current) void loadFolder(firstOpen.path, undefined, analysis, firstOpen.notice, timeFilter ?? null);
        }}
      />}
      <ScanFilterDialog
        open={scanFilterOpen && canReload}
        folder={folderPath ? folderTitle(folderPath) : ""}
        source={library}
        current={scanFilter}
        onScan={(filter) => { if (folderPath) void loadFolder(folderPath, undefined, undefined, undefined, filter); }}
        onScanAll={() => { if (folderPath) void loadFolder(folderPath, undefined, undefined, undefined, null); }}
        onClose={() => setScanFilterOpen(false)}
      />
      <FolderRegionDialog
        open={regionPrompt !== null}
        folder={regionPrompt?.folder ?? ""}
        species={species}
        busy={regionBusy}
        identifying={Boolean(regionPrompt?.goal)}
        error={regionError ?? speciesError}
        onConfirm={(region) => void confirmFolderRegion(region)}
        onClose={() => setRegionPrompt(null)}
      />
      <BirdModelsDialog
        open={modelsPrompt !== null}
        onClose={() => setModelsPrompt(null)}
        onInstalled={() => {
          const goal = modelsPrompt?.goal;
          setModelsPrompt(null);
          setModelsInstalled((count) => count + 1);
          if (goal) void runSmartRecognition(goal);
        }}
      />
      <SettingsDialog
        open={settingsOpen}
        species={species}
        modelsInstalled={modelsInstalled}
        onDownloadModels={() => setModelsPrompt({})}
        onChooseEditor={window.still ? () => void chooseEditor() : undefined}
        onClose={() => setSettingsOpen(false)}
      />
      <NewBirdsDialog
        birds={newBirdsPrompt}
        thumbnails={thumbnails}
        onNeedThumbnail={onNeedThumbnail}
        busy={collecting}
        onCollect={(paths) => void collectNewBirds(paths)}
        onClose={(silence) => {
          if (silence) updateSettings({ fieldGuidePrompt: false });
          setNewBirdsPrompt(null);
        }}
      />
      <ReplaceDialog
        species={replacePrompt ? guideIndex.species.get(replacePrompt.key) ?? null : null}
        candidate={replacePrompt ? { name: baseName(replacePrompt.path), picture: thumbnails[replacePrompt.path] } : null}
        busy={collecting}
        onReplace={(photo) => void replaceInGuide(photo)}
        onClose={() => setReplacePrompt(null)}
      />
      <FieldGuideToast toast={guideToast} onOpen={(key) => openFieldGuide(key)} onDismiss={dismissGuideToast} />
      <GettingStarted
        open={guideOpen}
        page={guidePage}
        onClose={() => setGuideOpen(false)}
        onFeedback={browser?.openExternal ? () => void runBridge(() => browser.openExternal!("https://stillbird.app/feedback")) : undefined}
      />
      {window.still ? (
        <ConnectServerDialog
          open={connectOpen}
          connecting={connecting}
          error={connectError}
          platform={window.still.platform}
          onConnect={(address) => void connectServer(address)}
          onCancel={() => {
            setConnectOpen(false);
            setConnectError(null);
          }}
        />
      ) : null}
      <PhotosAlbumDialog
        state={albumPicker}
        opening={openingAlbum}
        onOpen={(album, timeFilter) => void openAlbum(album, timeFilter)}
        onAllow={() => void openPhotosLibrary(true)}
        onRetry={() => void openPhotosLibrary()}
        onClose={() => setAlbumPicker(null)}
      />
      <OrganizeTaxonomyDialog
        open={taxonomySort !== null}
        sort={taxonomySort}
        onSortChange={setTaxonomySort}
        busy={moving}
        plan={planByTaxonomy}
        library={library ?? undefined}
        onConfirm={(plan) => void confirmTaxonomyOrganize(plan)}
        onCancel={() => setTaxonomySort(null)}
      />
      <AlertDialog
        open={pendingOrganize !== null}
        onOpenChange={(open) => {
          if (!open && !moving) setPendingOrganize(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {!pendingOrganize
                ? null
                : pendingOrganize.library === "photos"
                  ? plural(pendingOrganize.files.length, "Add {count} item to date albums in Photos?", "Add {count} items to date albums in Photos?")
                  : plural(pendingOrganize.files.length, "Organize {count} file by date?", "Organize {count} files by date?")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pendingOrganize?.library === "photos"
                ? t(
                    "Each item joins an album named for the day it was taken, such as 2024-05-01, in a Still Bird folder in Photos: {folders} albums in all. An item can be in many albums, so nothing is moved, copied, or deleted, and Undo takes the items out again.",
                    { folders: pendingOrganize.folders },
                  )
                : pendingOrganize
                ? t(
                    "Files move into {folders} folders named for the day each was taken, such as 2024-05-01, directly inside this folder. Files without a capture date use their modification date. Nothing is copied, replaced, or deleted, and Undo moves them back.",
                    { folders: pendingOrganize.folders },
                  )
                : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={moving} className="rounded-full">
              {t("Cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={moving}
              className="rounded-full"
              onClick={(event) => {
                event.preventDefault();
                void confirmOrganize();
              }}
            >
              {t("Organize")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog
        open={pendingTrash !== null}
        onOpenChange={(open) => {
          if (!open && !moving) setPendingTrash(null);
        }}
      >
        <AlertDialogContent aria-labelledby="trash-title">
          <AlertDialogHeader>
            <AlertDialogTitle id="trash-title">{pendingTrash?.title}</AlertDialogTitle>
            <AlertDialogDescription className="whitespace-pre-wrap">{pendingTrash?.message}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={moving} className="rounded-full">
              {t("Cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={moving}
              className={cn("rounded-full")}
              onClick={(event) => {
                event.preventDefault();
                void confirmTrash();
              }}
            >
              {pendingTrash?.action}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
