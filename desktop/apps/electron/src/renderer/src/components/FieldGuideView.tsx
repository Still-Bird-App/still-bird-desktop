import { useEffect, useMemo, useState } from "react";
import { ArrowRight, Award, BookOpen, Check, ExternalLink, Feather, FolderOpen, FolderSearch, ImagePlus, LayoutGrid, ListTree, Plus, Search, Sparkles, Star, Trash2 } from "lucide-react";
import { FIELD_GUIDE_LIMIT, fieldGuideLevel, type FieldGuide, type FieldGuidePhoto, type FieldGuideSpecies } from "../../../shared/fieldGuide";
import { eBirdUrl, errorMessage, type SpeciesEntry, type SpeciesList } from "@/model/browse";
import { fieldGuideRequest, guideByTaxonomy, guideName, guideSecondName, pictureUrl } from "@/model/fieldGuide";
import { FieldGuideTaxonomy } from "@/components/FieldGuideTaxonomy";
import { updateSettings, useSettings } from "@/lib/settings";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TaxonPath } from "@/components/TaxonPath";
import { TextFieldMenu } from "@/components/TextFieldMenu";
import { language, locale, plural, t, useLanguage } from "@/lib/i18n";
import { revealLabel } from "@/lib/platform";
import { cn } from "@/lib/utils";

type FieldGuideViewProps = {
  guide: FieldGuide;
  /** The species list of the current bird region: the checklist the guide fills in. */
  checklist: SpeciesList | null;
  /** Species in the open folder the guide doesn't have yet, by key, with their photo counts. */
  inFolder?: ReadonlyMap<string, { label: string; count: number }>;
  /** A species to open, such as one that was just collected. */
  focusKey?: string | null;
  onFocusHandled?: () => void;
  /** Show a species' photos in the open folder. */
  onShowInFolder?: (label: string) => void;
  onOpenLink?: (url: string) => void;
  /** Start identifying the open folder, offered while the guide is empty. */
  onIdentify?: () => void;
  onError?: (message: string | null) => void;
};

type Sort = "recent" | "first" | "name";
type Filter = "all" | "open" | "full";

/** How many uncollected species show before "Show more". */
const MISSING_PAGE = 60;

function dateLabel(value: number | string | null | undefined): string | null {
  if (value == null) return null;
  const time = typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(time)) return null;
  return new Intl.DateTimeFormat(locale(), { dateStyle: "medium" }).format(new Date(time));
}

function guideNumber(number: number): string {
  return `No. ${String(number).padStart(3, "0")}`;
}

/**
 * The bird field guide: every collected species as a plate with three photo slots, the
 * collector's progress, and the species of the region still to find.
 */
