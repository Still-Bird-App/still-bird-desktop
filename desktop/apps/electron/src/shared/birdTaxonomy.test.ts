import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { birdFamily, birdGenus, birdOrders, familyByEnglishName, placeBird, taxonGroup, taxonOf } from "./birdTaxonomy";

const bundled = join(__dirname, "../../../../Resources/BirdID");

describe("bird taxonomy", () => {
  it("places a species in its order and family", () => {
    const kingfisher = taxonOf("colkin1");
    expect(kingfisher?.family.name).toBe("Alcedinidae");
    expect(kingfisher?.family.zh).toBe("翠鸟科");
    expect(kingfisher?.order.name).toBe("Coraciiformes");
    expect(kingfisher?.order.zh).toBe("佛法僧目");
    expect(kingfisher?.genus.name).toBe("Todiramphus");
    expect(taxonOf("not-a-bird")).toBeUndefined();
    expect(taxonOf(null)).toBeUndefined();
  });

  it("keeps orders, families and species in taxonomic sequence", () => {
    const orders = birdOrders();
    expect(orders[0].name).toBe("Casuariiformes");
    expect(orders.at(-1)?.name).toBe("Passeriformes");
    expect(orders.map((order) => order.index)).toEqual(orders.map((_, index) => index));
    const families = orders.flatMap((order) => order.families);
    expect(families.map((family) => family.index)).toEqual(families.map((_, index) => index));
    const ranks = families.flatMap((family) => family.species.map((code) => taxonOf(code)!.rank));
    expect(ranks).toEqual(ranks.map((_, index) => index));
    // Ducks before pigeons before songbirds.
    expect(taxonOf("lewduc1")!.rank).toBeLessThan(taxonOf("spodov")!.rank);
    expect(taxonOf("spodov")!.rank).toBeLessThan(taxonOf("yevbul1")!.rank);
  });

  it("finds a family by the English name identification gives it", () => {
    expect(familyByEnglishName("Bulbuls")?.zh).toBe("鹎科");
    expect(familyByEnglishName("Bulbuls")).toBe(birdFamily("Pycnonotidae"));
    expect(familyByEnglishName("Unknown bird")).toBeUndefined();
  });

  it("covers every species of the bundled region lists, with Chinese names", () => {
    for (const file of readdirSync(bundled).filter((name) => /^[a-z]+\.json$/.test(name))) {
      const catalog = JSON.parse(readFileSync(join(bundled, file), "utf8")) as { species: { code: string; family: string }[] };
      for (const species of catalog.species) expect(taxonOf(species.code)?.family.name, `${file} ${species.code}`).toBe(species.family);
    }
    for (const order of birdOrders()) {
      expect(order.zh).toMatch(/目$/);
      for (const family of order.families) expect(family.zh, family.name).toMatch(/科$/);
    }
  });

  it("names most genera in Chinese, each name its own, and leaves the rest in Latin", () => {
    const genera = birdOrders().flatMap((order) => order.families.flatMap((family) => family.genera));
    const named = genera.filter((genus) => genus.zh);
    for (const genus of named) expect(genus.zh, genus.name).toMatch(/^[\u3400-\u9fff]+属$/);
    expect(new Set(named.map((genus) => genus.zh)).size).toBe(named.length);
    expect(named.length / genera.length).toBeGreaterThan(0.8);
    expect([birdGenus("Egretta")?.zh, birdGenus("Upupa")?.zh, birdGenus("Clangula")?.zh]).toEqual(["白鹭属", "戴胜属", "长尾鸭属"]);
    expect(birdGenus("Chroicocephalus")?.zh).toBeUndefined();
  });

  it("places identification results as far as they go", () => {
    const species = placeBird({ level: "species", label: "Collared Kingfisher", speciesCode: "colkin1" });
    expect([species?.order.name, species?.family.name, species?.genus?.name, species?.species?.code]).toEqual(["Coraciiformes", "Alcedinidae", "Todiramphus", "colkin1"]);
    const genus = placeBird({ level: "genus", label: "Todiramphus sp." });
    expect([genus?.family.name, genus?.genus?.name, genus?.species]).toEqual(["Alcedinidae", "Todiramphus", undefined]);
    const family = placeBird({ level: "family", label: "Kingfishers" });
    expect([family?.order.name, family?.family.name, family?.genus]).toEqual(["Coraciiformes", "Alcedinidae", undefined]);
    expect(placeBird({ level: "species", label: "Someone's bird", speciesCode: null, scientificName: "Todiramphus sanctus" })?.genus?.name).toBe("Todiramphus");
    expect(placeBird({ level: "unknown", label: "Unknown bird" })).toBeUndefined();
    expect(placeBird({ level: "genus", label: "Nonexistus sp." })).toBeUndefined();

    expect(taxonGroup(species, "order")?.key).toBe("Coraciiformes");
    expect(taxonGroup(species, "species")).toEqual({ key: "colkin1", rank: taxonOf("colkin1")!.rank });
    expect(taxonGroup(genus, "genus")?.key).toBe("Todiramphus");
    expect(taxonGroup(genus, "species")).toBeUndefined();
    expect(taxonGroup(family, "genus")).toBeUndefined();
    expect(taxonGroup(undefined, "order")).toBeUndefined();
  });
});
