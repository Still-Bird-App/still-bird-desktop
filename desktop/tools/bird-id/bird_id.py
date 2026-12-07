# /// script
# requires-python = ">=3.10"
# dependencies = ["torch", "open_clip_torch", "transformers", "pillow", "numpy"]
# ///
"""Prototype of Still's bird ID pipeline, steps 2-5, using a Singapore bird list.

Nothing about the photos leaves the Mac. The eBird Singapore data comes from
`fetch_ebird.py SG --daily`; the models and eBird taxonomy download on first run.

2. Crop: RT-DETR v2 finds the most confident COCO "bird" box; it is padded
   and squared so BioCLIP's center crop keeps the whole bird.
3. Classify: BioCLIP 2 compares the crop against text embeddings for every
   eBird species, computed once and cached. The Singapore list (every species
   reported to eBird in Singapore) is just a subset of those rows.
4. Weight: scale each species by how often it is reported in Singapore (the
   share of days with an eBird record), raised to FREQUENCY_WEIGHT. This is
   country-level only; the photo's own location and date are not used.
5. Decide: report a species only when confident; otherwise back off to genus,
   then family, then "Unknown bird".

Usage:
    uv run bird_id.py [photos or folders ...] [--report report.html]
"""

import argparse
import base64
import csv
import html
import io
import json
import sys
import time
import urllib.request
from collections import Counter, defaultdict
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import open_clip
import torch
from PIL import Image, ImageDraw, ImageOps
from transformers import RTDetrImageProcessor, RTDetrV2ForObjectDetection

HERE = Path(__file__).parent
CACHE = HERE / "cache"
DEVICE = "mps" if torch.backends.mps.is_available() else "cpu"

BIOCLIP = "hf-hub:imageomics/bioclip-2"
DETECTOR = "PekingU/rtdetr_v2_r50vd"
TAXONOMY_URL = "https://api.ebird.org/v2/ref/taxonomy/ebird?fmt=csv&cat=species"

# RT-DETR confidence for a "bird" box. In the Singapore samples, visible birds
# scored 0.77-0.97 and a lizard 0.44.
DETECT_MIN = 0.5
CROP_MARGIN = 0.15  # padding around the box, as a fraction of its longer side
# Exponent on eBird report rates: 0 ignores them, 1 is a full prior. 1 pushed
# uncommon birds onto commoner look-alikes in the test photos; 0.5 did not.
FREQUENCY_WEIGHT = 0.5
SPECIES_MIN, GENUS_MIN, FAMILY_MIN = 0.50, 0.60, 0.60


@dataclass
class Species:
    code: str
    scientific: str
    common: str
    order: str
    family: str
    family_common: str

    @property
    def genus(self):
        return self.scientific.split()[0]

    @property
    def prompt(self):
        # BioCLIP's best-performing text type: full taxonomy plus common name.
        return (f"a photo of Animalia Chordata Aves {self.order} {self.family} "
                f"{self.scientific} with common name {self.common}")


def load_taxonomy():
    path = CACHE / "ebird_taxonomy.csv"
    if not path.exists():
        urllib.request.urlretrieve(TAXONOMY_URL, path)
    with open(path, newline="") as f:
        rows = [r for r in csv.DictReader(f) if r["CATEGORY"] == "species" and r["EXTINCT"] != "true"]
    return [Species(r["SPECIES_CODE"], r["SCIENTIFIC_NAME"], r["COMMON_NAME"], r["ORDER"],
                    r["FAMILY_SCI_NAME"], r["FAMILY_COM_NAME"]) for r in rows]


class NameMatcher:
    """Maps iNaturalist names onto eBird species, by scientific then common name."""

    def __init__(self, species):
        self.by_scientific = {s.scientific.lower(): i for i, s in enumerate(species)}
        self.by_common = {s.common.lower(): i for i, s in enumerate(species)}

    def find(self, scientific, common=None):
        index = self.by_scientific.get(scientific.lower())
        if index is None and common:
            index = self.by_common.get(common.lower())
        return index


