import { describe, expect, it } from "vitest";
import { gridFromPhotos, type BirdInsight } from "./browse";
import { applyShortcut } from "./shortcuts";
import {
  BIRD_ROW_LIMIT,
  commitVisibleChange,
  libraryCounts,
  UNKNOWN_BIRD,
  visibleGrid,
  reviewChanges,
  visibleSpecies,
  workspaceTitle,
} from "./libraryView";

function insight(path: string, label: string, level: string, recommended = false): BirdInsight {
  return {
    path,
    label,
    level,
    confidence: 0.9,
    detectorScore: 0.8,
    qualityScore: recommended ? 92 : 70,
    focusScore: 90,
    exposureScore: 88,
    subjectSizeScore: 80,
    recommended,
  };
}

const photos = [
  { name: "a.jpg", relativePath: "a.jpg", path: "/pics/a.jpg", bytes: 1, modifiedUnixMs: 1, extension: "jpg", mark: "keep" },
  { name: "b.jpg", relativePath: "b.jpg", path: "/pics/b.jpg", bytes: 1, modifiedUnixMs: 1, extension: "jpg" },
  { name: "c.jpg", relativePath: "c.jpg", path: "/pics/c.jpg", bytes: 1, modifiedUnixMs: 1, extension: "jpg", mark: "trash" },
  { name: "d.jpg", relativePath: "d.jpg", path: "/pics/d.jpg", bytes: 1, modifiedUnixMs: 1, extension: "jpg" },
];

const birds: Record<string, BirdInsight> = {
  "/pics/a.jpg": insight("/pics/a.jpg", "Collared Kingfisher", "species", true),
  "/pics/b.jpg": insight("/pics/b.jpg", "Yellow-vented Bulbul", "species"),
  "/pics/c.jpg": insight("/pics/c.jpg", "No bird found", "noBird"),
  "/pics/d.jpg": insight("/pics/d.jpg", UNKNOWN_BIRD, "unknown"),
};

describe("library sidebar counts", () => {
  const library = gridFromPhotos(photos);

  it("counts favorites, trash, recommended shots, and found species", () => {
    expect(libraryCounts(library, birds)).toMatchObject({
      all: 4,
      favorites: 1,
      trash: 1,
      best: 1,
      species: [
        { label: "Collared Kingfisher", count: 1 },
        { label: "Yellow-vented Bulbul", count: 1 },
        { label: UNKNOWN_BIRD, count: 1 },
      ],
    });
  });

  it("puts the most common species first and keeps unknown birds last", () => {
    const crowded = gridFromPhotos(
      ["auk", "auk2", "unknown", "unknown2", "unknown3", "zebra"].map((name) => ({
        name: `${name}.jpg`,
        relativePath: `${name}.jpg`,
        path: `/pics/${name}.jpg`,
        bytes: 1,
        modifiedUnixMs: 1,
        extension: "jpg",
      })),
    );
    const grouped = {
      "/pics/auk.jpg": insight("/pics/auk.jpg", "Auk", "genus"),
      "/pics/auk2.jpg": insight("/pics/auk2.jpg", "Auk", "genus"),
      "/pics/unknown.jpg": insight("/pics/unknown.jpg", UNKNOWN_BIRD, "unknown"),
      "/pics/unknown2.jpg": insight("/pics/unknown2.jpg", UNKNOWN_BIRD, "unknown"),
      "/pics/unknown3.jpg": insight("/pics/unknown3.jpg", UNKNOWN_BIRD, "unknown"),
      "/pics/zebra.jpg": insight("/pics/zebra.jpg", "Zebra Dove", "species"),
    };
    expect(libraryCounts(crowded, grouped).species.map((bird) => bird.label)).toEqual([
      "Auk",
      "Zebra Dove",
      UNKNOWN_BIRD,
    ]);
  });

  it("keeps a selected species visible beyond the short list", () => {
    const species = Array.from({ length: BIRD_ROW_LIMIT + 2 }, (_, index) => ({
      label: `Bird ${index}`,
      count: BIRD_ROW_LIMIT + 2 - index,
    }));
    const selected = species[species.length - 1]?.label ?? "";
    const shown = visibleSpecies(species, selected, false);
    expect(shown).toHaveLength(BIRD_ROW_LIMIT + 1);
    expect(shown.at(-1)?.label).toBe(selected);
    expect(visibleSpecies(species, selected, true)).toHaveLength(species.length);
  });

  it("filters the grid without dropping the hidden photos from the library", () => {
    expect(visibleGrid(library, { kind: "favorites" }, birds).paths).toEqual(["/pics/a.jpg"]);
    expect(visibleGrid(library, { kind: "trash" }, birds).paths).toEqual(["/pics/c.jpg"]);
    expect(visibleGrid(library, { kind: "best" }, birds).paths).toEqual(["/pics/a.jpg"]);
    expect(visibleGrid(library, { kind: "species", label: "Yellow-vented Bulbul" }, birds).paths).toEqual([
      "/pics/b.jpg",
    ]);
    expect(visibleGrid(library, { kind: "species", label: "No bird found" }, birds).paths).toEqual([]);
  });

  it("writes a rating from the filtered grid back to the right photo", () => {
    const visible = visibleGrid(library, { kind: "favorites" }, birds);
    const rated = applyShortcut(visible, { key: "4", repeat: false });
    const next = commitVisibleChange(library, rated, { kind: "favorites" }, birds);
    expect(next.ratings[0]).toBe(4);
    expect(next.ratings.slice(1)).toEqual([0, 0, 0]);
    expect(reviewChanges(library, next)).toEqual([{ path: library.paths![0], index: 0, rating: library.ratings[0], mark: "keep" }]);
    expect(next.paths).toEqual(library.paths);
  });

  it("moves focus to the next favorite after the current one leaves that view", () => {
    const two = gridFromPhotos([
      photos[0],
      { ...photos[1], mark: "keep" },
    ]);
    const visible = visibleGrid(two, { kind: "favorites" }, birds);
    const trashed = applyShortcut(visible, { key: "Backspace", repeat: false });
    const next = commitVisibleChange(two, trashed, { kind: "favorites" }, birds);
    expect(next.marks[0]).toBe("trash");
    expect(next.focus).toBe(1);
    expect(next.preview).toBe(false);
    expect(visibleGrid(next, { kind: "favorites" }, birds).paths).toEqual(["/pics/b.jpg"]);
  });

  it("names the workspace after the open folder or the active filter", () => {
    expect(workspaceTitle({ kind: "all" }, null)).toBe("Library");
    expect(workspaceTitle({ kind: "all" }, "/pics")).toBe("pics");
    expect(workspaceTitle({ kind: "species", label: "Auk" }, "/pics")).toBe("Auk");
  });
});

