# /// script
# requires-python = ">=3.10"
# ///
"""Download a small Singapore test set from iNaturalist.

Picks the most recent research-grade 2026 observation with an openly licensed
photo for each species below. 2026 photos postdate BioCLIP 2's training data,
so the demo is not graded on images the model has already seen.
"""

import json
import time
import urllib.parse
import urllib.request
from pathlib import Path

OUT = Path(__file__).parent / "samples"
API = "https://api.inaturalist.org/v1/observations"
LICENSES = "cc0,cc-by,cc-by-nc,cc-by-sa,cc-by-nc-sa,cc-by-nd,cc-by-nc-nd"

# Common Singapore birds, chosen to include look-alike pairs and seasonal
# migrants, plus two non-birds to exercise the "no bird" path.
SPECIES = [
    "Acridotheres javanicus",  # Javan Myna
    "Acridotheres tristis",  # Common Myna
    "Aplonis panayensis",  # Asian Glossy Starling
    "Pycnonotus goiavier",  # Yellow-vented Bulbul
    "Cinnyris ornatus",  # Ornate (Olive-backed) Sunbird
    "Anthreptes malacensis",  # Brown-throated Sunbird
    "Todiramphus chloris",  # Collared Kingfisher
    "Halcyon smyrnensis",  # White-throated Kingfisher
    "Oriolus chinensis",  # Black-naped Oriole
    "Copsychus saularis",  # Oriental Magpie-Robin
    "Treron vernans",  # Pink-necked Green-Pigeon
    "Spilopelia chinensis",  # Spotted Dove
    "Geopelia striata",  # Zebra Dove
    "Eudynamys scolopaceus",  # Asian Koel
    "Corvus macrorhynchos",  # Large-billed Crow
    "Corvus splendens",  # House Crow
    "Aegithina tiphia",  # Common Iora
    "Dicaeum cruentatum",  # Scarlet-backed Flowerpecker
    "Muscicapa dauurica",  # Asian Brown Flycatcher (migrant)
    "Merops philippinus",  # Blue-tailed Bee-eater (migrant)
    "Merops viridis",  # Blue-throated Bee-eater
    "Haliastur indus",  # Brahminy Kite
    "Egretta garzetta",  # Little Egret
    "Gallus gallus",  # Red Junglefowl
    # Uncommon in Singapore (reported on under 15% of days), each with a far
    # commoner look-alike in its genus, where weighting by frequency can hurt.
    "Calidris subminuta",  # Long-toed Stint
    "Sterna hirundo",  # Common Tern
    "Halcyon coromanda",  # Ruddy Kingfisher
    "Ficedula albicilla",  # Taiga Flycatcher
    "Botaurus eurhythmus",  # Schrenck's Bittern
    "Muscicapa williamsoni",  # Brown-streaked Flycatcher
    "Zapornia pusilla",  # Baillon's Crake
    "Ardeola grayii",  # Indian Pond-Heron
    "Halcyon pileata",  # Black-capped Kingfisher
    "Ficedula elisae",  # Green-backed Flycatcher
    "Leptocoma brasiliana",  # Van Hasselt's Sunbird
    "Pitta sordida",  # Western Hooded Pitta
    "Botaurus flavicollis",  # Black Bittern
    "Muscicapa sibirica",  # Dark-sided Flycatcher
    "Callosciurus notatus",  # Plantain Squirrel (not a bird)
    "Calotes versicolor",  # Changeable Lizard (not a bird)
]


def get_json(url):
    request = urllib.request.Request(url, headers={"User-Agent": "still-bird-id-demo"})
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def find_observation(taxon_name):
    query = urllib.parse.urlencode({
        "taxon_name": taxon_name,
        "place_id": 6734,  # Singapore
        "d1": "2026-01-01",
        "quality_grade": "research",
        "photo_license": LICENSES,
        "geoprivacy": "open",
        "taxon_geoprivacy": "open",
        "per_page": 10,
    })
    for obs in get_json(f"{API}?{query}")["results"]:
        if obs.get("photos") and obs.get("observed_on"):
            return obs
    return None


def main():
    OUT.mkdir(exist_ok=True)
    manifest = {}
    for name in SPECIES:
        obs = find_observation(name)
        time.sleep(1)  # iNaturalist asks for about one request per second
        if obs is None:
            print(f"skip  {name}: no open 2026 observation")
            continue
        photo = obs["photos"][0]
        url = photo["url"].replace("/square.", "/original.")
        filename = f"{name.replace(' ', '_')}_{obs['id']}.jpg"
        path = OUT / filename
        if not path.exists():
            urllib.request.urlretrieve(url, path)
            time.sleep(1)
        taxon = obs["taxon"]
        manifest[filename] = {
            "scientific_name": taxon["name"],
            "common_name": taxon.get("preferred_common_name"),
            "is_bird": taxon.get("iconic_taxon_name") == "Aves",
            "observed_on": obs["observed_on"],
            "observation": obs["uri"],
            "observer": obs["user"]["login"],
            "license": photo.get("license_code"),
        }
        print(f"saved {filename}  ({taxon.get('preferred_common_name')}, {obs['observed_on']})")
    (OUT / "manifest.json").write_text(json.dumps(manifest, indent=2))
    print(f"{len(manifest)} photos in {OUT}")


if __name__ == "__main__":
    main()
