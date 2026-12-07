import { useMemo, useState } from "react";
import { Check, Search, Undo2 } from "lucide-react";
import { confidencePercent, type BirdInsight, type SpeciesEntry, type SpeciesList } from "@/model/browse";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { language, t } from "@/lib/i18n";

export type SpeciesOptions = {
  recommended: Array<SpeciesEntry & { probability: number }>;
  others: SpeciesEntry[];
};

/** The name to show for a species in the interface language. */
export function speciesName(entry: SpeciesEntry): string {
  return language() === "zh-Hans" && entry.chineseName ? entry.chineseName : entry.commonName;
}

/**
 * Model matches in confidence order, then the rest of the region's list by
 * name, like `BirdSpeciesPickerOptions`. Search matches Chinese, English,
 * scientific names, and species codes.
 */
export function speciesOptions(list: SpeciesList | null, insight: BirdInsight | undefined, search: string): SpeciesOptions {
  const query = search.trim().toLocaleLowerCase();
  const matches = (entry: SpeciesEntry) =>
    !query ||
    [entry.commonName, entry.scientificName, entry.code, entry.chineseName ?? ""].some((text) => text.toLocaleLowerCase().includes(query));
  const species = list?.species ?? [];
  const byCode = new Map(species.map((entry) => [entry.code, entry]));
  const recommended: SpeciesOptions["recommended"] = [];
  const seen = new Set<string>();
  for (const candidate of (insight?.candidates ?? []).slice().sort((a, b) => b.probability - a.probability)) {
    const entry = byCode.get(candidate.code);
    if (!entry || seen.has(entry.code) || !matches(entry)) continue;
    seen.add(entry.code);
    recommended.push({ ...entry, probability: candidate.probability });
  }
  const collator = new Intl.Collator(language() === "zh-Hans" ? "zh-CN" : "en", { sensitivity: "base" });
  const others = species.filter((entry) => !seen.has(entry.code) && matches(entry)).sort((a, b) => collator.compare(speciesName(a), speciesName(b)));
  return { recommended, others };
}

type SpeciesPickerProps = {
  open: boolean;
  photoName: string;
  list: SpeciesList | null;
  loading: boolean;
  error?: string | null;
  insight?: BirdInsight;
  saving: boolean;
  onChoose: (code: string) => void;
  onClear: () => void;
  onClose: () => void;
};

/** Choose a photo's species by hand. Works without the identification models. */
export function SpeciesPicker({ open, photoName, list, loading, error, insight, saving, onChoose, onClear, onClose }: SpeciesPickerProps) {
  const [search, setSearch] = useState("");
  const options = useMemo(() => speciesOptions(list, insight, search), [list, insight, search]);
  const current = insight?.speciesCode ?? null;

  function row(entry: SpeciesEntry, probability?: number) {
    const name = speciesName(entry);
    const secondary = [name !== entry.commonName ? entry.commonName : null, entry.scientificName].filter(Boolean).join(" · ");
    return (
      <button
        key={entry.code}
        type="button"
        role="option"
        aria-selected={current === entry.code}
        disabled={saving}
        onClick={() => onChoose(entry.code)}
        className="flex w-full items-center gap-2.5 border-b px-2.5 py-2 text-left outline-none last:border-b-0 hover:bg-accent focus-visible:bg-accent disabled:opacity-50"
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium">{name}</span>
          <span className="block truncate text-[11px] text-muted-foreground italic">{secondary}</span>
        </span>
        {probability !== undefined ? <span className="text-[11px] tabular-nums text-muted-foreground">{confidencePercent(probability)}</span> : null}
        {current === entry.code ? <Check className="size-4 text-primary" /> : null}
      </button>
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setSearch("");
          onClose();
        }
      }}
    >
      <DialogContent sizeKey="species" className="flex max-h-[min(560px,calc(100vh-120px))] flex-col gap-3 sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle>{t("Choose bird species…")}</DialogTitle>
          <DialogDescription>
            {list ? t("Choose from the bird list for {region}.", { region: t(list.region) }) : t("Choose from the selected region's bird list.")}{" "}
            <span className="font-medium text-foreground">{photoName}</span>
          </DialogDescription>
        </DialogHeader>
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            autoFocus
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t("Search Chinese, English or scientific names")}
            aria-label={t("Search species")}
            className="pl-8"
          />
        </div>
        <div className="min-h-[200px] flex-1 overflow-y-auto rounded-lg border" role="listbox" aria-label={t("Bird species")}>
          {loading ? <p className="p-3 text-[12px] text-muted-foreground">{t("Loading the bird list…")}</p> : null}
          {error ? <p className="p-3 text-[12px] text-destructive">{error}</p> : null}
          {options.recommended.length > 0 ? (
            <>
              <p className="eyebrow px-2.5 pt-3 pb-1.5 text-muted-foreground">{t("Model recommendations")}</p>
              {options.recommended.map((entry) => row(entry, entry.probability))}
              {options.others.length > 0 ? <p className="eyebrow px-2.5 pt-3 pb-1.5 text-muted-foreground">{t("Other species")}</p> : null}
            </>
          ) : null}
          {options.others.map((entry) => row(entry))}
          {!loading && !error && options.recommended.length === 0 && options.others.length === 0 ? (
            <p className="p-3 text-[12px] text-muted-foreground">{t("No matching species. Try another name.")}</p>
          ) : null}
        </div>
        <div className="flex items-center justify-between gap-2">
          {insight?.manual ? (
            <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onClear}>
              <Undo2 />
              {t("Use the model suggestion")}
            </Button>
          ) : (
            <span />
          )}
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            {t("Cancel")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