export function FieldGuideView({ guide, checklist, inFolder, focusKey, onFocusHandled, onShowInFolder, onOpenLink, onIdentify, onError }: FieldGuideViewProps) {
  useLanguage();
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<Sort>("recent");
  const [filter, setFilter] = useState<Filter>("all");
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [showMissing, setShowMissing] = useState(true);
  const [missingLimit, setMissingLimit] = useState(MISSING_PAGE);
  const view = useSettings().fieldGuideView;
  const [showUnfound, setShowUnfound] = useState(true);

  useEffect(() => {
    if (!focusKey) return;
    setOpenKey(focusKey);
    onFocusHandled?.();
  }, [focusKey, onFocusHandled]);

  const numbers = useMemo(() => new Map(guide.species.map((species, index) => [species.key, index + 1])), [guide.species]);
  const photoCount = guide.species.reduce((total, species) => total + species.photos.length, 0);
  const fullCount = guide.species.filter((species) => species.photos.length >= FIELD_GUIDE_LIMIT).length;
  const level = fieldGuideLevel(guide.species.length);
  const query = search.trim().toLowerCase();

  const showSpecies = (species: FieldGuideSpecies) =>
    (!query || [species.label, species.chineseName, species.scientificName, guideName(species)].some((text) => text?.toLowerCase().includes(query)))
    && (filter === "all" || (filter === "full") === (species.photos.length >= FIELD_GUIDE_LIMIT));
  const showEntry = (entry: SpeciesEntry) =>
    !query || [entry.commonName, entry.chineseName, entry.scientificName].some((text) => text?.toLowerCase().includes(query));
  const shown = useMemo(() => {
    const list = guide.species.filter(showSpecies);
    const latest = (species: FieldGuideSpecies) => Math.max(...species.photos.map((photo) => photo.collectedAt));
    if (sort === "recent") list.sort((a, b) => latest(b) - latest(a));
    else if (sort === "name") list.sort((a, b) => guideName(a).localeCompare(guideName(b), locale()));
    return list;
    // The language changes the names being searched and sorted.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guide.species, query, filter, sort, language()]);

  // The region's species the guide lacks; ones in the open folder come first, since they're a click away.
  const collectedKeys = useMemo(() => new Set(guide.species.map((species) => species.key)), [guide.species]);
  const regionTotal = checklist?.species.length ?? 0;
  const regionCollected = checklist ? checklist.species.filter((entry) => collectedKeys.has(entry.code)).length : 0;
  const missing = useMemo(() => {
    if (!checklist) return [];
    const list = checklist.species.filter((entry) => !collectedKeys.has(entry.code) && showEntry(entry));
    const ready = (code: string) => (inFolder?.has(code) ? 0 : 1);
    return list.map((entry, index) => ({ entry, index })).sort((a, b) => ready(a.entry.code) - ready(b.entry.code) || a.index - b.index).map((item) => item.entry);
  }, [checklist, collectedKeys, query, inFolder]);
  const readyCount = missing.filter((entry) => inFolder?.has(entry.code)).length;
  // Species still to find join their families unless the person filters the collection.
  const taxonomy = useMemo(
    () => (view === "taxonomy" ? guideByTaxonomy(guide, checklist?.species, showSpecies, (entry) => showUnfound && filter === "all" && showEntry(entry)) : []),
    // The language changes the names being searched and sorted.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [view, guide, checklist, query, filter, showUnfound, language()],
  );

  const open = openKey ? guide.species.find((species) => species.key === openKey) : undefined;
  const latest = guide.species.length > 0
    ? guide.species.reduce((best, species) => (Math.max(...species.photos.map((photo) => photo.collectedAt)) > Math.max(...best.photos.map((photo) => photo.collectedAt)) ? species : best))
    : null;

  async function run(work: Promise<unknown>) {
    try {
      onError?.(null);
      await work;
    } catch (error) {
      onError?.(t(errorMessage(error)));
    }
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto" data-testid="field-guide">
      <div className="mx-auto flex max-w-[1180px] flex-col gap-5 px-[22px] pt-4 pb-10">
        {/* Progress first: the count, the collector's level, and how much of the region is found. */}
        <section className="relative overflow-hidden rounded-2xl border bg-card">
          <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(120%_140%_at_100%_0%,var(--secondary),transparent_55%)]" aria-hidden="true" />
          <div className="relative grid grid-cols-[minmax(0,1fr)_auto] items-center gap-8 px-7 py-6 max-[1100px]:grid-cols-1">
            <div className="min-w-0">
              <p className="eyebrow flex items-center gap-1.5 text-primary">
                <BookOpen className="size-3.5" />
                {t("My bird field guide")}
              </p>
              <div className="mt-2 flex items-end gap-3">
                <p className="text-[52px] leading-none font-semibold tracking-[-0.04em] tabular-nums" data-testid="field-guide-count">{guide.species.length}</p>
                <div className="pb-1">
                  <p className="text-[15px] font-semibold">{plural(guide.species.length, "species collected", "species collected")}</p>
                  <p className="text-[12.5px] text-muted-foreground">
                    {plural(photoCount, "{count} photo", "{count} photos")}
                    {fullCount > 0 ? ` · ${plural(fullCount, "{count} species complete", "{count} species complete")}` : ""}
                  </p>
                </div>
              </div>
              {latest ? (
                <button
                  type="button"
                  className="mt-3 inline-flex max-w-full items-center gap-2 rounded-full border bg-background/70 py-1 pr-3 pl-1 text-[12px] outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50"
                  onClick={() => setOpenKey(latest.key)}
                >
                  <img src={pictureUrl(latest.photos[0].previewPath)} alt="" className="size-6 rounded-full object-cover" draggable={false} />
                  <span className="text-muted-foreground">{t("Latest find")}</span>
                  <span className="truncate font-medium">{guideName(latest)}</span>
                </button>
              ) : (
                <p className="mt-3 max-w-[52ch] text-[13px] leading-relaxed text-muted-foreground">
                  {t("Keep up to three photos of every species you meet. Each one is copied into the field guide's own folder, so your collection stays whole.")}
                </p>
              )}
            </div>
            <div className="flex items-stretch gap-3 max-[1100px]:flex-wrap">
              <div className="flex w-[250px] flex-col justify-center rounded-xl border bg-background/70 px-4 py-3.5">
                <div className="flex items-center gap-3">
                  <span className={cn("grid size-10 shrink-0 place-items-center rounded-full", level.index > 0 ? "bg-gold/15 text-gold" : "bg-secondary text-primary")}>
                    {level.index >= 6 ? <Award className="size-5" strokeWidth={1.8} /> : <Feather className="size-5" strokeWidth={1.8} />}
                  </span>
                  <div className="min-w-0">
                    <p className="eyebrow text-muted-foreground">{t("Level {level}", { level: level.index })}</p>
                    <p className="truncate text-[14px] font-semibold">{t(level.title)}</p>
                  </div>
                </div>
                <Bar value={level.progress} tone="gold" className="mt-3" label={t("Progress to the next level")} />
                <p className="mt-1.5 text-[11.5px] text-muted-foreground">
                  {level.next
                    ? plural(level.next.remaining, "{count} more species to reach {title}", "{count} more species to reach {title}", { title: t(level.next.title) })
                    : t("You've reached the top level.")}
                </p>
              </div>
              {checklist && regionTotal > 0 ? (
                <div className="flex w-[250px] flex-col justify-center rounded-xl border bg-background/70 px-4 py-3.5">
                  <p className="eyebrow text-muted-foreground">{t("Region checklist")}</p>
                  <p className="mt-0.5 truncate text-[14px] font-semibold">{t(checklist.region)}</p>
                  <p className="mt-1 text-[22px] leading-none font-semibold tabular-nums">
                    {regionCollected}
                    <span className="text-[13px] font-medium text-muted-foreground"> / {regionTotal}</span>
                  </p>
                  <Bar value={regionCollected / regionTotal} tone="primary" className="mt-2.5" label={t("Region checklist progress")} />
                  <p className="mt-1.5 text-[11.5px] text-muted-foreground">
                    {readyCount > 0
                      ? plural(readyCount, "{count} new species is waiting in this folder", "{count} new species are waiting in this folder")
                      : t("{percent}% of this region's species", { percent: Math.round((regionCollected / regionTotal) * 1000) / 10 })}
                  </p>
                </div>
              ) : null}
            </div>
          </div>
        </section>

        {guide.species.length === 0 ? (
          <section className="grid place-items-center rounded-2xl border border-dashed bg-card/60 px-8 py-12 text-center">
            <div className="flex gap-3" aria-hidden="true">
              {[-6, 0, 6].map((turn, index) => (
                <span key={turn} className={cn("grid h-[92px] w-[76px] place-items-center rounded-xl border-2 border-dashed border-primary/30 bg-secondary/50 text-primary/45", index === 1 && "-translate-y-2")} style={{ rotate: `${turn}deg` }}>
                  <BirdSilhouette className="size-9" />
                </span>
              ))}
            </div>
            <h2 className="mt-5 text-[19px] font-semibold tracking-[-0.02em]">{t("Your first bird is waiting")}</h2>
            <p className="mt-1.5 max-w-[54ch] text-[13px] leading-relaxed text-muted-foreground">
              {t("Identify the birds in a folder, then add your best photo of each species. New birds are marked in the gallery, and right-clicking any identified photo adds it here.")}
            </p>
            {onIdentify ? (
              <Button type="button" className="mt-5 rounded-full px-5" onClick={onIdentify}>
                <Sparkles />
                {t("Identify birds in this folder")}
              </Button>
            ) : null}
          </section>
        ) : null}

        {guide.species.length > 0 || missing.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2" role="toolbar" aria-label={t("Browse the field guide")}>
            <div role="radiogroup" aria-label={t("Field guide view")} className="flex h-8 items-center gap-px rounded-full border bg-card p-[3px] text-[12.5px]">
              {([["grid", t("Grid"), LayoutGrid], ["taxonomy", t("Taxonomy"), ListTree]] as const).map(([value, label, Icon]) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={view === value}
                  onClick={() => updateSettings({ fieldGuideView: value })}
                  className={cn("flex h-full items-center gap-1.5 rounded-full px-3 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50", view === value && "bg-secondary font-medium text-primary hover:text-primary")}
                >
                  <Icon className="size-3.5" />
                  {label}
                </button>
              ))}
            </div>
            <div className="relative w-[240px]">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
              <TextFieldMenu>
                <Input
                  type="search"
                  aria-label={t("Search the field guide")}
                  placeholder={t("Search species")}
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  className="h-8 rounded-full bg-card pl-8 text-[13px]"
                />
              </TextFieldMenu>
            </div>
            {guide.species.length > 0 ? (
              <>
                {view === "grid" ? <Select value={sort} onValueChange={(value) => setSort(value as Sort)}>
                  <SelectTrigger size="sm" aria-label={t("Sort species")} className="h-8 w-auto rounded-full bg-card text-[13px]"><SelectValue /></SelectTrigger>
                  <SelectContent position="popper" align="start">
                    <SelectItem value="recent">{t("Recently collected")}</SelectItem>
                    <SelectItem value="first">{t("Collection order")}</SelectItem>
                    <SelectItem value="name">{t("Name")}</SelectItem>
                  </SelectContent>
                </Select> : null}
                <div role="radiogroup" aria-label={t("Filter species")} className="flex h-8 items-center gap-px rounded-full border bg-card p-[3px] text-[12.5px]">
                  {([["all", t("All")], ["open", t("Room for more")], ["full", t("Complete")]] as const).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      role="radio"
                      aria-checked={filter === value}
                      onClick={() => setFilter(value)}
                      className={cn("h-full rounded-full px-3 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50", filter === value && "bg-secondary font-medium text-primary hover:text-primary")}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </>
            ) : null}
            {view === "taxonomy" && checklist && regionTotal > 0 ? (
              <Button type="button" variant="ghost" size="sm" className="h-8 rounded-full text-[13px]" aria-pressed={showUnfound} disabled={filter !== "all"} onClick={() => setShowUnfound((value) => !value)}>
                {showUnfound ? <Check /> : <Plus />}
                {t("Show species still to find")}
              </Button>
            ) : null}
            <span className="flex-1" />
            <Button type="button" variant="ghost" size="sm" className="h-8 rounded-full text-[13px]" onClick={() => void run(fieldGuideRequest({ action: "reveal" }))} title={guide.folder}>
              <FolderOpen />
              {t("Open field guide folder")}
            </Button>
          </div>
        ) : null}

        {view === "taxonomy" && (guide.species.length > 0 || missing.length > 0) ? (
          <FieldGuideTaxonomy groups={taxonomy} numbers={numbers} inFolder={inFolder} onOpen={setOpenKey} onShowInFolder={onShowInFolder} />
        ) : null}

        {view === "grid" && guide.species.length > 0 ? (
          shown.length === 0 ? (
            <p className="text-[13px] text-muted-foreground" role="status">{t("No collected species match.")}</p>
          ) : (
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-4" aria-label={t("Collected species")}>
              {shown.map((species) => (
                <li key={species.key}>
                  <SpeciesPlate species={species} number={numbers.get(species.key) ?? 0} onOpen={() => setOpenKey(species.key)} />
                </li>
              ))}
            </ul>
          )
        ) : null}

        {view === "grid" && checklist && missing.length > 0 ? (
          <section aria-label={t("Still to find")}>
            <div className="flex items-center gap-3 pt-2">
              <h2 className="text-[14px] font-semibold">{t("Still to find")}</h2>
              <p className="text-[12.5px] tabular-nums text-muted-foreground">
                {plural(missing.length, "{count} species in {region}", "{count} species in {region}", { region: t(checklist.region) })}
              </p>
              <span className="flex-1" />
              <Button type="button" variant="ghost" size="sm" className="h-7 rounded-full text-[12.5px]" aria-expanded={showMissing} onClick={() => setShowMissing((value) => !value)}>
                {showMissing ? t("Hide") : t("Show")}
              </Button>
            </div>
            {showMissing ? (
              <>
                <ul className="mt-3 grid grid-cols-[repeat(auto-fill,minmax(168px,1fr))] gap-2.5">
                  {missing.slice(0, missingLimit).map((entry) => {
                    const ready = inFolder?.get(entry.code);
                    const name = language() === "zh-Hans" ? entry.chineseName ?? entry.commonName : entry.commonName;
                    const body = (
                      <>
                        <span className={cn("grid size-9 shrink-0 place-items-center rounded-lg", ready ? "bg-primary/12 text-primary" : "bg-muted text-muted-foreground/45")}>
                          {ready ? <ImagePlus className="size-4" strokeWidth={1.8} /> : <BirdSilhouette className="size-5" />}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className={cn("block truncate text-[12.5px] font-medium", !ready && "text-muted-foreground")}>{name}</span>
                          <span className={cn("block truncate text-[11px]", ready ? "font-medium text-primary" : "text-muted-foreground/75 italic")}>
                            {ready ? plural(ready.count, "{count} photo in this folder", "{count} photos in this folder") : entry.scientificName}
                          </span>
                        </span>
                        {ready ? <ArrowRight className="size-3.5 shrink-0 text-primary" /> : null}
                      </>
                    );
                    return (
                      <li key={entry.code}>
                        {ready && onShowInFolder ? (
                          <button
                            type="button"
                            className="flex w-full items-center gap-2.5 rounded-xl border border-primary/40 bg-card p-2 text-left outline-none transition-shadow hover:shadow-[0_6px_14px_rgb(0_0_0/0.08)] focus-visible:ring-2 focus-visible:ring-ring/50"
                            title={t("Show these photos to add one to the field guide")}
                            onClick={() => onShowInFolder(ready.label)}
                          >
                            {body}
                          </button>
                        ) : (
                          <div className="flex items-center gap-2.5 rounded-xl border border-dashed p-2" title={entry.commonName}>{body}</div>
                        )}
                      </li>
                    );
                  })}
                </ul>
                {missing.length > missingLimit ? (
                  <Button type="button" variant="outline" size="sm" className="mt-3 rounded-full" onClick={() => setMissingLimit((limit) => limit + MISSING_PAGE * 4)}>
                    {t("Show {count} more", { count: Math.min(MISSING_PAGE * 4, missing.length - missingLimit) })}
                  </Button>
                ) : null}
              </>
            ) : null}
          </section>
        ) : null}
      </div>
      <SpeciesDialog
        species={open}
        number={open ? numbers.get(open.key) ?? 0 : 0}
        onClose={() => setOpenKey(null)}
        onOpenLink={onOpenLink}
        onCover={(photo) => open && void run(fieldGuideRequest({ action: "cover", key: open.key, photo }))}
        onRemove={(photo) => open && void run(fieldGuideRequest({ action: "remove", key: open.key, photo }))}
        onReveal={(photo) => open && void run(fieldGuideRequest({ action: "reveal", key: open.key, photo }))}
      />
    </div>
  );
}

