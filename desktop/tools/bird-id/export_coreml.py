# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = ["coremltools==9.0", "torch==2.7.1", "open_clip_torch", "transformers>=4.52,<5", "pillow", "numpy<2.3"]
# ///
"""Convert the bird detector and BioCLIP 2 image encoder to Core ML for Still.

Writes compiled models to Resources/BirdID/ (not committed; scripts/build-app.sh
copies them into the app):

    BirdDetector.mlmodelc  640x640 RGB image -> bird score and box per query
    BirdEncoder.mlmodelc   224x224 RGB image -> unit-length 768-d embedding

Both take ordinary 0-255 RGB images; scaling and BioCLIP's normalization are
inside the models. Weights are 8-bit by default (about 350 MB in total, half
of 16-bit) with no measurable change in the embeddings. Each conversion is
checked against PyTorch on a sample photo.

    uv run export_coreml.py [--fp16]
"""

import argparse
import shutil
import subprocess
import tempfile
from pathlib import Path

import coremltools as ct
import numpy as np
import torch
from PIL import Image, ImageOps

from still_models import SAMPLE, Detector, Encoder, to_tensor

HERE = Path(__file__).parent
OUTPUT = HERE.parent.parent / "Resources" / "BirdID"


def convert(module, size, output_names, fp16):
    example = torch.rand(1, 3, size, size)
    # The fused attention fast path traces to an op Core ML can't convert.
    torch.backends.mha.set_fastpath_enabled(False)
    with torch.no_grad():
        traced = torch.jit.trace(module.eval(), example)
    model = ct.convert(
        traced,
        inputs=[ct.ImageType(name="image", shape=example.shape, scale=1 / 255,
                             color_layout=ct.colorlayout.RGB)],
        outputs=[ct.TensorType(name=name) for name in output_names],
        minimum_deployment_target=ct.target.macOS14,
        compute_precision=ct.precision.FLOAT16,
    )
    if not fp16:
        config = ct.optimize.coreml.OptimizationConfig(
            global_config=ct.optimize.coreml.OpLinearQuantizerConfig(mode="linear_symmetric"))
        model = ct.optimize.coreml.linear_quantize_weights(model, config=config)
    return model


def compile_model(model, name, output):
    with tempfile.TemporaryDirectory() as temp:
        package = Path(temp) / f"{name}.mlpackage"
        model.save(str(package))
        target = output / f"{name}.mlmodelc"
        if target.exists():
            shutil.rmtree(target)
        subprocess.run(["xcrun", "coremlcompiler", "compile", str(package), str(output)],
                       check=True, stdout=subprocess.DEVNULL)
        size = sum(f.stat().st_size for f in target.rglob("*") if f.is_file())
        print(f"Wrote {target} ({size / 1e6:.0f} MB)")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--fp16", action="store_true", help="keep 16-bit weights: about twice the size")
    parser.add_argument("--output", type=Path, default=OUTPUT)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    sample = ImageOps.exif_transpose(Image.open(SAMPLE)).convert("RGB")

    detector = Detector()
    detector_ml = convert(detector, 640, ["bird_scores", "boxes"], args.fp16)
    resized = sample.resize((640, 640), Image.BILINEAR)
    with torch.no_grad():
        expected_scores, _ = detector(to_tensor(resized))
    actual = detector_ml.predict({"image": resized})["bird_scores"]
    print(f"Detector best bird score: PyTorch {expected_scores.max():.3f}, Core ML {actual.max():.3f}")
    compile_model(detector_ml, "BirdDetector", args.output)

    encoder = Encoder()
    encoder_ml = convert(encoder, 224, ["embedding"], args.fp16)
    square = sample.resize((224, 224), Image.BICUBIC)
    with torch.no_grad():
        expected = encoder(to_tensor(square))[0].numpy()
    actual = encoder_ml.predict({"image": square})["embedding"].reshape(-1)
    print(f"Encoder cosine similarity, PyTorch vs Core ML: {float(expected @ actual / np.linalg.norm(actual)):.4f}")
    compile_model(encoder_ml, "BirdEncoder", args.output)


if __name__ == "__main__":
    main()
