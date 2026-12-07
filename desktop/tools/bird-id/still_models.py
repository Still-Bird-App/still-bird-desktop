"""PyTorch modules shared by the Core ML and ONNX exporters.

Both runtimes start from these classes. They expect NCHW float tensors in the
0–1 range. Core ML's image input divides 0–255 RGB by 255 before the network.
The ONNX exporter wraps the same modules and does that division itself.
"""

from pathlib import Path

import torch
from transformers import RTDetrV2ForObjectDetection

import open_clip

HERE = Path(__file__).parent
BIOCLIP = "hf-hub:imageomics/bioclip-2"
DETECTOR = "PekingU/rtdetr_v2_r50vd"
SAMPLE = HERE / "samples" / "Todiramphus_chloris_405766074.jpg"


class Detector(torch.nn.Module):
    """RT-DETR v2 reduced to a bird score and box per query."""

    def __init__(self):
        super().__init__()
        # A fixed input size lets the anchors be built once here instead of
        # inside forward(), which neither Core ML nor a static ONNX graph can build.
        self.model = RTDetrV2ForObjectDetection.from_pretrained(
            DETECTOR, anchor_image_size=[640, 640]
        ).eval()
        self.bird = next(i for i, name in self.model.config.id2label.items() if name == "bird")

    def forward(self, image):
        outputs = self.model(pixel_values=image)
        # Boxes are normalized center x, center y, width, and height.
        return outputs.logits[..., self.bird].sigmoid(), outputs.pred_boxes


class Encoder(torch.nn.Module):
    def __init__(self):
        super().__init__()
        model, _, _ = open_clip.create_model_and_transforms(BIOCLIP)
        self.visual = model.visual.eval()
        mean = getattr(self.visual, "image_mean", None) or (0.48145466, 0.4578275, 0.40821073)
        std = getattr(self.visual, "image_std", None) or (0.26862954, 0.26130258, 0.27577711)
        self.register_buffer("mean", torch.tensor(mean).view(1, 3, 1, 1))
        self.register_buffer("std", torch.tensor(std).view(1, 3, 1, 1))

    def forward(self, image):
        embedding = self.visual((image - self.mean) / self.std)
        return embedding / embedding.norm(dim=-1, keepdim=True)


def to_tensor(image):
    import numpy as np

    return torch.from_numpy(np.asarray(image, dtype="float32") / 255).permute(2, 0, 1)[None]
