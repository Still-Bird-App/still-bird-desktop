/** Burst detection lives in `src/shared` so the phone sharing server groups frames the same way. */
export * from "../../../shared/bursts";

import type { Burst } from "../../../shared/bursts";

/** Keep the scanned group's identity while deletions and Undo change its live frames. */
export function remainingBursts(bursts: readonly Burst[], paths: readonly string[]): Burst[] {
  const present = new Set(paths);
  return bursts.flatMap((burst) => {
    const frames = burst.frames.filter((path) => present.has(path));
    // Keep even the last frame reachable in an already-open burst; drop empty groups.
    return frames.length > 0 ? [{ ...burst, frames }] : [];
  });
}
