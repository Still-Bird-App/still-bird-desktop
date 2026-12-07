import { afterEach, describe, expect, it } from "vitest";
import { placeBird } from "../../../shared/birdTaxonomy";
import { localBirdName, taxonPath } from "./birdNames";
import { setLanguage } from "@/lib/i18n";

describe("bird names", () => {
  afterEach(() => setLanguage("en"));

  it("names genera in Chinese where they have a Chinese name, and in Latin otherwise", () => {
    setLanguage("zh-Hans");
    expect(taxonPath(placeBird({ level: "genus", label: "Egretta sp." }))).toEqual([
      { level: "order", name: "鹈形目", scientific: "Pelecaniformes" },
      { level: "family", name: "鹭科", scientific: "Ardeidae" },
      { level: "genus", name: "白鹭属", scientific: "Egretta" },
    ]);
    expect(taxonPath(placeBird({ level: "species", label: "Black-headed Gull", speciesCode: "bkhgul" })).at(-1))
      .toEqual({ level: "genus", name: "Chroicocephalus", scientific: null, latin: true });
    expect(localBirdName("Egretta sp.", null)).toBe("白鹭属");
    expect(localBirdName("Chroicocephalus sp.", null)).toBe("Chroicocephalus sp.");

    setLanguage("en");
    expect(taxonPath(placeBird({ level: "genus", label: "Egretta sp." })).at(-1)).toEqual({ level: "genus", name: "Egretta", scientific: null, latin: true });
    expect(localBirdName("Egretta sp.", null)).toBe("Egretta sp.");
  });
});
