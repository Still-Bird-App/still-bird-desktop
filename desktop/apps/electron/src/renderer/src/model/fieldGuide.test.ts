import { describe, expect, it } from "vitest";
import { fieldGuideLevel, type FieldGuide } from "../../../shared/fieldGuide";
import type { BirdInsight } from "./browse";
import { collectable, guideByTaxonomy, guideStatus, indexGuide, newBirds } from "./fieldGuide";

function insight(path: string, label: string, code: string | null, extra: Partial<BirdInsight> = {}): BirdInsight {
  return { path, label, level: "species", confidence: 0.9, detectorScore: 0.9, qualityScore: null, focusScore: null, exposureScore: null, subjectSizeScore: null, recommended: false, speciesCode: code, ...extra };
}

const guide: FieldGuide = {
  folder: "/guide",
  species: [{
    key: "colkin1", code: "colkin1", label: "Collared Kingfisher", scientificName: null, firstCollectedAt: 1,
    photos: [{ id: "1", file: "a.jpg", filePath: "/guide/a.jpg", previewPath: "/guide/p/1.jpg", sourcePath: "/pics/k1.jpg", name: "k1.jpg", collectedAt: 1 }],
  }],
};

describe("field guide model", () => {
  it("collects only photos that carry a species", () => {
    expect(collectable(insight("/a", "Collared Kingfisher", "colkin1"))).toBe(true);
    expect(collectable(insight("/a", "Collared Kingfisher", "colkin1", { manual: true }))).toBe(true);
    expect(collectable(insight("/a", "Kingfishers", null, { level: "family" }))).toBe(false);
    expect(collectable(insight("/a", "No bird", null, { level: "noBird" }))).toBe(false);
    expect(collectable(insight("/a", "Collared Kingfisher", "colkin1", { speciesAnalyzed: false }))).toBe(false);
    expect(collectable(undefined)).toBe(false);
  });

  it("says what each photo is to the guide", () => {
    const index = indexGuide(guide);
    expect(guideStatus("/pics/k1.jpg", insight("/pics/k1.jpg", "Collared Kingfisher", "colkin1"), index)).toBe("collected");
    expect(guideStatus("/pics/k2.jpg", insight("/pics/k2.jpg", "Collared Kingfisher", "colkin1"), index)).toBe("known");
    expect(guideStatus("/pics/o.jpg", insight("/pics/o.jpg", "Black-naped Oriole", "bknori1"), index)).toBe("new");
    expect(guideStatus("/pics/x.jpg", undefined, index)).toBeNull();
    expect(index.number.get("colkin1")).toBe(1);
  });

  it("finds the species the guide lacks, with each one's best photo first", () => {
    const birds: Record<string, BirdInsight> = {
      "/k2": insight("/k2", "Collared Kingfisher", "colkin1"),
      "/o1": insight("/o1", "Black-naped Oriole", "bknori1", { qualityScore: 60 }),
      "/o2": insight("/o2", "Black-naped Oriole", "bknori1", { qualityScore: 91 }),
      "/s1": insight("/s1", "Mystery Sunbird", null, { confidence: 0.4 }),
      "/s2": insight("/s2", "Mystery Sunbird", null, { manual: true, confidence: 0 }),
      "/n": insight("/n", "No bird", null, { level: "noBird" }),
    };
    const found = newBirds(["/k2", "/o1", "/o2", "/s1", "/s2", "/n"], birds, indexGuide(guide));
    expect(found.map((bird) => [bird.key, bird.paths])).toEqual([
      ["bknori1", ["/o2", "/o1"]],
      ["label:Mystery Sunbird", ["/s2", "/s1"]],
    ]);
  });

  it("names the collector's level and what the next one takes", () => {
    expect(fieldGuideLevel(0)).toMatchObject({ index: 0, title: "New field guide", next: { at: 1, remaining: 1 } });
    expect(fieldGuideLevel(6)).toMatchObject({ index: 2, title: "Fledgling", next: { at: 10, title: "Backyard birder", remaining: 4 }, progress: 0.2 });
    expect(fieldGuideLevel(1000)).toMatchObject({ title: "Legend of the flyway", next: null, progress: 1 });
  });
});

describe("field guide by taxonomy", () => {
  const species = (code: string | null, label: string, scientificName: string | null = null) => ({ key: code ?? `label:${label}`, code, label, scientificName, firstCollectedAt: 1, photos: guide.species[0].photos });
  const collection: FieldGuide = { folder: "/guide", species: [
    species("blnori1", "Black-naped Oriole"), species("colkin1", "Collared Kingfisher"), species(null, "Mystery bird"),
  ] };
  const checklist = [
    { code: "colkin1", commonName: "Collared Kingfisher", scientificName: "Todiramphus chloris" },
    { code: "comkin1", commonName: "Common Kingfisher", scientificName: "Alcedo atthis" },
    { code: "blnori1", commonName: "Black-naped Oriole", scientificName: "Oriolus chinensis" },
    { code: "lewduc1", commonName: "Lesser Whistling-Duck", scientificName: "Dendrocygna javanica" },
  ];

  it("lists orders and families in taxonomic order with their counts, and unplaced birds last", () => {
    const orders = guideByTaxonomy(collection, checklist);
    expect(orders.map((group) => [group.order?.name ?? null, group.found, group.total])).toEqual([
      ["Anseriformes", 0, 1], ["Coraciiformes", 1, 2], ["Passeriformes", 1, 1], [null, 1, 1],
    ]);
    const kingfishers = orders[1].families[0];
    expect(kingfishers.family?.name).toBe("Alcedinidae");
    expect(kingfishers.collected.map((item) => item.code)).toEqual(["colkin1"]);
    expect(kingfishers.missing.map((item) => item.code)).toEqual(["comkin1"]);
    expect(orders[3].families[0].collected.map((item) => item.label)).toEqual(["Mystery bird"]);
  });

  it("keeps the counts while showing only some species", () => {
    const orders = guideByTaxonomy(collection, checklist, (item) => item.code === "colkin1", () => false);
    expect(orders.map((group) => group.families.flatMap((family) => [...family.collected.map((item) => item.key), ...family.missing.map((item) => item.code)]))).toEqual([[], ["colkin1"], [], []]);
    expect(orders[1]).toMatchObject({ found: 1, total: 2 });
  });

  it("places a species collected without a code by its genus", () => {
    const orders = guideByTaxonomy({ folder: "/guide", species: [species(null, "A kingfisher", "Todiramphus sanctus")] }, null);
    expect(orders.map((group) => group.order?.name)).toEqual(["Coraciiformes"]);
  });
});
