# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = ["torch", "open_clip_torch", "numpy"]
# ///
"""Build the Southeast Asia pack: one species list and one set of BioCLIP 2 vectors
shared by eleven countries, with each country's eBird record counts as its prior.

Species and counts come from the eBird Observation Dataset on GBIF (CC BY 4.0),
counted by eBird's own scientific name, so nothing depends on GBIF's taxonomy. A
species is listed when any one country has at least MIN_RECORDS records of it.
Names that eBird has since changed are matched through LUMPED, then by English name.

GBIF responses are kept in cache/, so a rebuild gives the same species and counts.
Delete cache/gbif_eod_*.json to count again. The vectors depend on the machine, so
the pack's version changes whenever they are regenerated.

    uv run export_se_asia.py
"""
import csv
import hashlib
import json
import time
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[3]
CACHE = Path(__file__).parent / "cache"
BUNDLED = ROOT / "desktop/Resources/BirdID"
DEST = ROOT / "desktop/region-packs"
MANIFEST = ROOT / "desktop/apps/electron/src/shared/region-packs.json"
TAXONOMY_URL = "https://api.ebird.org/v2/ref/taxonomy/ebird?fmt=csv&cat=species"
GBIF = "https://api.gbif.org/v1/occurrence/search?"
DATASET = "4fa7b334-ce0d-4e88-aaae-2e0c138d049e"  # EOD – eBird Observation Dataset
YEARS = "2000,2025"
MIN_RECORDS = 2
# Area ID (also the ID of the country pack it replaces), name and ISO code.
COUNTRIES = {
    "brunei": ("Brunei", "BN"), "cambodia": ("Cambodia", "KH"), "indonesia": ("Indonesia", "ID"),
    "laos": ("Laos", "LA"), "malaysia": ("Malaysia", "MY"), "myanmar": ("Myanmar", "MM"),
    "philippines": ("Philippines", "PH"), "singapore": ("Singapore", "SG"), "thailand": ("Thailand", "TH"),
    "timor-leste": ("Timor-Leste", "TL"), "vietnam": ("Vietnam", "VN"),
}
# Species eBird merged into another in 2025, from the subspecies groups of its taxonomy.
LUMPED = {
    "apus nipalensis": "Apus affinis",
    "tyto almae": "Tyto novaehollandiae", "tyto sororcula": "Tyto novaehollandiae",
    "tyto rosenbergii": "Tyto javanica", "tyto nigrobrunnea": "Tyto javanica",
}


def gbif(**params):
    query = dict(datasetKey=DATASET, year=YEARS, occurrenceStatus="PRESENT", license="CC_BY_4_0",
                 hasGeospatialIssue="false", **params)
    with urlopen(GBIF + urlencode(query), timeout=180) as response:
        data = json.load(response)
    time.sleep(1)
    return data


def cached(name, fetch):
    path = CACHE / name
    if not path.exists():
        CACHE.mkdir(exist_ok=True)
        path.write_text(json.dumps(fetch()))
    return json.loads(path.read_text())


def taxonomy():
    """Every living eBird species, in taxonomic order."""
    path = CACHE / "ebird_taxonomy.csv"
    if not path.exists():
        CACHE.mkdir(exist_ok=True)
        with urlopen(TAXONOMY_URL, timeout=180) as response:
            path.write_bytes(response.read())
    with open(path, newline="") as f:
        return [r for r in csv.DictReader(f) if r["CATEGORY"] == "species" and r["EXTINCT"] != "true"]


def name_counts(code):
    """Records per eBird scientific name (lower case) in one country."""
    def fetch():
        limit = 5000
        rows = gbif(country=code, limit=0, facet="verbatimScientificName", facetLimit=limit)["facets"][0]["counts"]
        if not rows or len(rows) >= limit:
            raise ValueError(f"Missing or truncated species counts for {code}")
        return {row["name"]: row["count"] for row in rows}
    return cached(f"gbif_eod_{code}.json", fetch)


def english_name(scientific):
    """The English name eBird gave a scientific name it no longer uses."""
    def fetch():
        results = gbif(verbatimScientificName=scientific, limit=1)["results"]
        return results[0].get("vernacularName") if results else None
    return cached("gbif_eod_name_" + scientific.replace(" ", "_") + ".json", fetch)


