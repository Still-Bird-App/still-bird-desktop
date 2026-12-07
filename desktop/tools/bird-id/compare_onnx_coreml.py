# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = ["numpy<2.3", "onnxruntime", "pillow"]
# ///
"""Compare ONNX and Core ML bird identification on the fixed gate samples.

Both runtimes see the same pixels: EXIF-oriented RGB, long side at most 2048,
bilinear stretch to 640 for RT-DETR, then each runtime's own box is padded the
way BirdIdentifier.paddedSquare does. BioCLIP sees a bicubic center crop of
that square. The compiled .mlmodelc bundles are loaded with coreml_predict.swift
(the same MLModel API the app uses). Species ranking is ranking.py.

Top-1 matches when the level, label, and species code agree. Cosine similarity
of the two embeddings is only a reference. A sample with no bird on both sides
matches as "No bird found".

    uv run compare_onnx_coreml.py --models /path/to/BirdID --onnx ../../Resources/BirdID
"""

import argparse
import hashlib
import json
import math
import subprocess
import tempfile
from pathlib import Path

import numpy as np
import onnxruntime as ort
from PIL import Image, ImageOps

from ranking import decide_embedding, load_catalog

HERE = Path(__file__).parent
REPO = HERE.parent.parent
DETECT_MIN = 0.5
CROP_MARGIN = 0.15
DECODE_PIXELS = 2048


def sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def decode(path):
    image = ImageOps.exif_transpose(Image.open(path)).convert("RGB")
    width, height = image.size
    long_side = max(width, height)
    if long_side > DECODE_PIXELS:
        scale = DECODE_PIXELS / long_side
        image = image.resize(
            (max(1, round(width * scale)), max(1, round(height * scale))),
            Image.Resampling.BILINEAR,
        )
    return image


def center_crop(image, size):
    width, height = image.size
    scale = max(size / width, size / height)
    resized_size = (max(size, round(width * scale)), max(size, round(height * scale)))
    resized = image if resized_size == (width, height) else image.resize(resized_size, Image.Resampling.BICUBIC)
    crop_width, crop_height = resized.size
    left = (crop_width - size) // 2
    top = (crop_height - size) // 2
    return resized.crop((left, top, left + size, top + size))


def pixels(image):
    array = np.asarray(image, dtype=np.float32)
    return np.transpose(array, (2, 0, 1))[None]


def best_detection(scores, boxes):
    scores = np.asarray(scores, dtype=np.float64).reshape(-1)
    boxes = np.asarray(boxes, dtype=np.float64).reshape(-1, 4)
    if scores.size == 0 or boxes.shape[0] != scores.size:
        raise RuntimeError("the detector returned an unexpected shape")
    index = int(np.nanargmax(scores))
    score = float(scores[index])
    if not math.isfinite(score):
        return 0.0, None
    return score, [float(value) for value in boxes[index]]


def bird_box(score, box, width, height):
    """Pixel rect of the best query, or None when it is not a usable bird."""
    if score < DETECT_MIN or box is None:
        return None
    cx, cy, bw, bh = box
    x = (cx - bw / 2) * width
    y = (cy - bh / 2) * height
    rect_w = bw * width
    rect_h = bh * height
    x0 = max(0.0, x)
    y0 = max(0.0, y)
    x1 = min(float(width), x + rect_w)
    y1 = min(float(height), y + rect_h)
    if x1 - x0 < 1 or y1 - y0 < 1 or not math.isfinite(score):
        return None
    return x0, y0, x1 - x0, y1 - y0


def padded_square(box, width, height):
    """BirdIdentifier.paddedSquare, including CoreGraphics integral rounding."""
    x, y, rect_w, rect_h = box
    side = min(max(rect_w, rect_h) * (1 + 2 * CROP_MARGIN), float(max(width, height)))
    left = min(max(x + rect_w / 2 - side / 2, 0.0), max(width - side, 0.0))
    top = min(max(y + rect_h / 2 - side / 2, 0.0), max(height - side, 0.0))
    right = left + side
    bottom = top + side
    ileft = max(0, math.floor(left))
    itop = max(0, math.floor(top))
    iright = min(width, math.ceil(right))
    ibottom = min(height, math.ceil(bottom))
    if iright - ileft < 1 or ibottom - itop < 1:
        return None
    return ileft, itop, iright - ileft, ibottom - itop


def crop_for_encoder(image, box):
    square = padded_square(box, image.width, image.height)
    if square is None:
        return None
    left, top, width, height = square
    return center_crop(image.crop((left, top, left + width, top + height)), 224)


