import { useEffect, useMemo, useState } from "react";
import { ArrowRight, BookOpen, Check, Sparkles, X } from "lucide-react";
import type { FieldGuideSpecies } from "../../../shared/fieldGuide";
import { localBirdName } from "@/model/birdNames";
import { guideName, pictureUrl, type NewBird } from "@/model/fieldGuide";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { plural, t, useLanguage } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** How many of a new species' photos are offered to choose from. */
const CHOICES = 3;

type NewBirdsDialogProps = {
  /** New species, or null while the dialog is closed. */
  birds: NewBird[] | null;
  thumbnails: Readonly<Record<string, string>>;
  onNeedThumbnail?: (path: string) => void;
  busy?: boolean;
  /** Collect one photo of each chosen species. */
  onCollect: (photos: string[]) => void;
  /** Close without collecting. `silence` turns the prompt off in Settings. */
  onClose: (silence: boolean) => void;
};

/**
 * After identification: the species the field guide doesn't have yet, each with its best
 * photo already chosen, so collecting them is one click.
 */
export function NewBirdsDialog({ birds, thumbnails, onNeedThumbnail, busy = false, onCollect, onClose }: NewBirdsDialogProps) {
  useLanguage();
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const [picked, setPicked] = useState<Readonly<Record<string, string>>>({});
  const [silence, setSilence] = useState(false);
  useEffect(() => {
    setSkipped(new Set());
    setPicked({});
    setSilence(false);
  }, [birds]);
  const wanted = useMemo(() => (birds ?? []).flatMap((bird) => bird.paths.slice(0, CHOICES)), [birds]);
  useEffect(() => {
    for (const path of wanted) if (!thumbnails[path]) onNeedThumbnail?.(path);
  }, [wanted, thumbnails, onNeedThumbnail]);
  const list = birds ?? [];
  const chosen = list.filter((bird) => !skipped.has(bird.key));

  return (
    <Dialog open={birds !== null} onOpenChange={(next) => (next || busy ? undefined : onClose(silence))}>
      <DialogContent sizeKey="field-guide-new" className="gap-0 overflow-hidden p-0 sm:max-w-[560px]" data-testid="new-birds">
        <DialogHeader className="relative gap-1.5 overflow-hidden px-6 pt-6 pb-5">
          <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(90%_130%_at_0%_0%,var(--secondary),transparent_70%)]" aria-hidden="true" />
          <span className="field-guide-pop relative grid size-11 place-items-center rounded-full bg-[#f2c94c] text-[#3a2c00] shadow-[0_6px_16px_rgb(242_201_76/0.45)]" aria-hidden="true">
            <Sparkles className="size-5" strokeWidth={2} />
          </span>
          <DialogTitle className="relative mt-2 text-[19px] tracking-[-0.02em]">
            {plural(list.length, "{count} new bird for your field guide!", "{count} new birds for your field guide!")}
          </DialogTitle>
          <DialogDescription className="relative text-[13px]">
            {plural(list.length, "You haven't collected this species yet. Its best photo is chosen; pick another if you prefer.", "You haven't collected these species yet. The best photo of each is chosen; pick another if you prefer.")}
          </DialogDescription>
        </DialogHeader>
        <ul className="flex max-h-[min(46vh,420px)] flex-col gap-2 overflow-y-auto border-y bg-muted/40 px-4 py-3" aria-label={t("New species")}>
          {list.map((bird) => {
            const on = !skipped.has(bird.key);
            const selected = picked[bird.key] ?? bird.paths[0];
            const name = localBirdName(bird.label, bird.code);
            return (
              <li key={bird.key} className={cn("flex items-center gap-3 rounded-xl border bg-card p-2.5 transition-opacity", !on && "opacity-55")}>
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  aria-label={t("Collect {name}", { name })}
                  disabled={busy}
                  className={cn("grid size-5 shrink-0 place-items-center rounded-full border outline-none focus-visible:ring-2 focus-visible:ring-ring/50", on ? "border-primary bg-primary text-primary-foreground" : "border-input bg-background")}
                  onClick={() => setSkipped((current) => {
                    const next = new Set(current);
                    if (on) next.add(bird.key);
                    else next.delete(bird.key);
                    return next;
                  })}
                >
                  {on ? <Check className="size-3" strokeWidth={3} /> : null}
                </button>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13.5px] font-semibold">{name}</p>
                  <p className="truncate text-[11.5px] text-muted-foreground">
                    {name !== bird.label ? `${bird.label} · ` : ""}
                    {bird.scientificName ? <i>{bird.scientificName}</i> : null}
                  </p>
                  <p className="text-[11px] text-muted-foreground">{plural(bird.paths.length, "{count} photo in this folder", "{count} photos in this folder")}</p>
                </div>
                <div className="flex shrink-0 gap-1.5" role="radiogroup" aria-label={t("Photo of {name} to collect", { name })}>
                  {bird.paths.slice(0, CHOICES).map((path, index) => (
                    <button
                      key={path}
                      type="button"
                      role="radio"
                      aria-checked={path === selected}
                      aria-label={index === 0 ? t("Best photo") : t("Photo {index}", { index: index + 1 })}
                      title={path.split(/[/\\]/).pop()}
                      disabled={busy || !on}
                      className={cn("relative h-[52px] w-[68px] overflow-hidden rounded-lg bg-photo-well outline-none ring-offset-2 ring-offset-card focus-visible:ring-2 focus-visible:ring-ring", path === selected && on ? "ring-2 ring-primary" : "opacity-70 hover:opacity-100")}
                      onClick={() => setPicked((current) => ({ ...current, [bird.key]: path }))}
                    >
                      {thumbnails[path] ? <img src={thumbnails[path]} alt="" className="size-full object-cover" draggable={false} /> : null}
                      {index === 0 ? <span className="absolute bottom-0.5 left-0.5 rounded-full bg-black/60 px-1.5 py-0.5 text-[8.5px] leading-none font-semibold text-white">{t("Best")}</span> : null}
                    </button>
                  ))}
                </div>
              </li>
            );
          })}
        </ul>
        <DialogFooter className="items-center gap-3 px-6 py-4 sm:justify-between">
          <label className="flex items-center gap-2 text-[12px] text-muted-foreground">
            <input type="checkbox" className="size-3.5 accent-primary" checked={silence} onChange={(event) => setSilence(event.target.checked)} />
            {t("Don't show this again")}
          </label>
          <div className="flex gap-2">
            <Button type="button" variant="ghost" className="rounded-full" disabled={busy} onClick={() => onClose(silence)}>{t("Not now")}</Button>
            <Button
              type="button"
              className="rounded-full px-5"
              disabled={busy || chosen.length === 0}
              onClick={() => onCollect(chosen.map((bird) => picked[bird.key] ?? bird.paths[0]))}
            >
              <BookOpen />
              {busy ? t("Collecting…") : plural(chosen.length, "Collect {count} species", "Collect {count} species")}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type ReplaceDialogProps = {
  /** The full species, or null while the dialog is closed. */
  species: FieldGuideSpecies | null;
  /** The photo that wants a place. */
  candidate: { name: string; picture?: string } | null;
  busy?: boolean;
  onReplace: (photo: string) => void;
  onClose: () => void;
};

