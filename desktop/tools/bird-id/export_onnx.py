# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = ["torch==2.7.1", "open_clip_torch", "transformers>=4.52,<5", "pillow", "numpy<2.3", "onnx>=1.17"]
# ///
"""Export the bird detector and BioCLIP 2 encoder to ONNX.

Uses the same PyTorch modules as export_coreml.py. Core ML divides a 0–255 RGB
image by 255 before those modules; these files do that division inside the
graph, so the input is still ordinary 0–255 RGB, NCHW float32.

    uv run export_onnx.py [--output ../../Resources/BirdID]

Writes BirdDetector.onnx (640×640 → bird_scores, boxes) and BirdEncoder.onnx
(224×224 → embedding). The files are large and are not committed.
"""

import argparse
import inspect
import warnings
from pathlib import Path

import torch
import torch.nn.functional as F
from torch.onnx.symbolic_opset11 import cat as cat_symbolic

from still_models import Detector, Encoder

HERE = Path(__file__).parent
OUTPUT = HERE.parent.parent / "Resources" / "BirdID"


class ScaledInput(torch.nn.Module):
    """Match Core ML's image scale: the graph consumes 0–255 RGB."""

    def __init__(self, inner):
        super().__init__()
        self.inner = inner

    def forward(self, image):
        return self.inner(image / 255)


class ExportableAttention(torch.nn.Module):
    """The same MultiheadAttention math, written so the ONNX graph has fixed ranks.

    nn.MultiheadAttention's packed projection traces to a transpose of unknown
    rank. BioCLIP's blocks and its attentional pooler both go through that path.
    """

    def __init__(self, source):
        super().__init__()
        self.source = source

    def forward(self, query, key, value, key_padding_mask=None, need_weights=False, attn_mask=None, average_attn_weights=True, is_causal=False):
        del key_padding_mask, need_weights, average_attn_weights, is_causal
        source = self.source
        if not source.batch_first:
            query, key, value = query.transpose(0, 1), key.transpose(0, 1), value.transpose(0, 1)
        if source.in_proj_weight is not None:
            weight_q, weight_k, weight_v = source.in_proj_weight.chunk(3, dim=0)
            if source.in_proj_bias is None:
                bias_q = bias_k = bias_v = None
            else:
                bias_q, bias_k, bias_v = source.in_proj_bias.chunk(3, dim=0)
        else:
            weight_q, weight_k, weight_v = source.q_proj_weight, source.k_proj_weight, source.v_proj_weight
            if source.in_proj_bias is None:
                bias_q = bias_k = bias_v = None
            else:
                bias_q, bias_k, bias_v = source.in_proj_bias.chunk(3, dim=0)
        query = F.linear(query, weight_q, bias_q)
        key = F.linear(key, weight_k, bias_k)
        value = F.linear(value, weight_v, bias_v)
        heads = source.num_heads
        head_dim = source.embed_dim // heads

        def split(tensor):
            batch, seq, _channels = tensor.shape
            return tensor.reshape(batch, seq, heads, head_dim).permute(0, 2, 1, 3)

        query, key, value = split(query), split(key), split(value)
        scores = torch.matmul(query, key.transpose(-2, -1)) * (head_dim ** -0.5)
        if attn_mask is not None:
            scores = scores + attn_mask
        mixed = torch.matmul(scores.softmax(dim=-1), value)
        batch, _heads, seq, _dim = mixed.shape
        mixed = mixed.permute(0, 2, 1, 3).reshape(batch, seq, heads * head_dim)
        output = source.out_proj(mixed)
        if not source.batch_first:
            output = output.transpose(0, 1)
        return output, None


def use_exportable_attention(module):
    for name, child in list(module.named_children()):
        if isinstance(child, torch.nn.MultiheadAttention):
            setattr(module, name, ExportableAttention(child))
        else:
            use_exportable_attention(child)


def register_legacy_aliases():
    # Recent PyTorch emits aten::concat. The ONNX exporter only knows aten::cat.
    torch.onnx.register_custom_op_symbolic("aten::concat", cat_symbolic, 17)


def export(module, size, output_names, path):
    example = torch.randint(0, 256, (1, 3, size, size), dtype=torch.float32)
    # The fused attention fast path traces to an op the static graph cannot hold.
    torch.backends.mha.set_fastpath_enabled(False)
    module.eval()
    with torch.no_grad():
        traced = torch.jit.trace(module, example)
        traced(example)
    kwargs = {
        "input_names": ["image"],
        "output_names": output_names,
        "opset_version": 17,
        "do_constant_folding": True,
        "dynamo": False,
    }
    accepted = inspect.signature(torch.onnx.export).parameters
    kwargs = {key: value for key, value in kwargs.items() if key in accepted}
    path.parent.mkdir(parents=True, exist_ok=True)
    torch.onnx.export(traced, example, str(path), **kwargs)
    size_mb = path.stat().st_size / 1e6
    print(f"Wrote {path} ({size_mb:.0f} MB)")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--output", type=Path, default=OUTPUT)
    parser.add_argument("--only", choices=("detector", "encoder"))
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    warnings.filterwarnings("ignore", category=torch.jit.TracerWarning)
    register_legacy_aliases()

    if args.only in (None, "detector"):
        export(ScaledInput(Detector()), 640, ["bird_scores", "boxes"], args.output / "BirdDetector.onnx")
    if args.only in (None, "encoder"):
        encoder = Encoder().eval()
        probe = torch.rand(1, 3, 224, 224)
        with torch.no_grad():
            original = encoder(probe)
            use_exportable_attention(encoder)
            patched = encoder(probe)
            cosine = F.cosine_similarity(original, patched).item()
        print(f"Attention rewrite vs MultiheadAttention cosine: {cosine:.6f}")
        if cosine < 0.999:
            raise SystemExit("The ONNX attention rewrite does not match PyTorch.")
        export(ScaledInput(encoder), 224, ["embedding"], args.output / "BirdEncoder.onnx")


if __name__ == "__main__":
    main()