def ebird_cache(name, region="SG"):
    path = CACHE / name
    if not path.exists():
        sys.exit(f"Missing {path}. Run: EBIRD_API_KEY=<key> uv run fetch_ebird.py {region}"
                 + (" --daily" if "daily" in name else ""))
    return json.loads(path.read_text())


def region_rows(species, region="SG"):
    """Rows for every species reported to eBird in the region, including escapees.

    eBird's list also has hybrids, which drop out because only species are rows.
    """
    codes = set(ebird_cache(f"ebird_{region}_species.json", region))
    return np.array([i for i, s in enumerate(species) if s.code in codes])


def report_rates(species, rows, region="SG"):
    """Share of downloaded days on which each species was reported in the region.

    Add-one smoothing keeps species without recent records (vagrants, escapees,
    old records) possible but unlikely.
    """
    daily = ebird_cache(f"ebird_{region}_daily.json", region)
    days_reported = Counter(code for codes in daily.values() for code in codes)
    return np.array([(days_reported[species[r].code] + 1) / (len(daily) + 1) for r in rows])


class BirdDetector:
    def __init__(self):
        self.processor = RTDetrImageProcessor.from_pretrained(DETECTOR)
        self.model = RTDetrV2ForObjectDetection.from_pretrained(DETECTOR).eval()
        self.bird_label = next(i for i, name in self.model.config.id2label.items() if name == "bird")

    @torch.no_grad()
    def find_birds(self, image):
        inputs = self.processor(images=image, return_tensors="pt")
        outputs = self.model(**inputs)
        result = self.processor.post_process_object_detection(
            outputs, target_sizes=[(image.height, image.width)], threshold=DETECT_MIN)[0]
        birds = [(score.item(), box.tolist()) for score, label, box
                 in zip(result["scores"], result["labels"], result["boxes"])
                 if label.item() == self.bird_label]
        return sorted(birds, key=lambda b: b[0], reverse=True)


def padded_square(image, box):
    x0, y0, x1, y1 = box
    side = max(x1 - x0, y1 - y0) * (1 + 2 * CROP_MARGIN)
    center_x, center_y = (x0 + x1) / 2, (y0 + y1) / 2
    left = min(max(center_x - side / 2, 0), max(image.width - side, 0))
    top = min(max(center_y - side / 2, 0), max(image.height - side, 0))
    return (round(left), round(top),
            round(min(left + side, image.width)), round(min(top + side, image.height)))


class BioCLIP:
    def __init__(self, species):
        self.model, _, self.preprocess = open_clip.create_model_and_transforms(BIOCLIP)
        self.model = self.model.to(DEVICE).eval()
        self.logit_scale = self.model.logit_scale.exp().item()
        self.text = self.text_embeddings(species)

    @torch.no_grad()
    def text_embeddings(self, species):
        """One row per species. The app would ship this matrix, not the text encoder."""
        path = CACHE / "bioclip2_text_embeddings.npz"
        codes = np.array([s.code for s in species])
        if path.exists():
            saved = np.load(path)
            if np.array_equal(saved["codes"], codes):
                return saved["embeddings"].astype(np.float32)
        tokenizer = open_clip.get_tokenizer(BIOCLIP)
        chunks = []
        for start in range(0, len(species), 256):
            tokens = tokenizer([s.prompt for s in species[start:start + 256]]).to(DEVICE)
            embeddings = self.model.encode_text(tokens)
            chunks.append((embeddings / embeddings.norm(dim=-1, keepdim=True)).float().cpu().numpy())
        embeddings = np.concatenate(chunks)
        np.savez(path, embeddings=embeddings.astype(np.float16), codes=codes)
        return embeddings

    @torch.no_grad()
    def embed(self, images):
        batch = torch.stack([self.preprocess(image) for image in images]).to(DEVICE)
        embeddings = self.model.encode_image(batch)
        return (embeddings / embeddings.norm(dim=-1, keepdim=True)).float().cpu().numpy()

    def probabilities(self, image_embedding, rows, prior=None):
        logits = self.logit_scale * (self.text[rows] @ image_embedding)
        if prior is not None:
            logits = logits + np.log(prior)
        exp = np.exp(logits - logits.max())
        return exp / exp.sum()