def coreml_binary():
    binary = HERE / ".build" / "coreml_predict"
    source = HERE / "coreml_predict.swift"
    if not binary.exists() or binary.stat().st_mtime < source.stat().st_mtime:
        binary.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(["swiftc", "-O", "-o", str(binary), str(source)], check=True)
    return binary


def run_coreml(model_path, jobs):
    """Run one compiled model on PIL images. jobs are {id, image, scaling}."""
    if not jobs:
        return {}
    binary = coreml_binary()
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        manifest = []
        for job in jobs:
            raw = root / f"{len(manifest):03d}.rgb"
            raw.write_bytes(np.asarray(job["image"], dtype=np.uint8).tobytes())
            manifest.append({
                "id": job["id"],
                "raw": str(raw),
                "width": job["image"].width,
                "height": job["image"].height,
                "scaling": job["scaling"],
            })
        manifest_path = root / "jobs.json"
        manifest_path.write_text(json.dumps(manifest))
        completed = subprocess.run(
            [str(binary), str(model_path), str(manifest_path)],
            check=True,
            capture_output=True,
        )
    if completed.stderr:
        print(completed.stderr.decode(), end="")
    return json.loads(completed.stdout)


def onnx_named(session, image):
    names = [output.name for output in session.get_outputs()]
    values = session.run(names, {"image": pixels(image)})
    return dict(zip(names, values))


def unit(embedding):
    vector = np.asarray(embedding, dtype=np.float64).reshape(-1)
    length = np.linalg.norm(vector)
    if not np.isfinite(length) or length == 0:
        raise RuntimeError("encoder returned a zero embedding")
    return vector / length


def no_bird(score):
    return {
        "level": "noBird",
        "label": "No bird found",
        "speciesCode": None,
        "confidence": 0.0,
        "detectorScore": max(0.0, min(float(score), 1.0)),
        "candidates": [],
    }


def rank_embedding(catalog, embedding, score):
    ranked = decide_embedding(catalog, unit(embedding).tolist())
    ranked["detectorScore"] = max(0.0, min(float(score), 1.0))
    return ranked


def same_top1(left, right):
    return (
        left["level"] == right["level"]
        and left["label"] == right["label"]
        and left["speciesCode"] == right["speciesCode"]
    )


def cosine(left, right):
    if left is None or right is None:
        return None
    left = np.asarray(left, dtype=np.float64).reshape(-1)
    right = np.asarray(right, dtype=np.float64).reshape(-1)
    if left.shape != right.shape:
        raise RuntimeError(f"embeddings have different lengths ({left.size} and {right.size})")
    denom = np.linalg.norm(left) * np.linalg.norm(right)
    if denom == 0:
        return None
    return float(left @ right / denom)


def public_result(result):
    return {
        "level": result["level"],
        "label": result["label"],
        "speciesCode": result["speciesCode"],
        "confidence": result["confidence"],
        "detectorScore": result["detectorScore"],
        "candidates": [
            {"code": item["code"], "probability": item["probability"]}
            for item in result["candidates"][:5]
        ],
    }


def rect_iou(left, right):
    if left is None or right is None:
        return None
    ax, ay, aw, ah = left
    bx, by, bw, bh = right
    x1, y1 = max(ax, bx), max(ay, by)
    x2, y2 = min(ax + aw, bx + bw), min(ay + ah, by + bh)
    intersection = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    union = aw * ah + bw * bh - intersection
    if union <= 0:
        return None
    return float(intersection / union)


def attribution(entry):
    observer = entry.get("observer") or ""
    license_name = entry.get("license") or ""
    if observer and license_name:
        return f"{observer} ({license_name})"
    return observer or license_name or None


