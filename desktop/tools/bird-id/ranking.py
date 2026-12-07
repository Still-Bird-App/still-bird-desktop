"""Species ranking used by the ONNX / Core ML gate.

This follows PhotoCore's BirdRanking: a float32 dot product, Swift's natural
log prior of 0.5 * ln(report rate), then a float64 softmax. Ties keep the
earlier catalog entry. Species needs probability >= 0.5; genus or family
needs the summed probability >= 0.6.
"""

import json
import math
import struct
from pathlib import Path

FREQUENCY_WEIGHT = 0.5
SPECIES_MINIMUM = 0.5
GROUP_MINIMUM = 0.6


def genus(scientific_name):
    return scientific_name.split(" ", 1)[0]


def load_catalog(directory, stem="singapore"):
    directory = Path(directory)
    meta = json.loads((directory / f"{stem}.json").read_text())
    raw = (directory / f"{stem}-embeddings.bin").read_bytes()
    if len(raw) % 4 != 0:
        raise ValueError(f"{stem} embeddings are truncated")
    flat = struct.unpack("<" + "f" * (len(raw) // 4), raw)
    size = int(meta["embeddingSize"])
    species = meta["species"]
    if len(flat) != len(species) * size:
        raise ValueError(
            f"{stem} has {len(species)} species but {len(flat)} embedding values"
        )
    return {
        "id": meta["id"],
        "logit_scale": float(meta["logitScale"]),
        "embedding_size": size,
        "species": species,
        "embeddings": flat,
    }


def _similarities(catalog, query):
    flat = catalog["embeddings"]
    size = catalog["embedding_size"]
    if len(query) != size:
        raise ValueError(f"expected {size} embedding values, found {len(query)}")
    scale = catalog["logit_scale"]
    logits = []
    for index, species in enumerate(catalog["species"]):
        offset = index * size
        similarity = 0.0
        # Swift accumulates the dot product in Float, then widens to Double.
        for value, weight in zip(query, flat[offset : offset + size], strict=True):
            similarity += float(value) * float(weight)
        logit = scale * similarity
        rate = species.get("reportRate")
        if rate is not None:
            logit += FREQUENCY_WEIGHT * math.log(rate)
        logits.append(logit)
    return logits


def probabilities(catalog, query):
    logits = _similarities(catalog, query)
    largest = max(logits)
    exponentials = [math.exp(logit - largest) for logit in logits]
    total = math.fsum(exponentials)
    return [value / total for value in exponentials]


def _largest_group(species, probs, key):
    totals = []
    for bird, probability in zip(species, probs, strict=True):
        name = key(bird)
        for entry in totals:
            if entry[0] == name:
                entry[1] += probability
                break
        else:
            totals.append([name, probability])
    best_name, best_total = totals[0]
    for name, total in totals[1:]:
        if total > best_total:
            best_name, best_total = name, total
    return best_name, best_total


def decision(species, probs):
    """Return level, label, species code, and confidence."""
    if len(species) != len(probs):
        raise ValueError("each species needs one probability")
    best = max(range(len(probs)), key=lambda index: probs[index])
    top = species[best]
    if probs[best] >= SPECIES_MINIMUM:
        return "species", top["commonName"], top["code"], probs[best]
    genus_name, genus_total = _largest_group(species, probs, lambda bird: genus(bird["scientificName"]))
    if genus_total >= GROUP_MINIMUM:
        return "genus", f"{genus_name} sp.", None, genus_total
    family, family_total = _largest_group(species, probs, lambda bird: bird["family"])
    if family_total >= GROUP_MINIMUM:
        family_name = next(bird["familyName"] for bird in species if bird["family"] == family)
        return "family", family_name, None, family_total
    return "unknown", "Unknown bird", None, probs[best]


def candidates(species, probs, limit=5):
    order = sorted(range(len(probs)), key=lambda index: (-probs[index], index))
    return [
        {"code": species[index]["code"], "probability": probs[index]}
        for index in order[:limit]
    ]


def decide_embedding(catalog, embedding):
    values = list(embedding)
    norm = math.sqrt(math.fsum(value * value for value in values))
    if not math.isfinite(norm) or norm <= 0:
        raise ValueError("the embedding has no length")
    unit = [value / norm for value in values]
    probs = probabilities(catalog, unit)
    level, label, code, confidence = decision(catalog["species"], probs)
    return {
        "level": level,
        "label": label,
        "speciesCode": code,
        "confidence": confidence,
        "candidates": candidates(catalog["species"], probs),
    }
