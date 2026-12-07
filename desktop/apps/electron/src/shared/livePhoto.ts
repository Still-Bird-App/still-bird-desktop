/**
 * Where a Live Photo is saved: the photo and its movie side by side under one
 * name, which is how Apple Photos and an iPhone recognize the pair.
 */
export type LivePhotoPaths = { photo: string; movie: string };

/** The pair's paths for the file chosen in the save panel. */
export function livePhotoPaths(chosen: string): LivePhotoPaths {
  const cut = Math.max(chosen.lastIndexOf("/"), chosen.lastIndexOf("\\"));
  const folder = chosen.slice(0, cut + 1);
  const name = chosen.slice(cut + 1);
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 ? name.slice(dot) : "";
  // A name typed without a JPEG extension keeps all of it.
  const jpeg = /^\.jpe?g$/i.test(extension);
  const stem = jpeg ? name.slice(0, dot) : name;
  return { photo: `${folder}${stem}${jpeg ? extension : ".jpg"}`, movie: `${folder}${stem}.mov` };
}