def decide(species, rows, probs):
    """Species if confident, else the most likely genus or family, else unknown."""
    best = int(np.argmax(probs))
    if probs[best] >= SPECIES_MIN:
        return "species", species[rows[best]].common, float(probs[best])
    genus_totals, family_totals = defaultdict(float), defaultdict(float)
    for row, p in zip(rows, probs):
        genus_totals[species[row].genus] += p
        family_totals[(species[row].family, species[row].family_common)] += p
    genus, total = max(genus_totals.items(), key=lambda kv: kv[1])
    if total >= GENUS_MIN:
        return "genus", f"{genus} sp.", total
    (family, family_common), total = max(family_totals.items(), key=lambda kv: kv[1])
    if total >= FAMILY_MIN:
        return "family", f"{family_common} ({family})", total
    return "unknown", "Unknown bird", float(probs[best])


def top_k(species, rows, probs, k=5):
    order = np.argsort(probs)[::-1][:k]
    return [(int(rows[i]), species[rows[i]].common, species[rows[i]].scientific, float(probs[i]))
            for i in order]


def load_manifests(paths):
    manifest = {}
    for folder in {p.parent for p in paths}:
        if (folder / "manifest.json").exists():
            manifest.update(json.loads((folder / "manifest.json").read_text()))
    return manifest


def collect_photos(inputs):
    photos = []
    for item in map(Path, inputs):
        if item.is_dir():
            photos += sorted(p for p in item.iterdir() if p.suffix.lower() in {".jpg", ".jpeg", ".png", ".heic"})
        else:
            photos.append(item)
    return photos


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("photos", nargs="*", default=[str(HERE / "samples")])
    parser.add_argument("--report", default=str(HERE / "report.html"))
    parser.add_argument("--frequency-weight", type=float, default=FREQUENCY_WEIGHT,
                        help=f"exponent on eBird report rates (default {FREQUENCY_WEIGHT})")
    args = parser.parse_args()
    CACHE.mkdir(exist_ok=True)

    started = time.perf_counter()
    species = load_taxonomy()
    matcher = NameMatcher(species)
    all_rows = np.arange(len(species))
    sg_rows = region_rows(species)
    sg_rates = report_rates(species, sg_rows)
    detector = BirdDetector()
    classifier = BioCLIP(species)
    print(f"Loaded {len(species):,} eBird species ({len(sg_rows)} in Singapore) "
          f"on {DEVICE} in {time.perf_counter() - started:.0f}s")

    photos = collect_photos(args.photos)
    manifest = load_manifests(photos)
    results = []
    for path in photos:
        t0 = time.perf_counter()
        image = ImageOps.exif_transpose(Image.open(path)).convert("RGB")
        birds = detector.find_birds(image)
        crop_box = padded_square(image, birds[0][1]) if birds else None
        crop = image.crop(crop_box) if crop_box else image
        full_embedding, crop_embedding = classifier.embed([image, crop])

        variants = {
            "full_global": (all_rows, classifier.probabilities(full_embedding, all_rows)),
            "crop_global": (all_rows, classifier.probabilities(crop_embedding, all_rows)),
            "crop_sg": (sg_rows, classifier.probabilities(crop_embedding, sg_rows)),
            "crop_sg_freq": (sg_rows, classifier.probabilities(crop_embedding, sg_rows,
                                                               sg_rates ** args.frequency_weight)),
        }
        level, label, confidence = decide(species, *variants["crop_sg_freq"]) if birds else \
            ("no-bird", "No bird detected", 0.0)

        truth = manifest.get(path.name, {})
        truth_row = matcher.find(truth["scientific_name"], truth.get("common_name")) if truth else None
        results.append({
            "path": path, "image": image, "birds": birds, "crop_box": crop_box,
            "truth": truth, "truth_row": truth_row,
            "variants": {name: top_k(species, rows, probs) for name, (rows, probs) in variants.items()},
            "decision": (level, label, confidence),
            "seconds": time.perf_counter() - t0,
        })
        top = results[-1]["variants"]["crop_sg_freq"][0]
        print(f"{path.name[:48]:48s} {level:8s} {label[:34]:34s} "
              f"(top: {top[1]} {top[3]:.0%})  truth: {truth.get('common_name', '?')}")

    summary = summarize(results, species)
    print_summary(summary)
    rates = dict(zip(sg_rows.tolist(), sg_rates.tolist()))
    Path(args.report).write_text(render_report(results, species, summary, rates, args.frequency_weight))
    print(f"Report: {args.report}")


