"""Build the China pilot pack. GBIF species keys are resolved once and cached locally."""
import hashlib
import json
from urllib.parse import urlencode
from urllib.request import urlopen

from export_se_asia import BUNDLED, ROOT, cached, write_pack

# Interior sampling windows, not administrative boundaries.
WINDOWS = {"Beijing": ([39.5, 40.5], [116, 117]), "Harbin": ([45.5, 46], [126.3, 127])}
DATASET = "4fa7b334-ce0d-4e88-aaae-2e0c138d049e"


def counts(**bounds):
    params = dict(datasetKey=DATASET, country=["CN", "HK", "MO", "TW"], year="2000,2025",
                  occurrenceStatus="PRESENT", license="CC_BY_4_0", hasGeospatialIssue="false",
                  limit=0, facet="speciesKey", facetLimit=3000, **bounds)
    with urlopen("https://api.gbif.org/v1/occurrence/search?" + urlencode(params, doseq=True), timeout=90) as response:
        rows = json.load(response)["facets"][0]["counts"]
    if not rows or len(rows) >= params["facetLimit"]:
        raise ValueError("Missing or truncated species counts")
    return {r["name"]: r["count"] for r in rows}


def species_name(key):
    def fetch():
        with urlopen(f"https://api.gbif.org/v1/species/{int(key)}", timeout=90) as response:
            return json.load(response)
    return cached(f"gbif_species_{int(key)}.json", fetch).get("canonicalName")


def main():
    available = {}
    for stem in ("singapore", "malaysia", "sichuan"):
        src = json.loads((BUNDLED / f"{stem}.json").read_text())
        raw = (BUNDLED / f"{stem}-embeddings.bin").read_bytes()
        assert src["embeddingSize"] == 768 and src["logitScale"] == 100
        for i, bird in enumerate(src["species"]):
            bird.pop("reportRate", None)
            available[bird["scientificName"]] = bird, raw[i*3072:(i+1)*3072]

    national = counts()
    matches = {}
    keys = {}
    for key in national:
        name = species_name(key)
        if name in available:
            bird, vector = available[name]
            keys[key] = bird["code"]
            matches[bird["code"]] = bird, vector
    codes = sorted(matches)
    priors = []
    for city, (lat, lon) in WINDOWS.items():
        local = counts(decimalLatitude=",".join(map(str, lat)), decimalLongitude=",".join(map(str, lon)))
        observed = sorted({keys[k] for k, n in local.items() if k in keys and n >= 5})
        if not observed:
            raise ValueError(f"No matching species in {city}")
        priors.append(dict(name=city, latitude=lat, longitude=lon, codes=observed))
    catalog = dict(region="China (pilot)", embeddingSize=768, logitScale=100,
                   species=[matches[c][0] for c in codes], locationPriors=priors,
                   attribution="Cornell Lab of Ornithology, EOD via GBIF (doi:10.15468/aomfnb), CC BY 4.0. "
                   "Adapted national presence and local species lists, 2000–2025. "
                   "Names and vectors matched to Still Bird catalogs; Imageomics BioCLIP 2 (MIT).")
    vectors = b"".join(matches[c][1] for c in codes)
    catalog["id"] = "china-" + hashlib.sha256(json.dumps(catalog, sort_keys=True).encode() + vectors).hexdigest()[:12]
    pack = write_pack("china", json.dumps(catalog, ensure_ascii=False).encode(), vectors)
    path = ROOT / "desktop/apps/electron/src/shared/region-packs.json"
    packs = [p for p in json.loads(path.read_text()) if p["id"] != "china"]
    path.write_text(json.dumps([*packs, pack], indent=2) + "\n")
    print(len(national), len(codes), [(p["name"], len(p["codes"])) for p in priors])


if __name__ == "__main__":
    main()