/** A species holds three photos. A fourth takes the place of one the person chooses. */
export function ReplaceDialog({ species, candidate, busy = false, onReplace, onClose }: ReplaceDialogProps) {
  useLanguage();
  const [chosen, setChosen] = useState<string | null>(null);
  useEffect(() => setChosen(null), [species?.key, candidate?.name]);
  const name = species ? guideName(species) : "";
  return (
    <Dialog open={species !== null && candidate !== null} onOpenChange={(next) => (next || busy ? undefined : onClose())}>
      <DialogContent sizeKey="field-guide-replace" className="sm:max-w-[640px]" data-testid="replace-photo">
        <DialogHeader>
          <DialogTitle>{t("{name} already has three photos", { name })}</DialogTitle>
          <DialogDescription>{t("Choose the one this photo should replace. The replaced copy moves to the Trash; your originals aren't touched.")}</DialogDescription>
        </DialogHeader>
        {species && candidate ? (
          <div className="flex items-center gap-3">
            <figure className="m-0 w-[150px] shrink-0">
              <div className="aspect-[4/3] overflow-hidden rounded-xl bg-photo-well ring-2 ring-[#f2c94c]">
                {candidate.picture ? <img src={candidate.picture} alt="" className="size-full object-cover" draggable={false} /> : null}
              </div>
              <figcaption className="mt-1.5 truncate text-center text-[11px] font-medium" title={candidate.name}>{t("New photo")}</figcaption>
            </figure>
            <ArrowRight className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <div className="grid min-w-0 flex-1 grid-cols-3 gap-2.5" role="radiogroup" aria-label={t("Photo to replace")}>
              {species.photos.map((photo, index) => (
                <button
                  key={photo.id}
                  type="button"
                  role="radio"
                  aria-checked={chosen === photo.id}
                  aria-label={t("Replace photo {index}", { index: index + 1 })}
                  disabled={busy}
                  className="group/slot min-w-0 text-left outline-none"
                  onClick={() => setChosen(photo.id)}
                >
                  <span className={cn("relative block aspect-[4/3] overflow-hidden rounded-xl bg-photo-well ring-offset-2 ring-offset-background transition-shadow group-focus-visible/slot:ring-2 group-focus-visible/slot:ring-ring", chosen === photo.id ? "ring-2 ring-destructive" : "group-hover/slot:ring-2 group-hover/slot:ring-border")}>
                    <img src={pictureUrl(photo.previewPath)} alt="" className={cn("size-full object-cover transition-opacity", chosen === photo.id && "opacity-45")} draggable={false} />
                    {chosen === photo.id ? (
                      <span className="absolute inset-0 grid place-items-center">
                        <span className="grid size-8 place-items-center rounded-full bg-destructive text-white"><X className="size-4" strokeWidth={2.6} /></span>
                      </span>
                    ) : null}
                    {index === 0 ? <span className="absolute bottom-1 left-1 rounded-full bg-black/60 px-1.5 py-0.5 text-[9px] leading-none font-semibold text-white">{t("Cover")}</span> : null}
                  </span>
                  <span className="mt-1.5 block truncate text-center text-[11px] text-muted-foreground" title={photo.name}>
                    {photo.qualityScore == null ? photo.name : t("Quality {score}", { score: photo.qualityScore })}
                  </span>
                </button>
              ))}
            </div>
          </div>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="ghost" className="rounded-full" disabled={busy} onClick={onClose}>{t("Keep these three")}</Button>
          <Button type="button" className="rounded-full px-5" disabled={busy || !chosen} onClick={() => chosen && onReplace(chosen)}>
            {busy ? t("Replacing…") : t("Replace")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export type GuideToast = {
  id: number;
  title: string;
  detail?: string;
  picture?: string;
  /** The species to open from the toast. */
  key?: string;
};

/** A short celebration when a photo joins the guide, with a way straight to it. */
export function FieldGuideToast({ toast, onOpen, onDismiss }: { toast: GuideToast | null; onOpen?: (key?: string) => void; onDismiss: () => void }) {
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(onDismiss, 6000);
    return () => window.clearTimeout(timer);
  }, [toast, onDismiss]);
  if (!toast) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-12 z-[60] flex justify-center px-4">
      <div key={toast.id} role="status" data-testid="field-guide-toast" className="field-guide-toast pointer-events-auto flex max-w-[460px] items-center gap-3 rounded-full border border-primary/25 bg-card py-1.5 pr-2 pl-1.5 shadow-[0_14px_32px_rgb(0_0_0/0.18)]">
        <span className="relative shrink-0">
          {toast.picture ? (
            <img src={toast.picture} alt="" className="size-10 rounded-full object-cover" draggable={false} />
          ) : (
            <span className="grid size-10 place-items-center rounded-full bg-secondary text-primary"><BookOpen className="size-4" /></span>
          )}
          <span className="field-guide-pop absolute -right-1 -bottom-1 grid size-[18px] place-items-center rounded-full bg-[#f2c94c] text-[#3a2c00] ring-2 ring-card">
            <Check className="size-2.5" strokeWidth={3.5} />
          </span>
        </span>
        <span className="min-w-0">
          <span className="block truncate text-[13px] font-semibold">{toast.title}</span>
          {toast.detail ? <span className="block truncate text-[11.5px] text-muted-foreground">{toast.detail}</span> : null}
        </span>
        {onOpen ? (
          <Button type="button" size="sm" variant="secondary" className="ml-1 h-7 shrink-0 rounded-full text-[12px]" onClick={() => { onOpen(toast.key); onDismiss(); }}>
            {t("Open guide")}
          </Button>
        ) : null}
        <button type="button" className="grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50" aria-label={t("Dismiss notification")} onClick={onDismiss}>
          <X className="size-3.5" />
        </button>
      </div>
    </div>
  );
}
