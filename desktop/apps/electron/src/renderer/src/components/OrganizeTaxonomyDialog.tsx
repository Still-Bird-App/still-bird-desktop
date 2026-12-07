import { useMemo, useState } from "react";
import { ChevronRight, Folder, Images } from "lucide-react";
import { TAXON_LEVELS, type TaxonLevel } from "../../../shared/birdTaxonomy";
import { PHOTOS_ORGANIZE_FOLDER } from "../../../shared/photosLibrary";
import { groupSortLabels, withinSortLabels, type TaxonomySort, type TaxonomyPlan } from "@/model/organizeTaxonomy";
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
import { plural, t, useLanguage } from "@/lib/i18n";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

const LEVEL_NAMES: Record<TaxonLevel, string> = { order: "Order", family: "Family", genus: "Genus", species: "Species" };

type OrganizeTaxonomyDialogProps = {
  open: boolean;
  busy: boolean;
  sort: TaxonomySort | null;
  onSortChange: (sort: TaxonomySort) => void;
  /** Where the open folder's photos go at a level. */
  plan: (level: TaxonLevel) => TaxonomyPlan;
  /** In the Photos library, items join albums inside folders and nothing moves. */
  library?: "photos";
  onConfirm: (plan: TaxonomyPlan) => void;
  onCancel: () => void;
};

/** Choose how deep to organize, see what the folders (or the albums in Photos) will be called, and confirm. */
export function OrganizeTaxonomyDialog({ open, busy, sort, onSortChange, plan, library, onConfirm, onCancel }: OrganizeTaxonomyDialogProps) {
  const language = useLanguage();
  const [level, setLevel] = useState<TaxonLevel>("species");
  const current = useMemo(() => (open ? plan(level) : null), [open, plan, level, language]);
  const albums = library === "photos";
  // In Photos the last name is the album, and everything sits in Still Bird's own folder.
  const example = current?.example ? (albums ? [PHOTOS_ORGANIZE_FOLDER, ...current.example] : current.example) : null;
  return (
    <AlertDialog open={open} onOpenChange={(next) => { if (!next && !busy) onCancel(); }}>
      <AlertDialogContent className="sm:max-w-[520px]">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {!current || current.files.length === 0
              ? t("Organize by taxonomy")
              : albums
                ? plural(current.files.length, "Add {count} item to taxonomy albums in Photos?", "Add {count} items to taxonomy albums in Photos?")
                : plural(current.files.length, "Organize {count} file by taxonomy?", "Organize {count} files by taxonomy?")}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {albums
              ? t("Each item joins an album named for its bird at the level you choose, inside folders for the levels above it, in a Still Bird folder in Photos. A bird identified only to a broader level goes as deep as it was identified. An item can be in many albums, so nothing is moved, copied, or deleted, and Undo takes the items out again.")
              : t("Files move into nested folders inside this folder, named for each bird's order, family, genus and species, down to the level you choose. A bird identified only to a broader level goes as deep as it was identified. Nothing is copied, replaced, or deleted, and Undo moves them back.")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="flex flex-col gap-3">
          <div role="radiogroup" aria-label={t("Organize down to")} className="grid grid-cols-4 gap-1 rounded-xl border bg-muted/40 p-1 text-[13px]">
            {TAXON_LEVELS.map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={level === value}
                disabled={busy}
                onClick={() => setLevel(value)}
                className={cn("h-8 rounded-lg text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50", level === value && "bg-background font-medium text-primary shadow-sm hover:text-primary")}
              >
                {t(LEVEL_NAMES[value])}
              </button>
            ))}
          </div>
          {albums && sort && (["group", "within"] as const).map((key) => {
            const title = t(key === "group" ? "Sort groups" : "Sort within groups");
            const labels = key === "group" ? groupSortLabels : withinSortLabels;
            return (
              <div key={key} className="flex items-center justify-between gap-2 text-sm">
                <span>{title}</span>
                <Select value={sort[key]} disabled={busy} onValueChange={(value) => onSortChange({ ...sort, [key]: value })}>
                  <SelectTrigger size="sm" aria-label={title}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {Object.entries(labels).map(([value, label]) => <SelectItem key={value} value={value}>{t(label)}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            );
          })}
          {example ? (
            <div className="rounded-xl border bg-card px-3 py-2.5" data-testid="organize-taxonomy-example">
              <p className="eyebrow text-muted-foreground">{t("For example")}</p>
              <p className="mt-1 flex flex-wrap items-center gap-x-1 gap-y-0.5 text-[12.5px]" data-selectable>
                {example.map((name, index) => {
                  const Icon = albums && index === example.length - 1 ? Images : Folder;
                  return (
                    <span key={`${index}-${name}`} className="inline-flex items-center gap-1">
                      {index > 0 ? <ChevronRight className="size-3 text-muted-foreground" aria-hidden="true" /> : null}
                      <Icon className="size-3.5 text-primary" aria-hidden="true" />
                      {name}
                    </span>
                  );
                })}
              </p>
            </div>
          ) : null}
          {current ? (
            <ul className="flex flex-col gap-1 text-[12.5px] text-muted-foreground">
              {current.files.length === 0 ? null : albums ? (
                <li>{plural(current.folders, "{count} album will hold the items.", "{count} albums will hold the items.")}</li>
              ) : (
                <li>{plural(current.folders, "{count} folder will hold the moved files.", "{count} folders will hold the moved files.")}</li>
              )}
              {current.inPlace > 0 ? <li>{plural(current.inPlace, "{count} file is already in its folder.", "{count} files are already in their folders.")}</li> : null}
              {current.unplaced === 0 ? null : albums ? (
                <li>{plural(current.unplaced, "{count} item without an identified bird is left out.", "{count} items without an identified bird are left out.")}</li>
              ) : (
                <li>{plural(current.unplaced, "{count} file without an identified bird stays where it is.", "{count} files without an identified bird stay where they are.")}</li>
              )}
              {current.files.length === 0 ? (
                <li className="font-medium text-foreground">{albums ? t("There's nothing to add at this level.") : t("There's nothing to move at this level.")}</li>
              ) : null}
            </ul>
          ) : null}
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy} className="rounded-full">{t("Cancel")}</AlertDialogCancel>
          <AlertDialogAction
            disabled={busy || !current || current.files.length === 0}
            className="rounded-full"
            onClick={(event) => {
              event.preventDefault();
              if (current) onConfirm(current);
            }}
          >
            {t("Organize")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
