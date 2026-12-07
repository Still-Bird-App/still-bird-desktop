import { mediaUrl } from "../../../shared/ipc";

/** Longest side of a video's grid poster, like a photo thumbnail. */
const POSTER_EDGE = 600;

export type VideoFacts = { width: number; height: number; duration: number };

/**
 * A poster frame for a video, read by Chromium from the opened folder. The
 * frame comes from a tenth of the way in, skipping black opening frames,
 * like the Mac app's AVFoundation poster.
 */
export function videoPoster(path: string, timeoutMs = 15_000): Promise<{ url: string } & VideoFacts> {
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    video.muted = true;
    // Without CORS the frame would taint the canvas and the poster couldn't be read.
    video.crossOrigin = "anonymous";
    video.preload = "auto";
    video.playsInline = true;
    let settled = false;
    const finish = (error?: Error, result?: { url: string } & VideoFacts) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.removeAttribute("src");
      video.load();
      if (error) reject(error);
      else resolve(result!);
    };
    const timer = setTimeout(() => finish(new Error("The video took too long to open.")), timeoutMs);
    video.addEventListener("error", () => finish(new Error("This video format can't be played here.")));
    video.addEventListener("loadedmetadata", () => {
      const duration = Number.isFinite(video.duration) ? video.duration : 0;
      video.currentTime = duration > 0 ? Math.min(duration * 0.1, 3) : 0;
    });
    video.addEventListener("seeked", () => {
      const width = video.videoWidth;
      const height = video.videoHeight;
      if (!width || !height) {
        finish(new Error("This video has no picture."));
        return;
      }
      const scale = Math.min(1, POSTER_EDGE / Math.max(width, height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const context = canvas.getContext("2d");
      if (!context) {
        finish(new Error("The poster could not be drawn."));
        return;
      }
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      finish(undefined, { url: canvas.toDataURL("image/jpeg", 0.8), width, height, duration: video.duration || 0 });
    });
    video.src = mediaUrl(path);
  });
}

export function durationLabel(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = String(total % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}
