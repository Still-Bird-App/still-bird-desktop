import { useState } from "react";
import { ImagePlus } from "lucide-react";
import type { TaxonFamily, TaxonOrder } from "../../../shared/birdTaxonomy";
import type { SpeciesEntry } from "@/model/browse";
import { familyName, orderName } from "@/model/birdNames";
import type { GuideFamilyGroup, GuideOrderGroup } from "@/model/fieldGuide";
import { language, plural, t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { SpeciesPlate } from "@/components/FieldGuideView";

type FieldGuideTaxonomyProps = {
  groups: GuideOrderGroup[];
  numbers: ReadonlyMap<string, number>;
  /** Species in the open folder the guide doesn't have yet, by key, with their photo counts. */
  inFolder?: ReadonlyMap<string, { label: string; count: number }>;
  onOpen: (key: string) => void;
  onShowInFolder?: (label: string) => void;
};

const orderKey = (order: TaxonOrder | null) => order?.name ?? "";
const familyId = (family: TaxonFamily | null) => `field-guide-family-${family?.name ?? "unclassified"}`;

function orderLabel(order: TaxonOrder | null) {
  return order ? orderName(order) : t("Unclassified");
}

function familyLabel(family: TaxonFamily | null) {
  return family ? familyName(family) : t("Unclassified");
}

function Count({ found, total, className }: { found: number; total: number; className?: string }) {
  return (
    <span className={cn("shrink-0 text-[11.5px] tabular-nums text-muted-foreground", className)} aria-label={t("{found} of {total} species collected", { found, total })}>
      {found}
      <span className="opacity-70"> / {total}</span>
    </span>
  );
}

/**
 * The field guide by order and family: an outline of the orders, each with how much of it
 * is collected, beside the families' plates and the region's species still to find.
 */
export function FieldGuideTaxonomy({ groups, numbers, inFolder, onOpen, onShowInFolder }: FieldGuideTaxonomyProps) {
  const [chosen, setChosen] = useState<string | null>(null);
  const selected = chosen !== null && groups.some((group) => orderKey(group.order) === chosen) ? chosen : null;
  const shown = selected === null ? groups : groups.filter((group) => orderKey(group.order) === selected);
  const visible = (family: GuideFamilyGroup) => family.collected.length > 0 || family.missing.length > 0;
  const found = groups.reduce((sum, group) => sum + group.found, 0);
  const total = groups.reduce((sum, group) => sum + group.total, 0);
  const chinese = language() === "zh-Hans";

  return (
    <div className="grid grid-cols-[216px_minmax(0,1fr)] items-start gap-6" data-testid="field-guide-taxonomy">
      <nav aria-label={t("Orders and families")} className="sticky top-3 flex max-h-[calc(100vh-150px)] flex-col gap-px overflow-y-auto rounded-xl border bg-card p-1.5">
        <OutlineRow label={t("All orders")} found={found} total={total} active={selected === null} onClick={() => setChosen(null)} />
        {groups.map((group) => {
          const key = orderKey(group.order);
          const active = selected === key;
          return (
            <div key={key || "unclassified"} className="flex flex-col gap-px">
              <OutlineRow
                label={orderLabel(group.order)}
                detail={chinese ? group.order?.name : undefined}
                found={group.found}
                total={group.total}
                active={active}
                onClick={() => setChosen(active ? null : key)}
              />
              {active
                ? group.families.map((family) => (
                    <button
                      key={family.family?.name ?? "unclassified"}
                      type="button"
                      className="ml-3 flex items-center gap-2 rounded-md px-2 py-1 text-left text-[12px] text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50"
                      disabled={!visible(family)}
                      onClick={() => document.getElementById(familyId(family.family))?.scrollIntoView?.({ block: "start", behavior: "smooth" })}
                    >
                      <span className="min-w-0 flex-1 truncate">{familyLabel(family.family)}</span>
                      <Count found={family.found} total={family.total} />
                    </button>
                  ))
                : null}
            </div>
          );
        })}
      </nav>
      <div className="flex min-w-0 flex-col gap-8">
        {shown.map((group) => {
          const families = group.families.filter(visible);
          if (families.length === 0) return null;
          return (
            <section key={orderKey(group.order) || "unclassified"} aria-label={orderLabel(group.order)}>
              <header className="flex items-baseline gap-2 border-b pb-2">
                <h2 className="text-[17px] font-semibold tracking-[-0.01em]">{orderLabel(group.order)}</h2>
                {chinese && group.order ? <span className="text-[12px] text-muted-foreground italic">{group.order.name}</span> : null}
                <span className="flex-1" />
                <Count found={group.found} total={group.total} className="text-[12.5px]" />
              </header>
              {families.map((family) => (
                <section
                  key={family.family?.name ?? "unclassified"}
                  id={familyId(family.family)}
                  aria-label={familyLabel(family.family)}
                  className="mt-4 scroll-mt-3 [contain-intrinsic-size:auto_300px] [content-visibility:auto]"
                >
                  <h3 className="flex items-baseline gap-2 text-[13.5px] font-semibold">
                    {familyLabel(family.family)}
                    {family.family ? <span className="truncate text-[11.5px] font-normal text-muted-foreground italic">{family.family.name}</span> : null}
                    <span className="flex-1" />
                    <Count found={family.found} total={family.total} />
                  </h3>
                  {family.collected.length > 0 ? (
                    <ul className="mt-2.5 grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-3.5" aria-label={t("Collected species")}>
                      {family.collected.map((species) => (
                        <li key={species.key}>
                          <SpeciesPlate species={species} number={numbers.get(species.key) ?? 0} onOpen={() => onOpen(species.key)} />
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {family.missing.length > 0 ? (
                    <ul className="mt-2.5 flex flex-wrap gap-1.5" aria-label={t("Still to find")}>
                      {family.missing.map((entry) => (
                        <li key={entry.code}>
                          <MissingChip entry={entry} ready={inFolder?.get(entry.code)} onShowInFolder={onShowInFolder} />
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </section>
              ))}
            </section>
          );
        })}
        {shown.every((group) => !group.families.some(visible)) ? (
          <p className="text-[13px] text-muted-foreground" role="status">{t("No species match.")}</p>
        ) : null}
      </div>
    </div>
  );
}

function OutlineRow({ label, detail, found, total, active, onClick }: { label: string; detail?: string; found: number; total: number; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-current={active ? "true" : undefined}
      className={cn(
        "flex w-full flex-col gap-1 rounded-lg px-2.5 py-1.5 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50",
        active && "bg-secondary text-primary hover:bg-secondary",
      )}
      onClick={onClick}
    >
      <span className="flex w-full items-baseline gap-2">
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{label}</span>
        <Count found={found} total={total} />
      </span>
      {detail ? <span className="-mt-1 truncate text-[10.5px] text-muted-foreground italic">{detail}</span> : null}
      <span className="h-1 overflow-hidden rounded-full bg-muted" aria-hidden="true">
        <span className="block h-full rounded-full bg-primary/70" style={{ width: `${total ? Math.min(100, (found / total) * 100) : 0}%` }} />
      </span>
    </button>
  );
}

/** A species of the region the guide lacks; one with photos in the open folder leads to them. */
function MissingChip({ entry, ready, onShowInFolder }: { entry: SpeciesEntry; ready?: { label: string; count: number }; onShowInFolder?: (label: string) => void }) {
  const name = language() === "zh-Hans" ? entry.chineseName ?? entry.commonName : entry.commonName;
  if (ready && onShowInFolder) {
    return (
      <button
        type="button"
        className="inline-flex items-center gap-1.5 rounded-full border border-primary/45 bg-primary/8 px-2.5 py-1 text-[12px] font-medium text-primary outline-none hover:bg-primary/14 focus-visible:ring-2 focus-visible:ring-ring/50"
        title={t("Show these photos to add one to the field guide")}
        aria-label={`${name}, ${plural(ready.count, "{count} photo in this folder", "{count} photos in this folder")}`}
        onClick={() => onShowInFolder(ready.label)}
      >
        <ImagePlus className="size-3.5" strokeWidth={1.8} />
        {name}
        <span className="tabular-nums opacity-75">{ready.count}</span>
      </button>
    );
  }
  return (
    <span className="inline-flex rounded-full border border-dashed px-2.5 py-1 text-[12px] text-muted-foreground" title={[entry.commonName, entry.scientificName].filter(Boolean).join(" · ")}>
      {name}
    </span>
  );
}
