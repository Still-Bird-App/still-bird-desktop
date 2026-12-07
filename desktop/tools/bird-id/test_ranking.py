"""Check BirdRanking's Python port against the shared fixture and the Southeast Asia catalog."""

import json
import math
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE))

from ranking import decision, load_catalog, probabilities  # noqa: E402


def catalog_from(case):
    species = case["species"]
    flat = tuple(case["embeddings"])
    return {
        "id": "fixture",
        "logit_scale": case["logitScale"],
        "embedding_size": case["embeddingSize"],
        "species": species,
        "embeddings": flat,
    }


def main():
    fixture = json.loads((ROOT / "crates/still-core/tests/fixtures/ranking-cases.json").read_text())
    for key in ("embedding", "unweighted"):
        case = fixture[key]
        catalog = catalog_from(case)
        actual = probabilities(catalog, case["query"])
        for left, right in zip(actual, case["probabilities"], strict=True):
            if abs(left - right) >= 1e-9:
                raise SystemExit(f"{key} probability {left} != {right}")
        level, label, code, _confidence = decision(catalog["species"], actual)
        if (level, label, code) != (case["level"], case["label"], case["speciesCode"]):
            raise SystemExit(f"{key} decided {(level, label, code)}")

    for case in fixture["decisions"]:
        level, label, code, confidence = decision(case["species"], case["probabilities"])
        if (level, label, code) != (case["level"], case["label"], case["speciesCode"]):
            raise SystemExit(f"{case['name']} decided {(level, label, code)}")
        if abs(confidence - case["confidence"]) >= 1e-12:
            raise SystemExit(f"{case['name']} confidence {confidence}")

    catalog = load_catalog(ROOT / "region-packs" / "southeast-asia-350ccbff88cf", "southeast-asia")
    if catalog["id"] != "southeast-asia-350ccbff88cf" or catalog["embedding_size"] != 768:
        raise SystemExit("Southeast Asia catalog metadata changed")
    if len(catalog["species"]) < 500:
        raise SystemExit("Southeast Asia catalog is unexpectedly small")
    probs = probabilities(catalog, [0.0] * catalog["embedding_size"])
    if abs(math.fsum(probs) - 1) >= 1e-6 or not all(math.isfinite(value) for value in probs):
        raise SystemExit("Southeast Asia probabilities are not a distribution")
    print(f"ranking ok ({len(catalog['species'])} Southeast Asia species)")


if __name__ == "__main__":
    main()
