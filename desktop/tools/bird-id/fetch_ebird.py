# /// script
# requires-python = ">=3.10"
# ///
"""Download a region's eBird data for Still.

- Every species ever reported in the region: its candidate list.
- With --daily, the species reported on each day from FIRST_DAY to LAST_DAY,
  used to weight species by how often birders report them. Regions without
  daily records are ranked on the photo alone.

Only region-level data is downloaded; nothing about your photos is sent.
Needs an eBird API key (https://ebird.org/api/keygen):

    EBIRD_API_KEY=<key> uv run fetch_ebird.py SG --daily
    EBIRD_API_KEY=<key> uv run fetch_ebird.py MY

eBird throttles the daily download, which can take hours. It saves as it goes,
and an interrupted run resumes where it stopped.
"""

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from pathlib import Path

CACHE = Path(__file__).parent / "cache"
API = "https://api.ebird.org/v2"
FIRST_DAY, LAST_DAY = date(2023, 1, 1), date(2025, 12, 31)
WORKERS = 2  # eBird answers 429 Too Many Requests at four parallel requests


def get_json(path, key, attempts=6):
    for attempt in range(attempts):
        try:
            request = urllib.request.Request(f"{API}/{path}", headers={"X-eBirdApiToken": key})
            with urllib.request.urlopen(request, timeout=60) as response:
                return json.load(response)
        except (urllib.error.URLError, TimeoutError) as error:
            if attempt == attempts - 1:
                raise
            limited = isinstance(error, urllib.error.HTTPError) and error.code == 429
            time.sleep(30 * (attempt + 1) if limited else 2 ** attempt * 2)


def species_reported_on(region, day, key):
    records = get_json(f"data/obs/{region}/historic/{day.year}/{day.month}/{day.day}"
                       "?rank=mrec&detail=simple&cat=species&maxResults=10000", key)
    return day.isoformat(), sorted({r["speciesCode"] for r in records})


def fetch_daily(region, key):
    daily_path = CACHE / f"ebird_{region}_daily.json"
    daily = json.loads(daily_path.read_text()) if daily_path.exists() else {}
    days = [FIRST_DAY + timedelta(n) for n in range((LAST_DAY - FIRST_DAY).days + 1)]
    todo = [day for day in days if day.isoformat() not in daily]
    # Saved as it goes: eBird throttles long runs, and a killed process skips `finally`.
    def save():
        daily_path.write_text(json.dumps(daily, sort_keys=True))
    try:
        with ThreadPoolExecutor(WORKERS) as pool:
            for n, (day, codes) in enumerate(pool.map(lambda d: species_reported_on(region, d, key), todo), 1):
                daily[day] = codes
                if n % 25 == 0:
                    save()
                    print(f"{len(daily)}/{len(days)} days", flush=True)
    finally:
        save()
    print(f"{len(daily)}/{len(days)} days of {region} records in {daily_path.name}")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("region", help="eBird region code, such as SG or MY")
    parser.add_argument("--daily", action="store_true", help="also download daily records for report rates")
    args = parser.parse_args()
    key = os.environ.get("EBIRD_API_KEY") or sys.exit("Set EBIRD_API_KEY (https://ebird.org/api/keygen).")
    CACHE.mkdir(exist_ok=True)

    species_path = CACHE / f"ebird_{args.region}_species.json"
    if not species_path.exists():
        species_path.write_text(json.dumps(get_json(f"product/spplist/{args.region}", key)))
    print(f"{len(json.loads(species_path.read_text()))} taxa on eBird's {args.region} list")
    if args.daily:
        fetch_daily(args.region, key)


if __name__ == "__main__":
    main()
