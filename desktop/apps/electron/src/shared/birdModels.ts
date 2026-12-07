/**
 * The bird detector and image encoder. They are downloaded once, as gzip files, instead of
 * shipping in the installer: `bytes` and `sha256` describe each model as the engine reads it,
 * and `downloadBytes` is about what the gzip file weighs.
 */
export type BirdModelFile = { name: string; bytes: number; sha256: string; downloadBytes: number };
export type BirdModelSet = { version: string; files: BirdModelFile[] };

export type BirdModelsStatus = {
  installed: boolean;
  /** What the download transfers and what the models take on disk, in bytes. */
  downloadBytes: number;
  installedBytes: number;
};

/** `installing` covers unpacking and checking a model after its last byte arrived. */
export type BirdModelsProgress = { phase: "downloading" | "installing"; receivedBytes: number; totalBytes: number };
