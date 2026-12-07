import data from "./birdTaxonomy.json";

/**
 * Orders, families and genera of every species Still can name, in eBird's taxonomic
 * sequence, written by `desktop/tools/bird-id/export_taxonomy.py` from the region lists.
 * A species is placed by its eBird code, so a bird is placed even when the region it was
 * identified in isn't the one loaded now.
 */
export type TaxonOrder = {
  /** Scientific name, such as `Passeriformes`. */
  name: string;
  zh: string;
  /** Place in the taxonomic sequence, from 0. */
  index: number;
  families: readonly TaxonFamily[];
};

export type TaxonFamily = {
  /** Scientific name, such as `Pycnonotidae`. */
  name: string;
  /** eBird's English name for the family, such as `Bulbuls`. */
  english: string;
  zh: string;
  /** Place in the taxonomic sequence, from 0. */
  index: number;
  order: TaxonOrder;
  genera: readonly TaxonGenus[];
  /** eBird codes, in taxonomic order. */
  species: readonly string[];
};

export type TaxonGenus = {
  /** Scientific name, such as `Pycnonotus`. */
  name: string;
  /** Chinese name, such as `鹎属`. Absent for the genera no source names in Chinese. */
  zh?: string;
  /** Place in the taxonomic sequence, from 0. */
  index: number;
  family: TaxonFamily;
  species: readonly string[];
};

export type Taxon = {
  order: TaxonOrder;
  family: TaxonFamily;
  genus: TaxonGenus;
  /** The species' place in the whole sequence, from 0. */
  rank: number;
};

const orders: TaxonOrder[] = [];
const byCode = new Map<string, Taxon>();
const byEnglish = new Map<string, TaxonFamily>();
const byFamily = new Map<string, TaxonFamily>();
const byGenus = new Map<string, TaxonGenus>();
{
  let familyIndex = 0;
  let genusIndex = 0;
  let rank = 0;
  data.orders.forEach((source, index) => {
    const families: TaxonFamily[] = [];
    const order: TaxonOrder = { name: source.name, zh: source.zh, index, families };
    for (const item of source.families) {
      const genera: TaxonGenus[] = [];
      const species: string[] = [];
      const family: TaxonFamily = { name: item.name, english: item.english, zh: item.zh, index: familyIndex++, order, genera, species };
      for (const entry of item.genera) {
        const genus: TaxonGenus = { name: entry.name, ...("zh" in entry && entry.zh ? { zh: entry.zh } : {}), index: genusIndex++, family, species: entry.species };
        genera.push(genus);
        byGenus.set(genus.name, genus);
        for (const code of entry.species) {
          species.push(code);
          byCode.set(code, { order, family, genus, rank: rank++ });
        }
      }
      families.push(family);
      byEnglish.set(family.english, family);
      byFamily.set(family.name, family);
    }
    orders.push(order);
  });
}

/** Every order, in taxonomic sequence. */
export function birdOrders(): readonly TaxonOrder[] {
  return orders;
}

export function taxonOf(code: string | null | undefined): Taxon | undefined {
  return code ? byCode.get(code) : undefined;
}

/** A family by its scientific name, such as `Pycnonotidae`. */
export function birdFamily(name: string): TaxonFamily | undefined {
  return byFamily.get(name);
}

export function birdGenus(name: string): TaxonGenus | undefined {
  return byGenus.get(name);
}

/** A family by eBird's English name, which identification gives a bird it can only place in a family. */
export function familyByEnglishName(name: string): TaxonFamily | undefined {
  return byEnglish.get(name);
}

/** The levels a bird can be grouped and organized by, from the broadest. */
export const TAXON_LEVELS = ["order", "family", "genus", "species"] as const;
export type TaxonLevel = (typeof TAXON_LEVELS)[number];

/** What identification says about a bird, as a saved result or a collected species carries it. */
export type IdentifiedBird = {
  level?: string | null;
  label: string;
  speciesCode?: string | null;
  scientificName?: string | null;
};

/**
 * How far a bird is placed: down to its species when identification named one, its genus
 * for a "Genus sp." result, its family for a family result. Unknown and missing birds,
 * and species outside every region list, are not placed.
 */
export type BirdPlacement = {
  order: TaxonOrder;
  family: TaxonFamily;
  genus?: TaxonGenus;
  /** Set when the bird is placed down to its species. */
  species?: { code: string; rank: number };
};

export function placeBird(bird: IdentifiedBird | null | undefined): BirdPlacement | undefined {
  if (!bird) return undefined;
  const taxon = taxonOf(bird.speciesCode);
  if (taxon) return { order: taxon.order, family: taxon.family, genus: taxon.genus, species: { code: bird.speciesCode!, rank: taxon.rank } };
  const label = bird.label.trim();
  if (bird.level === "genus") {
    const genus = birdGenus(label.replace(/\s+spp?\.$/, ""));
    return genus ? { order: genus.family.order, family: genus.family, genus } : undefined;
  }
  if (bird.level === "family") {
    const family = familyByEnglishName(label) ?? birdFamily(label);
    return family ? { order: family.order, family } : undefined;
  }
  // A species named by hand without a code still has a genus in its scientific name.
  if (bird.level === "species" && bird.scientificName) {
    const genus = birdGenus(bird.scientificName.trim().split(/\s+/)[0]);
    return genus ? { order: genus.family.order, family: genus.family, genus } : undefined;
  }
  return undefined;
}

/**
 * The group a placed bird falls in at one level, with its place in the taxonomic sequence.
 * A bird not placed that far, such as a genus result grouped by species, has none.
 */
export function taxonGroup(placement: BirdPlacement | undefined, level: TaxonLevel): { key: string; rank: number } | undefined {
  if (!placement) return undefined;
  switch (level) {
    case "order":
      return { key: placement.order.name, rank: placement.order.index };
    case "family":
      return { key: placement.family.name, rank: placement.family.index };
    case "genus":
      return placement.genus ? { key: placement.genus.name, rank: placement.genus.index } : undefined;
    case "species":
      return placement.species ? { key: placement.species.code, rank: placement.species.rank } : undefined;
  }
}
