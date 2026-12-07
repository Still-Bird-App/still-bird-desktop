import { useEffect, useMemo, useState } from "react";
import { Clapperboard, Heart, Images, Layers, LibraryBig, LoaderCircle, Search, ShieldCheck, Sparkles, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { t } from "@/lib/i18n";
import { photoCountLabel } from "@/model/browse";
import { draftFilter, draftIncomplete, scanFilterDraft, type ScanTimeFilter } from "@/model/scanFilter";
import { ScanTimeFilterFields } from "@/components/ScanTimeFilterFields";
import type { PhotosAlbum, PhotosAlbumRole } from "../../../shared/photosLibrary";
import { PHOTOS_SCAN_FIELDS } from "../../../shared/scanFilter";

export type PhotosAlbumsState =
  /** macOS has not asked about Photos yet: what its prompt is for is said first. */
  | { status: "permission" }
  /** `asking`: macOS's prompt is up, and the list waits for the answer. */
  | { status: "loading"; asking?: boolean }
  | { status: "error"; message: string }
  /** `limited`: macOS shows Still Bird only the photos the person selected. */
  | { status: "ready"; albums: PhotosAlbum[]; limited?: boolean };

type PhotosAlbumDialogProps = {
  state: PhotosAlbumsState | null;
  /** An album is being opened; the list waits. */
  opening?: boolean;
  /** `timeFilter` is passed only when the album is to be narrowed to some dates. */
  onOpen: (album: PhotosAlbum, timeFilter?: ScanTimeFilter) => void;
  /** Go on from the note about access to macOS's own prompt. */
  onAllow: () => void;
  onRetry: () => void;
  onClose: () => void;
};

const ROLE_ICONS: Record<PhotosAlbumRole, LucideIcon> = {
  library: LibraryBig,
  favorites: Heart,
  recentlyAdded: Sparkles,
  bursts: Layers,
  videos: Clapperboard,
};

/** Choose an album of the Mac's Photos library to browse in place. */
export function PhotosAlbumDialog({ state, opening = false, onOpen, onAllow, onRetry, onClose }: PhotosAlbumDialogProps) {
  const [search, setSearch] = useState("");
  const [timeDraft, setTimeDraft] = useState(() => scanFilterDraft(null, PHOTOS_SCAN_FIELDS));
  // The filter is for one opening: the next time the list is shown it is off again.
  const closed = state === null;
  useEffect(() => {
    if (closed) setTimeDraft(scanFilterDraft(null, PHOTOS_SCAN_FIELDS));
  }, [closed]);
  const timeFilter = draftFilter(timeDraft);
  const needsDates = draftIncomplete(timeDraft);
  const albums = state?.status === "ready" ? state.albums : [];
  const shown = useMemo(() => {
    const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) return albums;
    return albums.filter((album) => {
      const text = `${album.title} ${album.folder ?? ""}`.toLowerCase();
      return words.every((word) => text.includes(word));
    });
  }, [albums, search]);
  const smart = shown.filter((album) => album.kind === "smart");
  const mine = shown.filter((album) => album.kind !== "smart");

  function rows(list: PhotosAlbum[]) {
    return list.map((album) => {
      const Icon = (album.role && ROLE_ICONS[album.role]) || Images;
      return (
        <li key={album.id}>
          <button
            type="button"
            disabled={opening || needsDates || album.count === 0}
            onClick={() => (timeFilter ? onOpen(album, timeFilter) : onOpen(album))}
            className="flex w-full min-w-0 items-center gap-3 rounded-lg px-2.5 py-2 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50 disabled:hover:bg-transparent"
          >
            <Icon className="size-[18px] shrink-0 text-primary" strokeWidth={1.7} aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium">{album.title || t("Untitled album")}</span>
              {album.folder ? <span className="block truncate text-[11.5px] text-muted-foreground">{album.folder}</span> : null}
            </span>
            <span className="shrink-0 text-[12px] tabular-nums text-muted-foreground">
              {photoCountLabel(album.count)}
            </span>
          </button>
        </li>
      );
    });
  }

  return (
    <Dialog open={state !== null} onOpenChange={(next) => (next || opening ? undefined : onClose())}>
      <DialogContent sizeKey="photos-albums" className="flex max-h-[min(700px,calc(100vh-6rem))] flex-col sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Images className="size-4 text-primary" />
            {t("Open Photos Library")}
          </DialogTitle>
          <DialogDescription>
            {t("Browse an album where it is. Nothing is copied or moved. Favorites stay in step with Photos; ratings, Trash marks, and bird results are kept in Still Bird.")}
          </DialogDescription>
        </DialogHeader>
        {state?.status === "permission" ? (
          <section aria-labelledby="photos-access-title" className="flex items-start gap-3 rounded-xl border bg-card px-4 py-3.5" data-testid="photos-access-note">
            <ShieldCheck className="mt-0.5 size-5 shrink-0 text-primary" strokeWidth={1.7} aria-hidden="true" />
            <div className="min-w-0 space-y-1.5 text-[12.5px]">
              <h3 id="photos-access-title" className="text-[13.5px] font-semibold">{t("Allow full access to Photos")}</h3>
              <p>{t("macOS asks next whether Still Bird may use your Photos library. Choose “Allow Full Access”, so every album and photo can be browsed and organized here.")}</p>
              <p className="text-muted-foreground">{t("Your photos stay on this Mac. Still Bird never uploads them.")}</p>
            </div>
          </section>
        ) : null}
        {state?.status === "loading" ? (
          <div className="flex items-center gap-3 py-6" role="status">
            <LoaderCircle className="size-4 shrink-0 animate-spin text-primary motion-reduce:animate-none" aria-hidden="true" />
            <div>
              <p className="text-[13px] font-medium">{t("Reading your albums from Photos…")}</p>
              {state.asking ? (
                <p className="text-[12px] text-muted-foreground">{t("macOS is asking about your Photos library. Choose “Allow Full Access”.")}</p>
              ) : null}
            </div>
          </div>
        ) : null}
        {state?.status === "error" ? (
          <div className="flex flex-col items-start gap-3 py-2">
            <p className="rounded-md bg-destructive/10 px-2.5 py-2 text-[12.5px] text-destructive" role="alert">
              {t(state.message)}
            </p>
            <Button type="button" variant="outline" size="sm" className="rounded-full" onClick={onRetry}>
              {t("Try again")}
            </Button>
          </div>
        ) : null}
        {state?.status === "ready" ? (
          <>
            {state.limited ? (
              <p className="rounded-md bg-muted px-2.5 py-2 text-[12.5px]" role="note">
                {t("Still Bird can see only the photos you selected. To browse and organize all of them, choose Full Access for Still Bird in System Settings › Privacy & Security › Photos.")}
              </p>
            ) : null}
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                type="search"
                autoFocus
                aria-label={t("Search albums")}
                placeholder={t("Search albums")}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                className="h-8 pl-8 text-[13px]"
              />
            </div>
            {/* The filter scrolls with the albums, so a short window still reaches every album. */}
            <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1" data-testid="photos-albums">
              <ScanTimeFilterFields id="photos-album-scan" fields={PHOTOS_SCAN_FIELDS} source="photos" draft={timeDraft} onChange={setTimeDraft} disabled={opening} className="mb-2" />
              {albums.length === 0 ? (
                <p className="py-4 text-[12.5px] text-muted-foreground">{t("Photos has no albums to open.")}</p>
              ) : shown.length === 0 ? (
                <p className="py-4 text-[12.5px] text-muted-foreground" role="status">{t("No albums match your search.")}</p>
              ) : null}
              {smart.length > 0 ? (
                <section aria-label={t("Kept by Photos")}>
                  <h3 className="eyebrow px-2.5 pt-1 pb-1 text-muted-foreground">{t("Kept by Photos")}</h3>
                  <ul className="flex flex-col gap-0.5">{rows(smart)}</ul>
                </section>
              ) : null}
              {mine.length > 0 ? (
                <section aria-label={t("My Albums")} className={smart.length > 0 ? "mt-3" : undefined}>
                  <h3 className="eyebrow px-2.5 pt-1 pb-1 text-muted-foreground">{t("My Albums")}</h3>
                  <ul className="flex flex-col gap-0.5">{rows(mine)}</ul>
                </section>
              ) : null}
            </div>
            <p className="text-[11.5px] text-muted-foreground">
              {t("Photos kept only in iCloud download when you identify, zoom to 1:1, or edit them.")}
            </p>
          </>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" disabled={opening} onClick={onClose}>
            {t("Cancel")}
          </Button>
          {state?.status === "permission" ? (
            <Button type="button" autoFocus onClick={onAllow}>
              {t("Continue")}
            </Button>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