it("navigates partial grouped rows and preserves the focused path through regrouping", () => {
  const library = gridFromPhotos(photos.map((p, i) => ({ ...p, rating: i === 0 ? 5 : 1 })));
  library.columns = 2;
  const options = { grouping: "rating" as const };
  const visible = visibleGrid(library, { kind: "all" }, {}, options);
  expect(visible.groups?.map(g => g.total)).toEqual([1, 3]);
  const down = applyShortcut(visible, { key: "ArrowDown", repeat: false });
  expect(down.focus).toBe(1);
  expect(applyShortcut(down, { key: "ArrowDown", repeat: false }).focus).toBe(3);
  const updated = commitVisibleChange(library, down, { kind: "all" }, {}, options);
  expect(updated.paths?.[updated.focus]).toBe("/pics/b.jpg");
});

it("sorts each group by the selected inspector score, preserving ties and placing unscored photos last", () => {
  const samples = ["z", "y", "x", "w", "v", "u", "t"].map((name, index) => ({
    ...photos[0], name, path: name, rating: index === 2 ? 1 : 5,
  }));
  const library = gridFromPhotos(samples);
  const scored = (name: string, qualityScore: number | null, focusScore: number | null) => ({
    ...insight(name, "Owl", "species"), qualityScore, focusScore,
  });
  const scores = {
    z: scored("z", null, null), y: scored("y", 0, 90), x: scored("x", 100, 100),
    v: scored("v", 80, 20), u: scored("u", 80, null), t: scored("t", null, 90),
  };
  for (const withinSort of ["qualityScore", "focusScore"] as const) {
    const grid = visibleGrid(library, { kind: "all" }, scores, { grouping: "rating", withinSort });
    expect(grid.groups?.map(group => group.total)).toEqual([6, 1]);
    expect(grid.paths).toEqual(withinSort === "qualityScore"
      ? ["v", "u", "y", "z", "w", "t", "x"]
      : ["y", "t", "v", "z", "w", "u", "x"]);
  }
});

it("groups photos by order, family or genus, in taxonomic order by default", () => {
  const samples = ["k1", "k2", "g", "f", "o", "u"].map((name) => ({ ...photos[1], name, path: name }));
  const library = gridFromPhotos(samples);
  const placed: Record<string, BirdInsight> = {
    k1: { ...insight("k1", "Collared Kingfisher", "species"), speciesCode: "colkin1" },
    k2: { ...insight("k2", "Collared Kingfisher", "species"), speciesCode: "colkin1" },
    g: insight("g", "Todiramphus sp.", "genus"),
    f: insight("f", "Kingfishers", "family"),
    o: { ...insight("o", "Black-naped Oriole", "species"), speciesCode: "blnori1" },
    u: insight("u", UNKNOWN_BIRD, "unknown"),
  };
  const grouped = (grouping: "order" | "family" | "genus", groupSort?: "count" | "taxonomy") => {
    const grid = visibleGrid(library, { kind: "all" }, placed, { grouping, groupSort: groupSort ?? (grouping === "order" ? undefined : "taxonomy") });
    return grid.groups?.map((group) => `${group.label}:${group.total}`);
  };
  expect(grouped("order")).toEqual(["Coraciiformes:4", "Passeriformes:1", "Unclassified:1"]);
  expect(grouped("family")).toEqual(["Kingfishers:4", "Old World Orioles:1", "Unclassified:1"]);
  expect(grouped("genus")).toEqual(["Todiramphus:3", "Oriolus:1", "Unclassified:2"]);
  expect(grouped("order", "count")).toEqual(["Coraciiformes:4", "Passeriformes:1", "Unclassified:1"]);
});
