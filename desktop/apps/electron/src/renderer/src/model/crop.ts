/**
 * Crop geometry for the editor, like `PhotoCropGeometry`. A crop is
 * `[x, y, width, height]` as fractions of the turned and flipped photo, with
 * (0, 0) at its top-left corner. Aspect ratios refer to image pixels.
 */

export type Crop = [number, number, number, number];
export type Size = { width: number; height: number };
export type Handle = "topLeft" | "top" | "topRight" | "right" | "bottomRight" | "bottom" | "bottomLeft" | "left";

export const FULL_CROP: Crop = [0, 0, 1, 1];

/** Fit the selection inside the preview, leaving room for its resize handles. */
export function cropPreviewLayout(crop: Crop, image: Size, stage: Size) {
  const padding = 12;
  const scale = image.width > 0 && image.height > 0 && crop[2] > 0 && crop[3] > 0
    ? Math.min(Math.max(0, stage.width - padding * 2) / (image.width * crop[2]),
      Math.max(0, stage.height - padding * 2) / (image.height * crop[3]))
    : 0;
  const width = image.width * scale;
  const height = image.height * scale;
  return {
    width,
    height,
    left: stage.width / 2 - (crop[0] + crop[2] / 2) * width,
    top: stage.height / 2 - (crop[1] + crop[3] / 2) * height,
  };
}

/** Smallest crop side, as a fraction, so the frame stays grabbable. */
const MINIMUM = 0.02;

export type AspectId = "freeform" | "original" | "square" | "4:3" | "3:4" | "3:2" | "2:3" | "16:9" | "9:16";

export const ASPECTS: Array<{ id: AspectId; label: string }> = [
  { id: "freeform", label: "Freeform" },
  { id: "original", label: "Original" },
  { id: "square", label: "1:1 · Square" },
  { id: "4:3", label: "4:3" },
  { id: "3:4", label: "3:4" },
  { id: "3:2", label: "3:2" },
  { id: "2:3", label: "2:3" },
  { id: "16:9", label: "16:9" },
  { id: "9:16", label: "9:16" },
];

/** Width over height in pixels, or null for freeform. */
export function aspectRatio(id: AspectId, image: Size): number | null {
  switch (id) {
    case "freeform":
      return null;
    case "original":
      return image.height > 0 ? image.width / image.height : null;
    case "square":
      return 1;
    default: {
      const [w, h] = id.split(":").map(Number);
      return w / h;
    }
  }
}

/** The same aspect after a quarter turn: 4:3 becomes 3:4. */
export function rotatedAspect(id: AspectId): AspectId {
  const swap: Partial<Record<AspectId, AspectId>> = { "4:3": "3:4", "3:4": "4:3", "3:2": "2:3", "2:3": "3:2", "16:9": "9:16", "9:16": "16:9" };
  return swap[id] ?? id;
}

