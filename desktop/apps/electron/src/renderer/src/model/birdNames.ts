import { birdGenus, familyByEnglishName, type BirdPlacement, type TaxonFamily, type TaxonGenus, type TaxonLevel, type TaxonOrder } from "../../../shared/birdTaxonomy";
import { language, t } from "@/lib/i18n";

/**
 * Common names in the interface language, by eBird species code. Saved results
 * keep English labels and codes; these names are display-only, as on the Mac.
 */
let chinese = new Map<string, string>();

export function setChineseNames(names: ReadonlyMap<string, string> | Record<string, string>) {
  chinese = names instanceof Map ? new Map(names) : new Map(Object.entries(names));
}

export function chineseName(code: string | null | undefined): string | undefined {
  return code ? chinese.get(code) : undefined;
}

/** The name to show for a species label, in the interface language when known. */
export function localBirdName(label: string, code: string | null | undefined): string {
  if (language() !== "zh-Hans") return label;
  if (code) return chineseName(code) ?? label;
  if (label === "Unknown bird") return t("Unknown bird");
  // A genus result, such as `Egretta sp.`, takes the genus' name when it has one.
  const genus = /^([A-Z][a-z]+)\s+spp?\.$/.exec(label.trim());
  if (genus) return birdGenus(genus[1])?.zh ?? label;
  return familyByEnglishName(label)?.zh ?? label;
}

/** An order's name: Chinese in Chinese, its scientific name otherwise. */
export function orderName(order: TaxonOrder): string {
  return language() === "zh-Hans" ? order.zh : order.name;
}

/** A family's name: Chinese in Chinese, eBird's English name otherwise. */
export function familyName(family: TaxonFamily): string {
  return language() === "zh-Hans" ? family.zh : family.english;
}

/** A genus' name: Chinese in Chinese where it has one, its scientific name otherwise. */
export function genusName(genus: TaxonGenus): string {
  return (language() === "zh-Hans" && genus.zh) || genus.name;
}

/** `latin` marks a step shown by its scientific name, which is set in italics. */
export type TaxonStep = { level: TaxonLevel; name: string; scientific: string | null; latin?: boolean };

/**
 * A bird's place from its order down to its genus, as far as identification placed it.
 * The species itself is the bird's own name, shown beside the path.
 */
export function taxonPath(placement: BirdPlacement | undefined): TaxonStep[] {
  if (!placement) return [];
  const steps: TaxonStep[] = [
    { level: "order", name: orderName(placement.order), scientific: language() === "zh-Hans" ? placement.order.name : null },
    { level: "family", name: familyName(placement.family), scientific: placement.family.name },
  ];
  if (placement.genus) {
    const name = genusName(placement.genus);
    steps.push(name === placement.genus.name
      ? { level: "genus", name, scientific: null, latin: true }
      : { level: "genus", name, scientific: placement.genus.name });
  }
  return steps;
}