VARIANTS = [
    ("full_global", "Whole photo · all species"),
    ("crop_global", "Bird crop · all species"),
    ("crop_sg", "Bird crop · Singapore list"),
    ("crop_sg_freq", "Crop · Singapore · eBird frequency"),
]


def summarize(results, species):
    graded = [r for r in results if r["truth_row"] is not None]
    birds = [r for r in graded if r["truth"].get("is_bird", True)]
    summary = {"photos": len(results), "graded_birds": len(birds), "variants": {}}
    for name, _ in VARIANTS:
        top1 = sum(r["variants"][name][0][0] == r["truth_row"] for r in birds)
        top5 = sum(any(t[0] == r["truth_row"] for t in r["variants"][name]) for r in birds)
        summary["variants"][name] = (top1, top5)
    outcomes = defaultdict(int)
    for r in results:
        outcomes[outcome(r, species)] += 1
    summary["outcomes"] = dict(outcomes)
    return summary


def outcome(r, species):
    level, label, _ = r["decision"]
    truth = r["truth"]
    if not truth:
        return "ungraded"
    if not truth.get("is_bird", True):
        return "correct" if level == "no-bird" else "wrong"
    if r["truth_row"] is None:
        return "ungraded"
    expected = species[r["truth_row"]]
    if level == "species":
        return "correct" if label == expected.common else "wrong"
    if level == "genus":
        return "partial" if label == f"{expected.genus} sp." else "wrong"
    if level == "family":
        return "partial" if expected.family in label else "wrong"
    return "abstained" if level == "unknown" else "missed"


def print_summary(summary):
    n = summary["graded_birds"]
    print(f"\nTop-1 / top-5 on {n} bird photos:")
    for name, title in VARIANTS:
        top1, top5 = summary["variants"][name]
        print(f"  {title:40s} {top1:2d}/{n}  {top5:2d}/{n}")
    print("Final decisions:", ", ".join(f"{k} {v}" for k, v in sorted(summary["outcomes"].items())))


