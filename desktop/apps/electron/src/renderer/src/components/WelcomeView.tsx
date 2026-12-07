import type { ReactNode } from "react";
import { CircleHelp, FolderOpen, Images, Lock, Server, ShieldCheck, X } from "lucide-react";
import { isPhotosAlbumFolder } from "../../../shared/photosLibrary";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { updateSettings, useSettings } from "@/lib/settings";
import { keyLabel } from "@/lib/platform";

type WelcomeViewProps = {
  canOpen: boolean;
  onOpen: () => void;
  onOpenRecent?: (path: string) => void;
  onImportPhotos?: () => void;
  /** Browse the Mac's Photos library in place. */
  onOpenPhotos?: () => void;
  onConnectServer?: () => void;
  onGettingStarted?: () => void;
};

export function WelcomeView({ canOpen, onOpen, onOpenRecent, onImportPhotos, onOpenPhotos, onConnectServer, onGettingStarted }: WelcomeViewProps) {
  const { recentFolders } = useSettings();
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-[22px] pb-8">
      <div className="mx-auto flex max-w-[980px] flex-col gap-5 pt-2">
        {recentFolders.length > 0 && onOpenRecent ? (
          <section aria-label={t("Recent folders")} className="rounded-2xl border bg-card px-6 py-5">
            <h2 className="text-[14px] font-semibold">{t("Recent folders")}</h2>
            <ul className="mt-3 grid grid-cols-2 gap-2">
              {recentFolders.map((path) => {
                const name = path.split(/[\\/]/).filter(Boolean).pop() || path;
                const album = isPhotosAlbumFolder(path);
                return (
                  <li key={path} className="flex min-w-0 items-center gap-1 rounded-lg border bg-background">
                    <button type="button" disabled={!canOpen} onClick={() => onOpenRecent(path)} title={album ? t("An album in your Photos library") : path}
                      className="flex min-w-0 flex-1 items-center gap-3 rounded-lg p-3 text-left hover:bg-accent disabled:opacity-50">
                      {album ? <Images className="size-5 shrink-0 text-primary" /> : <FolderOpen className="size-5 shrink-0 text-primary" />}
                      <span className="min-w-0">
                        <span className="block truncate text-[13px] font-medium">{name}</span>
                        <span className="block truncate text-[11.5px] text-muted-foreground">{album ? t("Photos library") : path}</span>
                      </span>
                    </button>
                    <button type="button" className="mr-2 grid size-7 shrink-0 place-items-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
                      aria-label={t("Remove {folder} from recent folders", { folder: album ? name : path })}
                      title={t("Remove from history")}
                      onClick={() => updateSettings({ recentFolders: recentFolders.filter((folder) => folder !== path) })}>
                      <X className="size-3.5" />
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}
        <div className="grid grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)] items-center gap-8 rounded-2xl border bg-card px-9 py-9">
          <div>
            <p className="eyebrow flex items-center gap-1.5 text-primary">
              <span aria-hidden="true">⌖</span>{t("A field guide to your photos")}
            </p>
            <h1 className="mt-3 text-[40px] leading-[1.05] font-semibold tracking-[-0.035em]">
              {t("Every bird.")}
              <br />
              {t("A story to keep.")}
            </h1>
            <p className="mt-4 max-w-[46ch] text-[14px] leading-relaxed text-muted-foreground">
              {t("A home for your bird photography. Identify species with local models, explore species albums, and choose the best frame from every encounter.")}
            </p>
            <p className="mt-3 text-[13px] font-semibold text-primary">{t("Free forever. No subscription.")}</p>
            <div className="mt-6 flex items-center gap-4">
              <Button type="button" size="lg" className="rounded-full px-5" disabled={!canOpen} onClick={onOpen}>
                <FolderOpen />
                {t("Open a bird photo folder")}
              </Button>
              <p className="text-[12px] text-muted-foreground">{t("Choose a folder of bird photos to begin.")}</p>
            </div>
            <p className="mt-2 text-[11.5px] text-muted-foreground">
              {t("Or drop a folder anywhere in this window · {shortcut}", { shortcut: keyLabel("open") })}
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              {onOpenPhotos ? (
                <Button type="button" variant="outline" size="sm" className="rounded-full" disabled={!canOpen} onClick={onOpenPhotos}>
                  <Images />
                  {t("Open Photos library…")}
                </Button>
              ) : null}
              {onImportPhotos ? (
                <Button type="button" variant="outline" size="sm" className="rounded-full" disabled={!canOpen} onClick={onImportPhotos}>
                  {t("Import copies from Photos…")}
                </Button>
              ) : null}
              {onConnectServer ? (
                <Button type="button" variant="outline" size="sm" className="rounded-full" disabled={!canOpen} onClick={onConnectServer}>
                  <Server />
                  {t("Connect to server…")}
                </Button>
              ) : null}
              {onGettingStarted ? (
                <Button type="button" variant="ghost" size="sm" className="rounded-full" onClick={onGettingStarted}>
                  <CircleHelp />
                  {t("Quick start")}
                </Button>
              ) : null}
            </div>
          </div>
          <FieldIllustration />
        </div>
        <section className="rounded-2xl border bg-secondary/60 px-6 py-5">
          <p className="text-[14px] font-semibold">{t("Local bird models")}</p>
          <p className="mt-1 text-[13px] text-muted-foreground">
            {t("Identification runs on your computer when the bird models are installed. You can browse and rate photos either way.")}
          </p>
        </section>
        <div className="grid grid-cols-3 gap-4">
          <Feature icon={<BirdGlyph />} title={t("Meet the bird")} text={t("Local bird models suggest species from your chosen region. Review every suggestion.")} />
          <Feature icon={<CollectionGlyph />} title={t("Build your species collection")} text={t("Find your bird photos in species albums. Search by Chinese, common, or scientific name.")} />
          <Feature icon={<FramesGlyph />} title={t("Find the frame worth keeping")} text={t("Compare similar shots, check sharpness, and rate your favorites from each outing.")} />
        </div>
        <section className="flex items-start gap-3 rounded-2xl border bg-card px-6 py-5">
          <ShieldCheck className="mt-0.5 size-5 shrink-0 text-primary" strokeWidth={1.7} />
          <div>
            <p className="text-[14px] font-semibold">{t("Your field notes stay yours.")}</p>
            <p className="mt-1 text-[13px] text-muted-foreground">
              {t("Photo analysis runs on your computer. No account is required. Files only move when you choose.")}
            </p>
          </div>
        </section>
        <p className="flex items-center justify-between text-[11.5px] text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <Lock className="size-3" />
            JPEG · HEIC · RAW · PNG · TIFF · WebP · {t("Video")}
          </span>
          <span>{t("From a day in the field to a collection for life.")}</span>
        </p>
      </div>
    </div>
  );
}

function Feature({ title, text, icon }: { title: string; text: string; icon: ReactNode }) {
  return (
    <article className="rounded-2xl border bg-card px-5 py-5">
      <span className="grid size-9 place-items-center rounded-xl bg-secondary text-primary [&_svg]:size-5" aria-hidden="true">
        {icon}
      </span>
      <h2 className="mt-3 text-[14px] font-semibold tracking-[-0.01em]">{title}</h2>
      <p className="mt-1 text-[12.5px] leading-relaxed text-muted-foreground">{text}</p>
    </article>
  );
}

function FieldIllustration() {
  return (
    <div className="relative mx-auto h-[300px] w-full max-w-[360px]" role="img" aria-label={t("Illustrated bird photographs on a field journal")}>
      <div className="absolute top-6 right-6 size-56 rounded-full bg-secondary" />
      <div className="absolute top-2 right-2 size-64 rounded-full border border-dashed border-primary/25" />
      <figure className="absolute top-6 left-4 m-0 w-[150px] -rotate-6 overflow-hidden rounded-xl border bg-card p-2 shadow-lg">
        <div className="overflow-hidden rounded-md">
          <BirdArt variant="field" />
        </div>
        <figcaption className="flex justify-between px-0.5 pt-1.5 text-[10.5px] text-muted-foreground">
          <span>{t("out in the field")}</span>
          <span aria-hidden="true">♡</span>
        </figcaption>
      </figure>
      <figure className="absolute top-14 right-6 m-0 w-[170px] rotate-3 overflow-hidden rounded-xl border bg-card p-2 shadow-xl">
        <div className="overflow-hidden rounded-md">
          <BirdArt variant="wild" />
        </div>
        <figcaption className="flex justify-between px-0.5 pt-1.5 text-[10.5px] text-muted-foreground">
          <span>{t("a moment in the wild")}</span>
          <span aria-hidden="true">♡</span>
        </figcaption>
      </figure>
      <p className="absolute bottom-3 left-8 rounded-full bg-primary px-3 py-1.5 text-[11px] font-semibold text-primary-foreground shadow-md">
        {t("Your next favorite frame")}
      </p>
    </div>
  );
}

function BirdArt({ variant }: { variant: "wild" | "field" }) {
  const sky = variant === "wild" ? "#dde5d2" : "#c4d3c0";
  const bird = variant === "wild" ? "#2e615a" : "#3b6351";
  return (
    <svg viewBox="0 0 200 230" aria-hidden="true" className="block h-auto w-full">
      <rect width="200" height="230" fill={sky} />
      <circle cx="144" cy="50" r="36" fill="#f9f2d6" />
      <path d="M-10 198 Q110 158 210 162" fill="none" stroke="#5a6748" strokeWidth="7" strokeLinecap="round" />
      <ellipse cx="30" cy="176" rx="24" ry="9" fill="#5d805d" transform="rotate(-35 30 176)" />
      <ellipse cx="174" cy="178" rx="21" ry="9" fill="#7b9967" transform="rotate(24 174 178)" />
      <g transform="translate(18 28) scale(1.7)">
        <path fill={bird} d="M8 79 L27 54 C29 32 45 34 57 24 C62 13 77 16 79 29 L96 34 L78 38 C77 60 64 79 40 73 Z" />
      </g>
      <ellipse cx="112" cy="128" rx="28" ry="22" fill="#d49a65" transform="rotate(23 112 128)" />
      <ellipse cx="80" cy="118" rx="36" ry="16" fill="#244d47" transform="rotate(-35 80 118)" />
      <circle cx="129" cy="62" r="6" fill="#faf2da" />
      <circle cx="130" cy="62" r="3.2" fill="#172e26" />
    </svg>
  );
}

function BirdGlyph() {
  return (
    <svg viewBox="0 0 100 100" aria-hidden="true">
      <path fill="currentColor" d="M8 79 L27 54 C29 32 45 34 57 24 C62 13 77 16 79 29 L96 34 L78 38 C77 60 64 79 40 73 Z" />
    </svg>
  );
}

function CollectionGlyph() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M7 3h10M5 6h14" />
      <rect x="3" y="9" width="18" height="12" rx="2" />
    </svg>
  );
}

function FramesGlyph() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M7 7V4a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1h-3" />
      <rect x="3" y="7" width="14" height="14" rx="1" />
    </svg>
  );
}