def load_samples(samples, manifest_path):
    manifest = json.loads(manifest_path.read_text())
    paths = []
    for entry in manifest["samples"]:
        path = samples / entry["file"]
        if not path.is_file():
            raise SystemExit(f"Missing {path}. Run: uv run fetch_gate_samples.py")
        digest = sha256(path)
        if digest != entry["sha256"]:
            raise SystemExit(f"{path.name} does not match the pinned sha256")
        paths.append((path, entry))
    return paths


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--models", type=Path, required=True, help="directory with the compiled Core ML models")
    parser.add_argument("--onnx", type=Path, help="directory with the ONNX files; defaults to --models")
    parser.add_argument("--samples", type=Path, default=HERE / "samples")
    parser.add_argument("--manifest", type=Path, default=HERE / "gate-samples.json")
    parser.add_argument("--catalog", type=Path, default=REPO / "Resources" / "BirdID")
    parser.add_argument("--output", type=Path, default=HERE / "gate-results.json")
    args = parser.parse_args()
    onnx_dir = args.onnx or args.models
    catalog = load_catalog(args.catalog, "singapore")

    prepared = []
    for path, entry in load_samples(args.samples, args.manifest):
        image = decode(path)
        prepared.append({
            "entry": entry,
            "image": image,
            "stretched": image.resize((640, 640), Image.Resampling.BILINEAR),
        })

    print(f"Running Core ML detector on {len(prepared)} photos")
    core_detections = run_coreml(
        args.models / "BirdDetector.mlmodelc",
        [{"id": item["entry"]["file"], "image": item["stretched"], "scaling": "scaleFill"} for item in prepared],
    )
    print("Running ONNX detector")
    detector_onnx = ort.InferenceSession(
        str(onnx_dir / "BirdDetector.onnx"), providers=["CPUExecutionProvider"]
    )
    encoder_jobs = []
    for item in prepared:
        name = item["entry"]["file"]
        core_score, core_box = best_detection(core_detections[name]["bird_scores"], core_detections[name]["boxes"])
        onnx_outputs = onnx_named(detector_onnx, item["stretched"])
        onnx_score, onnx_box = best_detection(onnx_outputs["bird_scores"], onnx_outputs["boxes"])
        item["core_score"], item["core_box"] = core_score, core_box
        item["onnx_score"], item["onnx_box"] = onnx_score, onnx_box
        item["core_rect"] = bird_box(core_score, core_box, item["image"].width, item["image"].height)
        item["onnx_rect"] = bird_box(onnx_score, onnx_box, item["image"].width, item["image"].height)
        for which, rect in (("core", item["core_rect"]), ("onnx", item["onnx_rect"])):
            crop = crop_for_encoder(item["image"], rect) if rect is not None else None
            item[f"{which}_crop"] = crop
            if crop is not None:
                encoder_jobs.append({"id": f"{name}:{which}", "image": crop, "scaling": "centerCrop"})

    print(f"Running Core ML encoder on {len(encoder_jobs)} crops")
    core_embeddings = run_coreml(args.models / "BirdEncoder.mlmodelc", encoder_jobs)
    onnx_embeddings = {}
    if encoder_jobs:
        print("Running ONNX encoder")
        encoder_onnx = ort.InferenceSession(
            str(onnx_dir / "BirdEncoder.onnx"), providers=["CPUExecutionProvider"]
        )
        for job in encoder_jobs:
            onnx_embeddings[job["id"]] = onnx_named(encoder_onnx, job["image"])["embedding"]

    rows = []
    passed = True
    for item in prepared:
        entry = item["entry"]
        name = entry["file"]

        def finish(which, score, crop):
            if crop is None:
                return no_bird(score), None
            raw = core_embeddings[f"{name}:{which}"]["embedding"] if which == "core" else onnx_embeddings[f"{name}:{which}"]
            return rank_embedding(catalog, raw, score), np.asarray(raw, dtype=np.float64).reshape(-1)

        core_result, core_embedding = finish("core", item["core_score"], item["core_crop"])
        onnx_result, onnx_embedding = finish("onnx", item["onnx_score"], item["onnx_crop"])
        # The Core ML box's crop, scored by both encoders, separates a box
        # disagreement from an embedding disagreement.
        shared_match = None
        shared_cosine = None
        if item["core_crop"] is not None:
            shared_core_raw = core_embeddings[f"{name}:core"]["embedding"]
            shared_onnx_raw = onnx_embeddings[f"{name}:core"]
            shared_core = rank_embedding(catalog, shared_core_raw, item["core_score"])
            shared_onnx = rank_embedding(catalog, shared_onnx_raw, item["core_score"])
            shared_match = same_top1(shared_core, shared_onnx)
            shared_cosine = cosine(shared_core_raw, shared_onnx_raw)
        match = same_top1(core_result, onnx_result)
        passed = passed and match
        rows.append({
            "file": name,
            "sha256": entry["sha256"],
            "license": entry.get("license"),
            "attribution": attribution(entry),
            "coreml": public_result(core_result),
            "onnx": public_result(onnx_result),
            "top1Match": match,
            "sameCropTop1Match": shared_match,
            "boxIoU": rect_iou(item["core_rect"], item["onnx_rect"]),
            "embeddingCosine": shared_cosine if shared_cosine is not None else cosine(core_embedding, onnx_embedding),
        })
        print(
            f"{name}: Core ML {core_result['label']} / ONNX {onnx_result['label']}"
            f"  match={match}  cosine={rows[-1]['embeddingCosine']}"
        )

    payload = {"catalog": catalog["id"], "passed": passed, "samples": rows}
    args.output.write_text(json.dumps(payload, indent=2) + "\n")
    print(f"Wrote {args.output.name}; passed={passed}")
    if not passed:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