def country_counts(species):
    """Records per species code for each country, and the names that matched no species."""
    by_scientific = {r["SCIENTIFIC_NAME"].lower(): r["SPECIES_CODE"] for r in species}
    by_english = {r["COMMON_NAME"].lower(): r["SPECIES_CODE"] for r in species}
    counts, unmatched = {}, {}
    for area, (_, code) in COUNTRIES.items():
        counts[area] = {}
        for name, count in name_counts(code).items():
            match = by_scientific.get(name) or by_scientific.get(LUMPED.get(name, "").lower()) \
                or by_english.get((english_name(name) or "").lower())
            if match:
                counts[area][match] = counts[area].get(match, 0) + count
            else:
                unmatched[name] = unmatched.get(name, 0) + count
    return counts, unmatched


def embed(species):
    """Unit BioCLIP 2 text vectors, with the prompt bird_id.py uses."""
    import numpy as np
    import open_clip
    import torch

    device = "mps" if torch.backends.mps.is_available() else "cpu"
    model = open_clip.create_model_and_transforms("hf-hub:imageomics/bioclip-2")[0].to(device).eval()
    tokenizer = open_clip.get_tokenizer("hf-hub:imageomics/bioclip-2")
    prompts = [f"a photo of Animalia Chordata Aves {r['ORDER']} {r['FAMILY_SCI_NAME']} "
               f"{r['SCIENTIFIC_NAME']} with common name {r['COMMON_NAME']}" for r in species]
    chunks = []
    with torch.no_grad():
        for start in range(0, len(prompts), 256):
            vectors = model.encode_text(tokenizer(prompts[start:start + 256]).to(device))
            chunks.append((vectors / vectors.norm(dim=-1, keepdim=True)).float().cpu().numpy())
    return np.concatenate(chunks).astype("<f4"), round(model.logit_scale.exp().item(), 4)


def write_pack(stem, listing_bytes, vectors):
    listing = json.loads(listing_bytes)
    target = DEST / listing["id"]
    target.mkdir(parents=True, exist_ok=True)
    files = []
    for filename, data in [(stem + ".json", listing_bytes), (stem + "-embeddings.bin", vectors)]:
        (target / filename).write_bytes(data)
        files.append(dict(name=filename, bytes=len(data), sha256=hashlib.sha256(data).hexdigest()))
    return dict(id=stem, name=listing["region"], version=listing["id"],
                species=len(listing["species"]), files=files)


def main():
    counts, unmatched = country_counts(taxonomy())
    listed = {code for area in counts.values() for code, count in area.items() if count >= MIN_RECORDS}
    species = [r for r in taxonomy() if r["SPECIES_CODE"] in listed]
    vectors, logit_scale = embed(species)
    records = [dict(code=r["SPECIES_CODE"], commonName=r["COMMON_NAME"], scientificName=r["SCIENTIFIC_NAME"],
                    family=r["FAMILY_SCI_NAME"], familyName=r["FAMILY_COM_NAME"]) for r in species]
    areas = [dict(id=area, name=name, counts=[counts[area].get(r["code"], 0) for r in records])
             for area, (name, _) in COUNTRIES.items()]
    catalog = dict(
        region="Southeast Asia", embeddingSize=int(vectors.shape[1]), logitScale=logit_scale,
        attribution="Species and record counts by country: EOD – eBird Observation Dataset, Cornell Lab of "
        f"Ornithology, via GBIF (doi:10.15468/aomfnb), CC BY 4.0; records from {YEARS.replace(',', ' to ')}, "
        "adapted. Species embeddings: BioCLIP 2, Imageomics Institute (MIT License).",
        species=records, areas=areas)
    digest = hashlib.sha256(json.dumps(catalog, sort_keys=True).encode() + vectors.tobytes()).hexdigest()
    catalog["id"] = f"southeast-asia-{digest[:12]}"
    pack = write_pack("southeast-asia", json.dumps(catalog, ensure_ascii=False, separators=(",", ":")).encode(),
                      vectors.tobytes())
    # The picker offers each country before the pack is downloaded.
    pack["areas"] = [dict(id=area["id"], name=area["name"]) for area in areas]
    replaced = {"southeast-asia", *COUNTRIES}
    packs = [p for p in json.loads(MANIFEST.read_text()) if p["id"] not in replaced]
    MANIFEST.write_text(json.dumps([pack, *packs], indent=2) + "\n")
    print(f"{catalog['id']}: {len(records)} species;",
          {area["id"]: sum(1 for count in area["counts"] if count) for area in areas})
    print("Names matching no current species (records):", dict(sorted(unmatched.items())))


if __name__ == "__main__":
    main()