function Bar({ value, tone, className, label }: { value: number; tone: "gold" | "primary"; className?: string; label: string }) {
  const percent = Math.min(100, Math.max(0, value * 100));
  return (
    <div className={cn("h-1.5 overflow-hidden rounded-full bg-muted", className)} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)}>
      <span className={cn("block h-full rounded-full transition-[width] duration-500", tone === "gold" ? "bg-gold" : "bg-primary")} style={{ width: `${percent}%` }} />
    </div>
  );
}

/** One collected species: its cover photo, names, and the three slots that invite filling. */
export function SpeciesPlate({ species, number, onOpen }: { species: FieldGuideSpecies; number: number; onOpen: () => void }) {
  const full = species.photos.length >= FIELD_GUIDE_LIMIT;
  const second = guideSecondName(species);
  return (
    <button
      type="button"
      className="group/plate flex w-full flex-col rounded-2xl border bg-card p-2.5 text-left shadow-[0_3px_8px_rgb(0_0_0/0.04)] outline-none transition-[box-shadow,translate] duration-200 hover:-translate-y-0.5 hover:shadow-[0_12px_24px_rgb(0_0_0/0.12)] focus-visible:ring-2 focus-visible:ring-ring/50"
      aria-label={t("{name}, {count} of 3 photos", { name: guideName(species), count: species.photos.length })}
      data-testid="field-guide-species"
      onClick={onOpen}
    >
      <span className="relative block aspect-[4/3] w-full overflow-hidden rounded-xl bg-photo-well">
        <img src={pictureUrl(species.photos[0].previewPath)} alt="" className="absolute inset-0 size-full object-cover transition-transform duration-500 group-hover/plate:scale-[1.04]" draggable={false} loading="lazy" />
        <span className="absolute top-2 left-2 rounded-full bg-black/55 px-2 py-[5px] text-[9.5px] leading-none font-semibold tracking-wide text-white tabular-nums backdrop-blur-[2px]">{guideNumber(number)}</span>
        {full ? (
          <span className="absolute top-2 right-2 flex items-center gap-1 rounded-full bg-[#f2c94c] px-2 py-[5px] text-[9.5px] leading-none font-semibold text-[#3a2c00]">
            <Star className="size-2.5 fill-current" />
            {t("Complete")}
          </span>
        ) : null}
      </span>
      <span className="flex items-center gap-2.5 px-1 pt-2.5 pb-0.5">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-semibold tracking-[-0.01em]">{guideName(species)}</span>
          <span className="block truncate text-[11.5px] text-muted-foreground">
            {second ? `${second} · ` : ""}
            <i>{species.scientificName}</i>
          </span>
        </span>
        <span className="flex shrink-0 gap-1" aria-hidden="true">
          {Array.from({ length: FIELD_GUIDE_LIMIT }, (_, index) => {
            const photo = species.photos[index];
            return photo ? (
              <img key={photo.id} src={pictureUrl(photo.previewPath)} alt="" className="size-7 rounded-md object-cover ring-1 ring-border" draggable={false} loading="lazy" />
            ) : (
              <span key={index} className="grid size-7 place-items-center rounded-md border border-dashed border-primary/35 text-primary/45">
                <Plus className="size-3" />
              </span>
            );
          })}
        </span>
      </span>
    </button>
  );
}

