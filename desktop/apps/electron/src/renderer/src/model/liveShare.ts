import { t } from "@/lib/i18n";
import { livePhotoMovie, newContentIdentifier, withContentIdentifier } from "./livePhoto";
import { coverCrop, LIVE_FRAME_RATE, liveVideoSize, openMovieEncoder, type LiveSpeed } from "./liveVideo";
import { canvasBytes, renderShareCard, type ShareOptions } from "./shareCard";

/** A Live Photo ready to save: the key photo's JPEG and the movie that plays the burst. */
export type LivePhotoFiles = { photo: Uint8Array; movie: Uint8Array };

type Size = { width: number; height: number };

/**
 * One burst frame's pixels at `size`. Frames of a burst share a pixel size, so
 * this is a plain decode; a frame of another shape fills the size from its center.
 */
export async function frameBitmap(jpeg: Blob, size?: Size, quality: ResizeQuality = "high"): Promise<ImageBitmap> {
  const full = await createImageBitmap(jpeg);
  if (!size || (full.width === size.width && full.height === size.height)) return full;
  try {
    const crop = coverCrop(full, size);
    return await createImageBitmap(full, Math.round(crop.x), Math.round(crop.y), Math.round(crop.width), Math.round(crop.height), {
      resizeWidth: size.width,
      resizeHeight: size.height,
      resizeQuality: quality,
    });
  } finally {
    full.close();
  }
}

/**
 * Draw every burst frame onto the same share card and encode the result: the
 * key frame's card as the JPEG, all of them as the movie. The card is drawn by
 * the code that draws a single photo's share image, so the two look alike.
 */
export async function renderLivePhoto(input: {
  /** Preview JPEGs in capture order. */
  frames: readonly Blob[];
  /** The frame the still photo shows. */
  key: number;
  options: ShareOptions;
  speed: LiveSpeed;
  onProgress?: (done: number, total: number) => void;
}): Promise<LivePhotoFiles> {
  const { frames, options, speed } = input;
  if (frames.length < 2) throw new Error(t("A Live Photo needs at least two burst frames."));
  const key = Math.min(frames.length - 1, Math.max(0, input.key));
  const card = document.createElement("canvas");
  const still = await frameBitmap(frames[key]);
  const size = { width: still.width, height: still.height };
  let photo: Uint8Array;
  try {
    renderShareCard(card, still, options);
    photo = await canvasBytes(card, "image/jpeg", 0.94);
  } finally {
    still.close();
  }

  const video = document.createElement("canvas");
  Object.assign(video, liveVideoSize(card.width, card.height));
  const context = video.getContext("2d");
  if (!context) throw new Error("The share card could not be drawn.");
  context.imageSmoothingQuality = "high";
  // Each burst frame is held for a whole number of movie frames.
  const copies = Math.max(1, Math.round(LIVE_FRAME_RATE / speed));
  const encoder = await openMovieEncoder(video.width, video.height);
  try {
    for (const [index, jpeg] of frames.entries()) {
      const bitmap = await frameBitmap(jpeg, size);
      try {
        renderShareCard(card, bitmap, options);
      } finally {
        bitmap.close();
      }
      context.drawImage(card, 0, 0, video.width, video.height);
      await encoder.add(video, copies);
      input.onProgress?.(index + 1, frames.length);
    }
    const movie = await encoder.finish();
    const identifier = newContentIdentifier();
    return {
      photo: withContentIdentifier(photo, identifier),
      movie: livePhotoMovie({
        width: video.width,
        height: video.height,
        frameRate: LIVE_FRAME_RATE,
        samples: movie.samples,
        description: movie.description,
        color: movie.color,
        identifier,
        // The middle of the key frame's time on screen.
        stillSample: key * copies + Math.floor(copies / 2),
      }),
    };
  } finally {
    encoder.close();
  }
}
