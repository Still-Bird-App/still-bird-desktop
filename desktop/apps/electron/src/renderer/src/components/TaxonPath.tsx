import { Fragment } from "react";
import { ChevronRight } from "lucide-react";
import { placeBird, type IdentifiedBird } from "../../../shared/birdTaxonomy";
import { taxonPath } from "@/model/birdNames";
import { t, useLanguage } from "@/lib/i18n";
import { cn } from "@/lib/utils";

const LEVEL_NAMES = { order: "Order", family: "Family", genus: "Genus", species: "Species" } as const;

/** Where a bird sits in the taxonomy: order › family › genus, as far as it was identified. */
export function TaxonPath({ bird, className }: { bird: IdentifiedBird | null | undefined; className?: string }) {
  useLanguage();
  const steps = taxonPath(placeBird(bird));
  if (steps.length === 0) return null;
  return (
    <p className={cn("flex flex-wrap items-center gap-x-1 gap-y-0.5 text-[12px] text-muted-foreground", className)} aria-label={t("Taxonomy")} data-testid="taxon-path" data-selectable>
      {steps.map((step, index) => (
        <Fragment key={step.level}>
          {index > 0 ? <ChevronRight className="size-3 shrink-0 opacity-60" aria-hidden="true" /> : null}
          <span title={step.scientific ? `${t(LEVEL_NAMES[step.level])} · ${step.scientific}` : t(LEVEL_NAMES[step.level])} className={cn(step.latin && "italic")}>
            {step.name}
          </span>
        </Fragment>
      ))}
    </p>
  );
}