/** A pixel ratio as a ratio of fractions. */
function normalized(ratio: number | null, image: Size): number | null {
  if (!ratio || !Number.isFinite(ratio) || ratio <= 0 || !image.width || !image.height) return null;
  return (ratio * image.height) / image.width;
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** The largest centered crop with the ratio, or the whole photo for freeform. */
export function fittedCrop(ratio: number | null, image: Size): Crop {
  const r = normalized(ratio, image);
  if (!r) return [...FULL_CROP];
  const width = Math.min(1, r);
  const height = width / r;
  return [(1 - width) / 2, (1 - height) / 2, width, height];
}

export function moveCrop(crop: Crop, dx: number, dy: number): Crop {
  const [x, y, width, height] = crop;
  return [clamp(x + dx, 0, 1 - width), clamp(y + dy, 0, 1 - height), width, height];
}

/** Drag an edge or corner by `dx`, `dy` fractions, keeping the opposite side fixed. */
export function resizeCrop(crop: Crop, handle: Handle, dx: number, dy: number, ratio: number | null, image: Size): Crop {
  let [x, y, width, height] = crop;
  let left = x;
  let top = y;
  let right = x + width;
  let bottom = y + height;
  const horizontal = handle.includes("eft") ? -1 : handle.includes("ight") ? 1 : 0;
  const vertical = handle.startsWith("top") ? -1 : handle.startsWith("bottom") ? 1 : 0;
  if (horizontal < 0) left = clamp(left + dx, 0, right - MINIMUM);
  if (horizontal > 0) right = clamp(right + dx, left + MINIMUM, 1);
  if (vertical < 0) top = clamp(top + dy, 0, bottom - MINIMUM);
  if (vertical > 0) bottom = clamp(bottom + dy, top + MINIMUM, 1);
  const r = normalized(ratio, image);
  if (!r) return [left, top, right - left, bottom - top];

  // Keep the ratio: the dragged dimension leads, the other follows from the fixed side.
  width = right - left;
  height = bottom - top;
  if (horizontal !== 0 && vertical !== 0) {
    // Corners follow whichever drag is proportionally larger.
    if (Math.abs(dx) / Math.max(width, MINIMUM) >= Math.abs(dy) / Math.max(height, MINIMUM)) height = width / r;
    else width = height * r;
  } else if (horizontal !== 0) {
    height = width / r;
  } else {
    width = height * r;
  }
  // Shrink to fit inside the photo while keeping the ratio.
  const anchorX = horizontal < 0 ? crop[0] + crop[2] : horizontal > 0 ? crop[0] : crop[0] + crop[2] / 2;
  const anchorY = vertical < 0 ? crop[1] + crop[3] : vertical > 0 ? crop[1] : crop[1] + crop[3] / 2;
  const roomX = horizontal < 0 ? anchorX : horizontal > 0 ? 1 - anchorX : 2 * Math.min(anchorX, 1 - anchorX);
  const roomY = vertical < 0 ? anchorY : vertical > 0 ? 1 - anchorY : 2 * Math.min(anchorY, 1 - anchorY);
  const scale = Math.min(1, roomX / width, roomY / height);
  width *= scale;
  height *= scale;
  const nextX = horizontal < 0 ? anchorX - width : horizontal > 0 ? anchorX : anchorX - width / 2;
  const nextY = vertical < 0 ? anchorY - height : vertical > 0 ? anchorY : anchorY - height / 2;
  return [clamp(nextX, 0, 1 - width), clamp(nextY, 0, 1 - height), width, height];
}

/** The crop after a clockwise quarter turn of the photo under it. */
export function rotateCropClockwise(crop: Crop): Crop {
  const [x, y, width, height] = crop;
  return [1 - (y + height), x, height, width];
}

export function rotateCropCounterclockwise(crop: Crop): Crop {
  const [x, y, width, height] = crop;
  return [y, 1 - (x + width), height, width];
}

export function flipCropHorizontal(crop: Crop): Crop {
  const [x, y, width, height] = crop;
  return [1 - (x + width), y, width, height];
}

export function flipCropVertical(crop: Crop): Crop {
  const [x, y, width, height] = crop;
  return [x, 1 - (y + height), width, height];
}

/** The exported size in pixels, rounded the way export rounds: crop edges move outward. */
export function outputSize(original: Size, quarterTurns: number, crop: Crop): Size {
  const turned = quarterTurns % 2 === 0 ? original : { width: original.height, height: original.width };
  const [x, y, width, height] = crop;
  const right = Math.min(turned.width, Math.ceil((x + width) * turned.width));
  const bottom = Math.min(turned.height, Math.ceil((y + height) * turned.height));
  return {
    width: Math.max(1, right - Math.floor(x * turned.width)),
    height: Math.max(1, bottom - Math.floor(y * turned.height)),
  };
}

export function isFullCrop(crop: Crop): boolean {
  return crop.every((value, index) => Math.abs(value - FULL_CROP[index]) < 1e-9);
}

/** Frame the detected bird with 25% breathing room on each side. */
export function birdCenteredCrop(box: Crop, ratio: number | null, image: Size): Crop | null {
  if (!box.every(Number.isFinite) || box[2] <= 0 || box[3] <= 0) return null;
  const left = clamp(box[0], 0, 1), top = clamp(box[1], 0, 1);
  const right = clamp(box[0] + box[2], 0, 1), bottom = clamp(box[1] + box[3], 0, 1);
  if (right <= left || bottom <= top) return null;
  let width = Math.max(MINIMUM, (right - left) * 1.5);
  let height = Math.max(MINIMUM, (bottom - top) * 1.5);
  const r = normalized(ratio, image);
  if (r) {
    width = Math.max(width, height * r);
    height = width / r;
    const scale = Math.min(1, 1 / width, 1 / height);
    width *= scale;
    height *= scale;
  } else {
    width = Math.min(1, width);
    height = Math.min(1, height);
  }
  return [clamp((left + right - width) / 2, 0, 1 - width),
    clamp((top + bottom - height) / 2, 0, 1 - height), width, height];
}
