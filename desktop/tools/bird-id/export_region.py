# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = ["torch", "open_clip_torch", "numpy"]
# ///
"""Build a local region catalog from CC BY 4.0 GBIF occurrence records."""
import argparse
import hashlib
import json

from export_se_asia import BUNDLED, LUMPED, MIN_RECORDS, YEARS, cached, embed, gbif, taxonomy

REGIONS = {
    "SG": ("singapore", "Singapore", {"country": "SG"}),
    "MY": ("malaysia", "Malaysia", {"country": "MY"}),
    "CN-51": ("sichuan", "Sichuan, China", {"country": "CN", "gadmGid": "CHN.26_1"}),
}


def export(region):
    stem, label, bounds = REGIONS[region]

    def fetch():
        limit = 5000
        rows = gbif(**bounds, limit=0, facet="verbatimScientificName", facetLimit=limit)["facets"][0]["counts"]
        if not 0 < len(rows) < limit:
            raise ValueError(f"Missing or truncated scientific name counts for {region}")
        return rows

    counts = cached(f"eod_{stem}_counts.json", fetch)
    names = {LUMPED.get(row["name"].lower(), row["name"]).lower()
             for row in counts if row["count"] >= MIN_RECORDS}
    rows = [row for row in taxonomy() if row["SCIENTIFIC_NAME"].lower() in names]
    if not rows:
        raise ValueError(f"No taxonomic matches for {region}")
    vectors, scale = embed(rows)
    species = [dict(code=r["SPECIES_CODE"], commonName=r["COMMON_NAME"], scientificName=r["SCIENTIFIC_NAME"],
                    family=r["FAMILY_SCI_NAME"], familyName=r["FAMILY_COM_NAME"]) for r in rows]
    catalog = dict(region=label, embeddingSize=int(vectors.shape[1]), logitScale=scale, species=species,
                   attribution=f"Cornell Lab of Ornithology, EOD via GBIF (doi:10.15468/aomfnb), CC BY 4.0. "
                               f"Adapted presence list for {label}, {YEARS.replace(',', '–')}, "
                               f"at least {MIN_RECORDS} records per scientific name. "
                               "Names matched to eBird taxonomy. Embeddings: Imageomics BioCLIP 2 (MIT).")
    binary = vectors.tobytes()
    digest = hashlib.sha256(json.dumps(catalog, sort_keys=True).encode() + binary).hexdigest()
    catalog["id"] = f"{stem}-{digest[:12]}"
    BUNDLED.mkdir(parents=True, exist_ok=True)
    (BUNDLED / f"{stem}-embeddings.bin").write_bytes(binary)
    (BUNDLED / f"{stem}.json").write_text(json.dumps(catalog, indent=1, ensure_ascii=False) + "\n")
    print(f"{label}: {len(rows)} species, {catalog['id']}", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("region", nargs="+", choices=REGIONS)
    for region in parser.parse_args().region:
        export(region)