type SpeciesDialogProps = {
  species: FieldGuideSpecies | undefined;
  number: number;
  onClose: () => void;
  onOpenLink?: (url: string) => void;
  onCover: (photo: string) => void;
  onRemove: (photo: string) => void;
  onReveal: (photo: string) => void;
};

/** A species' page: its photos large, where each came from, and what can be done with it. */
function SpeciesDialog({ species, number, onClose, onOpenLink, onCover, onRemove, onReveal }: SpeciesDialogProps) {
  const [chosen, setChosen] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const photo: FieldGuidePhoto | undefined = species?.photos.find((item) => item.id === chosen) ?? species?.photos[0];
  useEffect(() => setConfirming(false), [photo?.id]);
  useEffect(() => {
    if (!species) setChosen(null);
  }, [species]);
  const page = species?.code ? eBirdUrl(species.code) : null;
  const second = species ? guideSecondName(species) : null;
  const room = species ? FIELD_GUIDE_LIMIT - species.photos.length : 0;
  const facts = photo
    ? ([
        [t("Added to the guide"), dateLabel(photo.collectedAt)],
        [t("Date taken"), dateLabel(photo.capturedAt)],
        [t("Original file"), photo.name],
        [t("Camera"), photo.camera ?? null],
        [t("Technical quality"), photo.qualityScore == null ? null : `${photo.qualityScore} / 100`],
      ] as const).filter((fact): fact is readonly [string, string] => Boolean(fact[1]))
    : [];
  return (
    <Dialog open={Boolean(species)} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent sizeKey="field-guide-species" className="gap-0 overflow-hidden p-0 sm:max-w-[980px]" aria-describedby={undefined}>
        {species && photo ? (
          <div className="grid min-h-0 grid-cols-[minmax(0,1.55fr)_minmax(280px,1fr)]">
            <div className="flex min-h-0 flex-col bg-photo-well">
              <div className="relative min-h-[380px] flex-1">
                <img key={photo.id} src={pictureUrl(photo.previewPath)} alt={t("{name}, photo {index}", { name: guideName(species), index: species.photos.indexOf(photo) + 1 })} className="absolute inset-0 size-full animate-in object-contain duration-300 fade-in-0" draggable={false} />
              </div>
              <div className="flex items-center gap-2 border-t bg-card/80 px-3 py-2.5" role="listbox" aria-label={t("Collected photos")}>
                {Array.from({ length: FIELD_GUIDE_LIMIT }, (_, index) => {
                  const item = species.photos[index];
                  return item ? (
                    <button
                      key={item.id}
                      type="button"
                      role="option"
                      aria-selected={item.id === photo.id}
                      aria-label={t("Photo {index}", { index: index + 1 })}
                      className={cn("relative h-[58px] w-[78px] overflow-hidden rounded-lg outline-none ring-offset-2 ring-offset-card focus-visible:ring-2 focus-visible:ring-ring", item.id === photo.id ? "ring-2 ring-primary" : "opacity-75 hover:opacity-100")}
                      onClick={() => setChosen(item.id)}
                    >
                      <img src={pictureUrl(item.previewPath)} alt="" className="size-full object-cover" draggable={false} />
                      {index === 0 ? <span className="absolute bottom-1 left-1 rounded-full bg-black/60 px-1.5 py-0.5 text-[9px] leading-none font-semibold text-white">{t("Cover")}</span> : null}
                    </button>
                  ) : (
                    <span key={index} className="grid h-[58px] w-[78px] place-items-center rounded-lg border border-dashed border-primary/35 text-primary/45" aria-hidden="true">
                      <Plus className="size-4" />
                    </span>
                  );
                })}
                <p className="ml-1 min-w-0 flex-1 text-[11.5px] leading-snug text-muted-foreground">
                  {room > 0
                    ? plural(room, "Room for {count} more photo. Right-click an identified photo in the gallery to add it.", "Room for {count} more photos. Right-click an identified photo in the gallery to add it.")
                    : t("All three slots are filled. A new photo replaces one of these.")}
                </p>
              </div>
            </div>
            <div className="flex min-h-0 flex-col gap-4 overflow-y-auto p-6">
              <div>
                <p className="eyebrow text-primary tabular-nums">{guideNumber(number)}</p>
                <DialogTitle className="mt-1.5 text-[22px] leading-tight font-semibold tracking-[-0.02em]">{guideName(species)}</DialogTitle>
                <DialogDescription asChild>
                  <div>
                    {second ? <p className="text-[13px] font-medium text-foreground">{second}</p> : null}
                    {species.scientificName ? <p className="text-[12.5px] text-muted-foreground italic">{species.scientificName}</p> : null}
                    <TaxonPath bird={{ level: "species", label: species.label, speciesCode: species.code, scientificName: species.scientificName }} className="mt-1" />
                  </div>
                </DialogDescription>
                <p className="mt-2 flex items-center gap-1.5 text-[12px] text-muted-foreground">
                  <Check className="size-3.5 text-primary" />
                  {t("First collected {date}", { date: dateLabel(species.firstCollectedAt) ?? "" })}
                </p>
              </div>
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 rounded-xl border bg-card p-3.5 text-[12px]">
                {facts.map(([name, value]) => (
                  <div key={name} className="contents">
                    <dt className="text-muted-foreground">{name}</dt>
                    <dd className="truncate text-right font-medium tabular-nums" title={value} data-selectable>{value}</dd>
                  </div>
                ))}
              </dl>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" size="sm" className="rounded-full" disabled={species.photos[0].id === photo.id} onClick={() => onCover(photo.id)}>
                  <Star />
                  {species.photos[0].id === photo.id ? t("Cover photo") : t("Use as cover")}
                </Button>
                <Button type="button" variant="outline" size="sm" className="rounded-full" onClick={() => onReveal(photo.id)}>
                  <FolderSearch />
                  {revealLabel()}
                </Button>
              </div>
              {page ? (
                <a
                  className="inline-flex items-center gap-1 text-[12.5px] font-medium text-primary hover:underline"
                  href={page}
                  target="_blank"
                  rel="noreferrer"
                  onClick={(event) => {
                    if (!onOpenLink) return;
                    event.preventDefault();
                    onOpenLink(page);
                  }}
                >
                  {t("Learn more on eBird")}
                  <ExternalLink className="size-3" />
                </a>
              ) : null}
              <span className="flex-1" />
              <div className="border-t pt-3.5">
                {confirming ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="min-w-0 flex-1 text-[12px] text-muted-foreground">
                      {species.photos.length === 1
                        ? t("This is the species' last photo, so the species leaves the guide too. The copy moves to the Trash; the original isn't touched.")
                        : t("The copy moves to the Trash; the original isn't touched.")}
                    </p>
                    <Button type="button" variant="ghost" size="sm" className="rounded-full" onClick={() => setConfirming(false)}>{t("Cancel")}</Button>
                    <Button type="button" variant="destructive" size="sm" className="rounded-full" onClick={() => { setConfirming(false); setChosen(null); onRemove(photo.id); }}>
                      {t("Remove")}
                    </Button>
                  </div>
                ) : (
                  <Button type="button" variant="ghost" size="sm" className="rounded-full text-destructive hover:text-destructive" onClick={() => setConfirming(true)}>
                    <Trash2 />
                    {t("Remove from field guide")}
                  </Button>
                )}
              </div>
            </div>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

export function BirdSilhouette({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 100 100" aria-hidden="true" className={className}>
      <path fill="currentColor" d="M8 79 L27 54 C29 32 45 34 57 24 C62 13 77 16 79 29 L96 34 L78 38 C77 60 64 79 40 73 Z" />
    </svg>
  );
}