def thumbnail_data_uri(image, box=None, size=560):
    image = image.copy()
    if box:
        ImageDraw.Draw(image).rectangle(box, outline=(255, 64, 64), width=max(3, image.width // 200))
    image.thumbnail((size, size))
    buffer = io.BytesIO()
    image.save(buffer, "JPEG", quality=82)
    return "data:image/jpeg;base64," + base64.b64encode(buffer.getvalue()).decode()


def render_report(results, species, summary, rates, frequency_weight):
    e = html.escape
    n = summary["graded_birds"]
    titles = {
        "full_global": f"Whole photo · all {len(species):,} species",
        "crop_global": f"Bird crop · all {len(species):,} species",
        "crop_sg": f"Bird crop · {len(rates)} Singapore species",
        "crop_sg_freq": "Crop · Singapore · eBird frequency",
    }
    summary_rows = "".join(
        f"<tr><td>{e(titles[name])}</td><td>{top1}/{n}</td><td>{top5}/{n}</td></tr>"
        for name, _ in VARIANTS for top1, top5 in [summary["variants"][name]])
    outcome_text = " · ".join(f"{e(k)} {v}" for k, v in sorted(summary["outcomes"].items()))

    cards = []
    for r in results:
        level, label, confidence = r["decision"]
        result = outcome(r, species)
        truth = r["truth"]
        truth_line = (f"{e(truth.get('common_name') or '')} <i>{e(truth['scientific_name'])}</i>"
                      if truth else "Unknown")
        steps = []
        for name, _ in VARIANTS:
            row, common, _, p = r["variants"][name][0]
            mark = "" if r["truth_row"] is None else ("✓" if row == r["truth_row"] else "✗")
            steps.append(f"<tr><td>{e(titles[name])}</td><td>{e(common)}</td>"
                         f"<td class=num>{p:.0%}</td><td class=mark>{mark}</td></tr>")
        bars = "".join(
            f"<li class='{'hit' if row == r['truth_row'] else ''}'><span class=bar style='width:{p * 100:.1f}%'></span>"
            f"<span class=name>{e(common)} <i>{e(sci)}</i></span>"
            f"<span class=rate>on {rates[row]:.{0 if rates[row] >= 0.1 else 1}%} of days</span>"
            f"<span class=num>{p:.1%}</span></li>"
            for row, common, sci, p in r["variants"]["crop_sg_freq"])
        detection = (f"{len(r['birds'])} bird box{'es' if len(r['birds']) != 1 else ''}, best {r['birds'][0][0]:.0%}"
                     if r["birds"] else "No bird box found")
        credit = (f"Photo: {e(truth['observer'])} · {e(truth.get('license') or '')} · "
                  f"<a href='{e(truth['observation'])}'>iNaturalist</a>") if truth.get("observer") else e(r["path"].name)
        crop_img = (f"<img class=crop src='{thumbnail_data_uri(r['image'].crop(r['crop_box']), size=240)}' alt='Bird crop'>"
                    if r["crop_box"] else "")
        cards.append(f"""
<article class="card {result}">
  <div class=media>
    <img src='{thumbnail_data_uri(r['image'], r['crop_box'])}' alt='{e(r['path'].name)}'>
    {crop_img}
  </div>
  <div class=body>
    <div class=head>
      <div><div class=label>Truth</div><div class=truth>{truth_line}</div></div>
      <div class="badge {result}">{e(label)}<span>{e(level)}{f' · {confidence:.0%}' if level != 'no-bird' else ''}</span></div>
    </div>
    <div class=meta>{e(detection)} · {r['seconds']:.1f}s</div>
    <table class=steps>{''.join(steps)}</table>
    <div class=label>Final top 5</div>
    <ol class=bars>{bars}</ol>
    <div class=credit>{credit}</div>
  </div>
</article>""")

    return f"""<!doctype html>
<html lang=en><head><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>Bird ID Demo</title>
<style>
:root {{ --bg:#f6f5f2; --card:#fff; --ink:#1c1c1a; --muted:#6b6a65; --line:#e3e1db; --bar:#dfe8f4;
  --hit:#cfe9d6; --good:#1f7a3d; --warn:#9a6400; --bad:#b3261e; --grey:#6b6a65; }}
@media (prefers-color-scheme: dark) {{ :root:not([data-theme="light"]) {{ --bg:#161614; --card:#21211e; --ink:#ecebe6;
  --muted:#a09e97; --line:#34332f; --bar:#2a3a52; --hit:#24452f; --good:#6fcf8e; --warn:#e2b04a; --bad:#f2847b; --grey:#a09e97; }} }}
:root[data-theme="dark"] {{ --bg:#161614; --card:#21211e; --ink:#ecebe6; --muted:#a09e97; --line:#34332f; --bar:#2a3a52;
  --hit:#24452f; --good:#6fcf8e; --warn:#e2b04a; --bad:#f2847b; --grey:#a09e97; }}
* {{ box-sizing:border-box; }}
body {{ margin:0; background:var(--bg); color:var(--ink); font:14px/1.45 -apple-system,BlinkMacSystemFont,"Helvetica Neue",sans-serif; }}
main {{ max-width:1100px; margin:0 auto; padding:24px 16px 64px; }}
h1 {{ font-size:22px; margin:0 0 4px; }}
.sub {{ color:var(--muted); margin:0 0 20px; }}
.summary {{ background:var(--card); border:1px solid var(--line); border-radius:10px; padding:14px 16px; margin-bottom:20px; }}
.summary table {{ border-collapse:collapse; width:100%; max-width:560px; }}
.summary td, .summary th {{ text-align:left; padding:4px 12px 4px 0; border-bottom:1px solid var(--line); }}
.summary th {{ color:var(--muted); font-weight:500; }}
.card {{ display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1.15fr); gap:16px; background:var(--card);
  border:1px solid var(--line); border-radius:10px; padding:14px; margin-bottom:14px; }}
.media {{ display:flex; flex-direction:column; gap:8px; }}
.media img {{ width:100%; border-radius:6px; display:block; }}
.media img.crop {{ width:120px; }}
.head {{ display:flex; justify-content:space-between; gap:12px; align-items:flex-start; }}
.label {{ color:var(--muted); font-size:12px; text-transform:uppercase; letter-spacing:.04em; margin-top:10px; }}
.head .label {{ margin-top:0; }}
.truth {{ font-size:16px; font-weight:600; }}
.badge {{ border-radius:8px; padding:6px 10px; font-weight:600; text-align:right; border:1px solid currentColor; }}
.badge span {{ display:block; font-weight:400; font-size:12px; }}
.badge.correct {{ color:var(--good); }} .badge.partial, .badge.abstained {{ color:var(--warn); }}
.badge.wrong, .badge.missed {{ color:var(--bad); }} .badge.ungraded {{ color:var(--grey); }}
.meta {{ color:var(--muted); font-size:12px; margin:6px 0 8px; }}
table.steps {{ width:100%; border-collapse:collapse; font-size:13px; }}
table.steps td {{ padding:3px 6px 3px 0; border-bottom:1px solid var(--line); }}
td.num, span.num {{ text-align:right; font-variant-numeric:tabular-nums; }}
td.mark {{ width:18px; text-align:center; }}
ol.bars {{ list-style:none; padding:0; margin:4px 0 0; }}
ol.bars li {{ position:relative; display:flex; justify-content:space-between; gap:8px; padding:3px 6px; margin-bottom:3px; border-radius:4px; overflow:hidden; }}
ol.bars li.hit {{ outline:2px solid var(--good); }}
ol.bars .bar {{ position:absolute; inset:0 auto 0 0; background:var(--bar); z-index:0; }}
ol.bars li.hit .bar {{ background:var(--hit); }}
ol.bars .name, ol.bars .num, ol.bars .rate {{ position:relative; z-index:1; }}
ol.bars .name {{ flex:1; }}
ol.bars .rate {{ color:var(--muted); font-size:12px; white-space:nowrap; }}
.credit {{ color:var(--muted); font-size:12px; margin-top:10px; }}
.credit a {{ color:inherit; }}
@media (max-width:720px) {{ .card {{ grid-template-columns:1fr; }} }}
</style></head>
<body><main>
<h1>Bird ID demo · Singapore</h1>
<p class=sub>Crop (RT-DETR v2) → BioCLIP 2 against eBird's Singapore list → weighted by how often each species is reported in Singapore (weight {frequency_weight}) → species / genus / family / unknown. Photos never leave the Mac.
Test photos are 2026 iNaturalist observations, newer than BioCLIP 2's training data. A small sample: read the numbers as anecdotes, not a benchmark.</p>
<section class=summary>
<table><tr><th>Setup</th><th>Top-1</th><th>Top-5</th></tr>{summary_rows}</table>
<p class=sub style="margin:10px 0 0">Final decisions: {outcome_text}. Thresholds: species ≥ {SPECIES_MIN:.0%}, genus ≥ {GENUS_MIN:.0%}, family ≥ {FAMILY_MIN:.0%}.</p>
</section>
{''.join(cards)}
</main></body></html>"""


if __name__ == "__main__":
    main()
