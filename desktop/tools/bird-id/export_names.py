# /// script
# requires-python = ">=3.10"
# dependencies = ["openpyxl"]
# ///
"""Generate Chinese common names from the IOC multilingual list for installed catalogs."""
import argparse
import json
import re
import urllib.request
from pathlib import Path

HERE = Path(__file__).parent
CACHE = HERE / "cache"
OUTPUT = HERE.parent.parent / "Resources" / "BirdID"
PACKS = HERE.parents[2] / "desktop" / "region-packs"
IOC_VERSION = "15.2"
IOC_URL = f"https://worldbirdnames.org/Multiling%20IOC%20{IOC_VERSION}.xlsx"
LOCALES = {"zh-Hans": ("Chinese", re.compile(r"[\u3400-\u9fff]"))}


def epithet(scientific_name):
    """A species epithet without its gender ending, which changes with the genus."""
    return re.sub(r"(us|um|a|os)$", "", scientific_name.split()[-1])


def ioc(column):
    """IOC names by scientific name, and by family and epithet."""
    import openpyxl

    path = CACHE / f"ioc_multilingual_{IOC_VERSION}.xlsx"
    if not path.exists():
        CACHE.mkdir(exist_ok=True)
        # The IOC site refuses Python's default user agent.
        request = urllib.request.Request(IOC_URL, headers={"User-Agent": "Still-export-names"})
        with urllib.request.urlopen(request) as response:
            path.write_bytes(response.read())
    rows = openpyxl.load_workbook(path, read_only=True)["List"].iter_rows(values_only=True)
    header = next(rows)
    family, scientific, name = (header.index(c) for c in ("Family", f"IOC_{IOC_VERSION}", column))
    by_name, by_epithet = {}, {}
    for row in rows:
        if row[scientific] and row[name]:
            by_name[row[scientific].strip()] = row[name].strip()
            by_epithet.setdefault((row[family], epithet(row[scientific])), []).append(row[name].strip())
    return by_name, by_epithet


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("language", choices=sorted(LOCALES))
    args = parser.parse_args()
    column, script = LOCALES[args.language]

    ioc_names, ioc_epithets = ioc(column)
    species = {}
    for path in [*OUTPUT.glob("*.json"), *PACKS.glob("*/*.json")]:
        catalog = json.loads(path.read_text())
        for s in catalog.get("species", []):
            species[s["code"]] = s

    def translation(s):
        moved = ioc_epithets.get((s["family"], epithet(s["scientificName"])), [])
        candidates = [ioc_names.get(s["scientificName"], "")]
        candidates += moved if len(moved) == 1 else []
        return next((name for name in candidates if script.search(name)), None)

    names = {code: name for code in sorted(species) if (name := translation(species[code]))}
    output = {
        "language": args.language,
        "attribution": f"Common names adapted from IOC World Bird List v{IOC_VERSION}, Gill, Donsker & Rasmussen (CC BY 3.0).",
        "names": names,
    }
    path = OUTPUT / f"names.{args.language}.json"
    path.write_text(json.dumps(output, indent=1, ensure_ascii=False, sort_keys=True) + "\n")
    print(f"Wrote {len(names)} of {len(species)} species names to {path}")


if __name__ == "__main__":
    main()
