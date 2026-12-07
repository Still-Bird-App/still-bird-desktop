import { afterEach, describe, expect, it } from "vitest";
import type { BirdInsight } from "./browse";
import { setChineseNames } from "./birdNames";
import { folderName, planTaxonomy, taxonomySortPreferences, type TaxonomySort } from "./organizeTaxonomy";
import { setLanguage } from "@/lib/i18n";

function bird(path: string, label: string, level: string, speciesCode: string | null = null): BirdInsight {
  return { path, label, level, speciesCode, confidence: 0.9, detectorScore: 0.9, qualityScore: 70, focusScore: 70, exposureScore: 70, subjectSizeScore: 70, recommended: false };
}

const files = Object.fromEntries(["k.jpg", "g.jpg", "f.jpg", "u.jpg", "n.jpg"].map((name) => [`/pics/${name}`, { bytes: 1, modifiedUnixMs: 2 }]));
const birds = {
  "/pics/k.jpg": bird("/pics/k.jpg", "Collared Kingfisher", "species", "colkin1"),
  "/pics/g.jpg": bird("/pics/g.jpg", "Todiramphus sp.", "genus"),
  "/pics/f.jpg": bird("/pics/f.jpg", "Kingfishers", "family"),
  "/pics/u.jpg": bird("/pics/u.jpg", "Unknown bird", "unknown"),
};

afterEach(() => {
  setLanguage("en");
  setChineseNames({});
});

