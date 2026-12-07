# /// script
# requires-python = ">=3.10"
# dependencies = []
# ///
"""Download the pinned stage-0 sample photos, or pin a new set from iNaturalist.

The photos stay in samples/ (gitignored). gate-samples.json records the URL,
sha256, observer, and license so a later run fetches the same files.

    uv run fetch_gate_samples.py              # download the pinned files
    uv run fetch_gate_samples.py --discover   # pin three Singapore observations
"""

import hashlib
import json
import time
import urllib.parse
import urllib.request
from pathlib import Path

HERE = Path(__file__).parent
OUT = HERE / "samples"
MANIFEST = HERE / "gate-samples.json"
API = "https://api.inaturalist.org/v1/observations"
LICENSES = "cc0,cc-by,cc-by-nc,cc-by-sa,cc-by-nc-sa,cc-by-nd,cc-by-nc-nd"
SPECIES = [
    ("Todiramphus chloris", "the Collared Kingfisher used by export_coreml.py"),
    ("Pycnonotus goiavier", "a common Singapore bulbul"),
    ("Calotes versicolor", "a lizard, so the detector can return no bird"),
]


def sha256(path):
    digest = hashlib.sha256()
    digest.update(path.read_bytes())
    return digest.hexdigest()


def get_json(url):
    request = urllib.request.Request(url, headers={"User-Agent": "still-bird-stage0-gate"})
    with urllib.request.urlopen(request, timeout=60) as response:
        return json.load(response)


def download(url, path):
    request = urllib.request.Request(url, headers={"User-Agent": "still-bird-stage0-gate"})
    with urllib.request.urlopen(request, timeout=120) as response:
        path.write_bytes(response.read())


def find_observation(taxon_name):
    for dated in (True, False):
        query = {
            "taxon_name": taxon_name,
            "place_id": 6734,
            "quality_grade": "research",
            "photo_license": LICENSES,
            "geoprivacy": "open",
            "taxon_geoprivacy": "open",
            "per_page": 5,
            "order": "desc",
            "order_by": "observed_on",
        }
        if dated:
            query["d1"] = "2026-01-01"
        payload = get_json(f"{API}?{urllib.parse.urlencode(query)}")
        for obs in payload.get("results", []):
            if obs.get("photos") and obs.get("taxon"):
                return obs
        time.sleep(1)
    return None


def entry_from_observation(obs, note):
    photo = obs["photos"][0]
    url = photo["url"].replace("/square.", "/original.")
    taxon = obs["taxon"]
    filename = f"{taxon['name'].replace(' ', '_')}_{obs['id']}.jpg"
    return {
        "file": filename,
        "url": url,
        "scientificName": taxon["name"],
        "commonName": taxon.get("preferred_common_name"),
        "isBird": taxon.get("iconic_taxon_name") == "Aves",
        "observedOn": obs.get("observed_on"),
        "observation": obs.get("uri"),
        "observer": obs.get("user", {}).get("login"),
        "license": photo.get("license_code"),
        "note": note,
    }


def discover():
    samples = []
    for name, note in SPECIES:
        obs = find_observation(name)
        time.sleep(1)
        if obs is None:
            raise SystemExit(f"No open observation for {name}")
        item = entry_from_observation(obs, note)
        print(f"pinned {item['file']} ({item['commonName']}, {item['license']})")
        samples.append(item)
    MANIFEST.write_text(json.dumps({
        "source": "iNaturalist research-grade observations in Singapore with an open photo license",
        "samples": samples,
    }, indent=2) + "\n")
    print(f"Wrote {MANIFEST.name} without checksums; downloading to fill them in")


def fetch():
    if not MANIFEST.exists():
        raise SystemExit(f"Missing {MANIFEST.name}. Run with --discover first.")
    manifest = json.loads(MANIFEST.read_text())
    OUT.mkdir(exist_ok=True)
    for item in manifest["samples"]:
        path = OUT / item["file"]
        if not path.exists():
            print(f"downloading {item['file']}")
            download(item["url"], path)
            time.sleep(1)
        digest = sha256(path)
        if item.get("sha256") and item["sha256"] != digest:
            raise SystemExit(f"{item['file']} sha256 changed: expected {item['sha256']}, got {digest}")
        item["sha256"] = digest
        print(f"{item['file']} {digest[:12]}")
    MANIFEST.write_text(json.dumps(manifest, indent=2) + "\n")


def main():
    import argparse

    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--discover", action="store_true", help="pin observations, replacing gate-samples.json")
    args = parser.parse_args()
    if args.discover or not MANIFEST.exists():
        discover()
    fetch()


if __name__ == "__main__":
    main()