describe("organizing by taxonomy", () => {
  it("nests each bird's folders down to the chosen level, or as far as it was identified", () => {
    setLanguage("en");
    const plan = planTaxonomy("/pics", Object.keys(files), files, birds, "species");
    expect(plan.files.map((file) => [file.path, file.folder])).toEqual([
      ["/pics/k.jpg", ["Coraciiformes", "Kingfishers", "Todiramphus", "Collared Kingfisher"]],
      ["/pics/g.jpg", ["Coraciiformes", "Kingfishers", "Todiramphus"]],
      ["/pics/f.jpg", ["Coraciiformes", "Kingfishers"]],
    ]);
    expect(plan).toMatchObject({ folders: 3, unplaced: 2, inPlace: 0, example: ["Coraciiformes", "Kingfishers", "Todiramphus", "Collared Kingfisher"] });
    expect(planTaxonomy("/pics", Object.keys(files), files, birds, "family").files.map((file) => file.folder.join("/"))).toEqual(Array(3).fill("Coraciiformes/Kingfishers"));
  });

  it("names folders in Chinese with their scientific names, and leaves files already in place", () => {
    setLanguage("zh-Hans");
    setChineseNames({ colkin1: "白领翡翠" });
    const inside = "/pics/佛法僧目 Coraciiformes/翠鸟科 Alcedinidae/领翡翠属 Todiramphus/白领翡翠 Collared Kingfisher/k.jpg";
    const plan = planTaxonomy("/pics", [inside, "/pics/g.jpg"], { ...files, [inside]: files["/pics/k.jpg"] },
      { ...birds, [inside]: birds["/pics/k.jpg"] }, "species");
    expect(plan.inPlace).toBe(1);
    expect(plan.files.map((file) => file.folder)).toEqual([["佛法僧目 Coraciiformes", "翠鸟科 Alcedinidae", "领翡翠属 Todiramphus"]]);
    // A genus no source names in Chinese keeps its scientific name.
    const gull = { "/pics/gull.jpg": bird("/pics/gull.jpg", "Black-headed Gull", "species", "bkhgul") };
    expect(planTaxonomy("/pics", ["/pics/gull.jpg"], { "/pics/gull.jpg": files["/pics/k.jpg"] }, gull, "genus").files[0].folder)
      .toEqual(["鸻形目 Charadriiformes", "鸥科 Laridae", "Chroicocephalus"]);
  });

  it("offers every placed item to albums in the Photos library, in taxonomic order", () => {
    setLanguage("en");
    const root = "/data/Apple Photos/Albums/A~L0~040/Field day";
    const item = (id: string) => `/data/Apple Photos/Originals/${id}/L0/001/IMG.JPG`;
    const paths = ["gull", "kingfisher", "family", "genus", "unknown"].map(item);
    const sizes = Object.fromEntries(paths.map((path) => [path, { bytes: 1, modifiedUnixMs: 2 }]));
    const found = {
      [item("gull")]: bird(item("gull"), "Black-headed Gull", "species", "bkhgul"),
      [item("kingfisher")]: bird(item("kingfisher"), "Collared Kingfisher", "species", "colkin1"),
      [item("family")]: bird(item("family"), "Kingfishers", "family"),
      [item("genus")]: bird(item("genus"), "Todiramphus sp.", "genus"),
    };
    const plan = planTaxonomy(root, paths, sizes, found, "species", taxonomySortPreferences({}));
    // Gulls come before kingfishers in the sequence, and a broader result before what is inside it.
    expect(plan.files.map((file) => file.folder.join(" > "))).toEqual([
      "Charadriiformes > Gulls, Terns, and Skimmers > Chroicocephalus > Black-headed Gull",
      "Coraciiformes > Kingfishers",
      "Coraciiformes > Kingfishers > Todiramphus",
      "Coraciiformes > Kingfishers > Todiramphus > Collared Kingfisher",
    ]);
    expect(plan).toMatchObject({ folders: 4, inPlace: 0, unplaced: 1 });
    expect(planTaxonomy(root, paths, sizes, found, "order", taxonomySortPreferences({}))).toMatchObject({ folders: 2, example: ["Charadriiformes"] });
  });

  it.each([
    ["taxonomy", ["gull", "family", "genus", "king2", "king10"]],
    ["count_asc", ["gull", "family", "genus", "king2", "king10"]],
    ["count_desc", ["king2", "king10", "genus", "family", "gull"]],
    ["name_asc", ["gull", "family", "genus", "king2", "king10"]],
    ["name_desc", ["family", "genus", "king2", "king10", "gull"]],
  ] as const)("orders sibling folders and albums by %s, including broader identifications", (group, expected) => {
    setLanguage("en");
    const found = { family: birds["/pics/f.jpg"], genus: birds["/pics/g.jpg"], king10: birds["/pics/k.jpg"],
      king2: birds["/pics/k.jpg"], gull: bird("gull", "Black-headed Gull", "species", "bkhgul") };
    const paths = Object.keys(found);
    const stamps = Object.fromEntries(paths.map(path => [path, { bytes: 1, modifiedUnixMs: 42 }]));
    expect(planTaxonomy("", paths, stamps, found, "species", { group, within: "name_asc" }).files.map(file => file.path)).toEqual(expected);
  });

  it("breaks equal counts by the localized album name, naturally in both count directions", () => {
    setLanguage("zh-Hans");
    setChineseNames({ sackin1: "白鸟10", colkin1: "白鸟2", blbkin3: "阿鸟" });
    const paths = ["sackin1", "colkin1", "blbkin3"];
    const stamps = Object.fromEntries(paths.map(path => [path, { bytes: 1, modifiedUnixMs: 2 }]));
    const found = Object.fromEntries(paths.map(code => [code, bird(code, code, "species", code)]));
    for (const group of ["count_desc", "count_asc", "name_asc"] as const) {
      const plan = planTaxonomy("", paths, stamps, found, "species", { group, within: "name_asc" });
      expect(plan.files.map(file => file.path)).toEqual(["blbkin3", "colkin1", "sackin1"]);
    }
  });

  it.each([
    ["date_desc", ["2", "10", "1", "3"]],
    ["date_asc", ["1", "2", "10", "3"]],
    ["rating_desc", ["1", "2", "10", "3"]],
    ["rating_asc", ["3", "2", "10", "1"]],
    ["qualityScore_desc", ["3", "2", "10", "1"]],
    ["focusScore_desc", ["1", "10", "3", "2"]],
    ["name_asc", ["1", "2", "3", "10"]],
    ["name_desc", ["10", "3", "2", "1"]],
  ] as const)("orders photos by %s within a single album", (within, expected) => {
    const paths = ["a", "b", "c", "d"];
    const names = ["10", "1", "3", "2"];
    const stamps = {
      a: { bytes: 1, capturedAt: "2026-05-01", modifiedUnixMs: 1 },
      b: { bytes: 1, capturedAt: "invalid", photosModifiedUnixMs: 2, modifiedUnixMs: Date.parse("2027-01-01") },
      c: { bytes: 1, photosModifiedUnixMs: null, modifiedUnixMs: 0 },
      d: { bytes: 1, modifiedUnixMs: Date.parse("2026-05-01") },
    };
    const found = Object.fromEntries(paths.map((path, i) => [path, { ...birds["/pics/k.jpg"],
      qualityScore: [0, null, 99, 10][i], focusScore: [10, 50, 0, null][i] }]));
    const plan = planTaxonomy("", paths, stamps, found, "order", { group: "taxonomy", within }, { names: names.map((name, i) => `${paths[i]}/L0/001/${name}`), ratings: [2, 5, 0, 2] });
    expect(plan.files.map(file => names[paths.indexOf(file.path)])).toEqual(expected);
  });

  it("uses only supported gallery preferences", () => {
    expect(taxonomySortPreferences({ groupSort: "count", groupDirection: "asc", withinSort: "rating", withinDirection: "desc" }))
      .toEqual({ group: "count_asc", within: "rating_desc" } satisfies TaxonomySort);
    expect(taxonomySortPreferences({ groupSort: "date", groupDirection: "asc", withinSort: "qualityScore", withinDirection: "asc" }))
      .toEqual({ group: "taxonomy", within: "date_desc" } satisfies TaxonomySort);
  });

  it("makes names any system accepts", () => {
    expect(folderName("白喉林莺/沙白喉林莺")).toBe("白喉林莺-沙白喉林莺");
    expect(folderName("  What? bird.  ")).toBe("What- bird");
    expect(folderName("..")).toBe("-");
  });
});
