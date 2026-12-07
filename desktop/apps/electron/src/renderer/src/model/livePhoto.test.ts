import { describe, expect, it } from "vitest";
import { CONTENT_IDENTIFIER_KEY, livePhotoMovie, MOVIE_TIMESCALE, newContentIdentifier, STILL_IMAGE_TIME_KEY, withContentIdentifier } from "./livePhoto";

type Atom = { type: string; start: number; end: number; body: number };

const text = (bytes: Uint8Array) => new TextDecoder("latin1").decode(bytes);
const u32 = (bytes: Uint8Array, at: number) => new DataView(bytes.buffer, bytes.byteOffset).getUint32(at);
const u16 = (bytes: Uint8Array, at: number) => new DataView(bytes.buffer, bytes.byteOffset).getUint16(at);

/** The atoms laid end to end between `start` and `end`. */
function atoms(file: Uint8Array, start = 0, end = file.length): Atom[] {
  const found: Atom[] = [];
  for (let at = start; at + 8 <= end; ) {
    const size = u32(file, at);
    expect(size).toBeGreaterThanOrEqual(8);
    expect(at + size).toBeLessThanOrEqual(end);
    found.push({ type: text(file.subarray(at + 4, at + 8)), start: at, end: at + size, body: at + 8 });
    at += size;
  }
  return found;
}

/** Follow a path such as "moov/trak/mdia"; `skip` bytes into each named atom's body is where its children start. */
function find(file: Uint8Array, path: string, from?: Atom, index = 0): Atom {
  let scope = from;
  const names = path.split("/");
  names.forEach((name, depth) => {
    const children = atoms(file, scope ? scope.body : 0, scope ? scope.end : file.length).filter((atom) => atom.type === name);
    const child = children[depth === names.length - 1 ? index : 0];
    if (!child) throw new Error(`No ${name} atom in ${path}`);
    scope = child;
  });
  return scope!;
}

const ID = "0F6A3E1C-7B1D-4D7E-9A52-1C3B5D7E9F10";
const samples = Array.from({ length: 12 }, (_, index) => ({ data: Uint8Array.from({ length: 5 + index }, (_, byte) => (index * 16 + byte) & 0xff), key: index % 6 === 0 }));
const description = Uint8Array.from([1, 100, 0, 51, 255, 225, 0, 2, 9, 9, 1, 0, 1, 7]);
const movie = livePhotoMovie({ width: 1920, height: 1418, frameRate: 30, samples, description, identifier: ID, stillSample: 7, color: { primaries: 1, transfer: 13, matrix: 1 }, createdAt: 1_800_000_000 });

describe("Live Photo movie", () => {
  it("is a QuickTime file: type, samples, then the index", () => {
    expect(atoms(movie).map((atom) => atom.type)).toEqual(["ftyp", "mdat", "moov"]);
    expect(text(movie.subarray(8, 12))).toBe("qt  ");
    const header = find(movie, "moov/mvhd");
    expect(u32(movie, header.body + 12)).toBe(MOVIE_TIMESCALE);
    // Twelve frames at 30 a second.
    expect(u32(movie, header.body + 16)).toBe(12 * 20);
    expect(atoms(movie, find(movie, "moov").body, movie.length).map((atom) => atom.type)).toEqual(["mvhd", "trak", "trak", "meta"]);
  });

  it("indexes every video sample where its bytes are", () => {
    const video = find(movie, "moov/trak");
    const table = find(movie, "mdia/minf/stbl", video);
    const sizes = find(movie, "stsz", table);
    const offsets = find(movie, "stco", table);
    expect(u32(movie, sizes.body + 8)).toBe(samples.length);
    expect(u32(movie, offsets.body + 4)).toBe(samples.length);
    samples.forEach((sample, index) => {
      const size = u32(movie, sizes.body + 12 + index * 4);
      const offset = u32(movie, offsets.body + 8 + index * 4);
      expect(size).toBe(sample.data.length);
      expect(Array.from(movie.subarray(offset, offset + size))).toEqual(Array.from(sample.data));
    });
    // One run of twelve equal frames, and the two key frames.
    const timing = find(movie, "stts", table);
    expect([u32(movie, timing.body + 4), u32(movie, timing.body + 8), u32(movie, timing.body + 12)]).toEqual([1, 12, 20]);
    const sync = find(movie, "stss", table);
    expect([u32(movie, sync.body + 4), u32(movie, sync.body + 8), u32(movie, sync.body + 12)]).toEqual([2, 1, 7]);
  });

  it("describes H.264 video at the card's size with the encoder's settings and color", () => {
    const table = find(movie, "moov/trak/mdia/minf/stbl");
    const entry = find(movie, "stsd", table).body + 8;
    expect(text(movie.subarray(entry + 4, entry + 8))).toBe("avc1");
    expect([u16(movie, entry + 32), u16(movie, entry + 34)]).toEqual([1920, 1418]);
    const extensions = atoms(movie, entry + 86, entry + u32(movie, entry));
    expect(extensions.map((atom) => atom.type)).toEqual(["avcC", "colr"]);
    expect(Array.from(movie.subarray(extensions[0].body, extensions[0].end))).toEqual(Array.from(description));
    expect(text(movie.subarray(extensions[1].body, extensions[1].body + 4))).toBe("nclc");
    expect([0, 2, 4].map((at) => u16(movie, extensions[1].body + 4 + at))).toEqual([1, 13, 1]);
    const track = find(movie, "moov/trak/tkhd");
    expect([u32(movie, track.body + 76) >>> 16, u32(movie, track.body + 80) >>> 16]).toEqual([1920, 1418]);
  });

  it("carries the content identifier in the movie's metadata", () => {
    const meta = find(movie, "moov/meta");
    const keys = find(movie, "keys", meta);
    expect(u32(movie, keys.body + 4)).toBe(1);
    expect(text(movie.subarray(keys.body + 12, keys.end))).toBe(`mdta${CONTENT_IDENTIFIER_KEY}`);
    const item = find(movie, "ilst", meta).body;
    // Key 1, a UTF-8 value.
    expect(u32(movie, item + 4)).toBe(1);
    expect(text(movie.subarray(item + 12, item + 16))).toBe("data");
    expect(u32(movie, item + 16)).toBe(1);
    expect(text(movie.subarray(item + 24, item + u32(movie, item)))).toBe(ID);
  });

  it("marks the key photo's frame with a timed still-image-time value", () => {
    const marker = find(movie, "moov/trak", undefined, 1);
    expect(text(movie.subarray(find(movie, "mdia/hdlr", marker).body + 8, find(movie, "mdia/hdlr", marker).body + 12))).toBe("meta");
    // It describes the video track.
    const reference = find(movie, "tref/cdsc", marker);
    expect(u32(movie, reference.body)).toBe(1);
    // An empty edit up to frame 7, then one frame of the mark.
    const edits = find(movie, "edts/elst", marker).body;
    expect(u32(movie, edits + 4)).toBe(2);
    expect([u32(movie, edits + 8), u32(movie, edits + 12)]).toEqual([7 * 20, 0xffffffff]);
    expect([u32(movie, edits + 20), u32(movie, edits + 24)]).toEqual([20, 0]);
    const table = find(movie, "mdia/minf/stbl", marker);
    const entry = find(movie, "stsd", table).body + 8;
    expect(text(movie.subarray(entry + 4, entry + 8))).toBe("mebx");
    expect(text(movie.subarray(entry, entry + u32(movie, entry)))).toContain(`keydmdta${STILL_IMAGE_TIME_KEY}`);
    const offset = u32(movie, find(movie, "stco", table).body + 8);
    // Nine bytes: the size, local key 1, and the value.
    expect(Array.from(movie.subarray(offset, offset + 9))).toEqual([0, 0, 0, 9, 0, 0, 0, 1, 0xff]);
    expect(offset + 9).toBe(find(movie, "mdat").end);
  });

  it("starts the mark at the first frame without an empty edit, and keeps it inside the movie", () => {
    const first = livePhotoMovie({ width: 640, height: 480, frameRate: 30, samples, description, identifier: ID, stillSample: 0 });
    const edits = find(first, "edts/elst", find(first, "moov/trak", undefined, 1)).body;
    expect(u32(first, edits + 4)).toBe(1);
    const late = livePhotoMovie({ width: 640, height: 480, frameRate: 30, samples, description, identifier: ID, stillSample: 99 });
    expect(u32(late, find(late, "edts/elst", find(late, "moov/trak", undefined, 1)).body + 8)).toBe(11 * 20);
    // Every sample a key frame needs no sync table; no color is written unless it is known.
    const keyed = livePhotoMovie({ width: 640, height: 480, frameRate: 30, samples: samples.map((sample) => ({ ...sample, key: true })), description, identifier: ID, stillSample: 0 });
    expect(atoms(keyed, find(keyed, "moov/trak/mdia/minf/stbl").body, find(keyed, "moov/trak/mdia/minf/stbl").end).map((atom) => atom.type)).toEqual(["stsd", "stts", "stsc", "stsz", "stco"]);
    expect(() => livePhotoMovie({ width: 640, height: 480, frameRate: 30, samples: [], description, identifier: ID, stillSample: 0 })).toThrow();
    expect(() => livePhotoMovie({ width: 640, height: 480, frameRate: 7, samples, description, identifier: ID, stillSample: 0 })).toThrow();
  });
});

describe("Live Photo still", () => {
  const jfif = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xdb, 0x00, 0x03, 0x42, 0xff, 0xd9]);

  it("adds the identifier as Apple maker note tag 17, after the JFIF header", () => {
    const tagged = withContentIdentifier(jfif, ID);
    expect(Array.from(tagged.subarray(0, 20))).toEqual(Array.from(jfif.subarray(0, 20)));
    expect([tagged[20], tagged[21]]).toEqual([0xff, 0xe1]);
    const length = u16(tagged, 22);
    // The picture's own data follows untouched.
    expect(Array.from(tagged.subarray(22 + length))).toEqual(Array.from(jfif.subarray(20)));
    expect(text(tagged.subarray(24, 30))).toBe("Exif\0\0");
    const tiff = tagged.subarray(30, 22 + length);
    expect(text(tiff.subarray(0, 2))).toBe("MM");
    // IFD0 points at the Exif IFD, whose one entry is the maker note.
    expect([u16(tiff, 10), u32(tiff, 18)]).toEqual([0x8769, 26]);
    expect(u16(tiff, 28)).toBe(0x927c);
    const note = tiff.subarray(u32(tiff, 36), u32(tiff, 36) + u32(tiff, 32));
    expect(note.length).toBe(tiff.length - 44);
    expect(text(note.subarray(0, 14))).toBe("Apple iOS\0\0\u0001MM");
    expect([u16(note, 14), u16(note, 16), u16(note, 18), u32(note, 20)]).toEqual([1, 17, 2, ID.length + 1]);
    expect(text(note.subarray(u32(note, 24), u32(note, 24) + ID.length))).toBe(ID);
    expect(note[note.length - 1]).toBe(0);
  });

  it("works without a JFIF header and refuses anything that is not a JPEG", () => {
    const bare = Uint8Array.from([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x03, 0x42, 0xff, 0xd9]);
    const tagged = withContentIdentifier(bare, ID);
    expect([tagged[2], tagged[3]]).toEqual([0xff, 0xe1]);
    expect(Array.from(tagged.subarray(tagged.length - 7))).toEqual(Array.from(bare.subarray(2)));
    expect(() => withContentIdentifier(Uint8Array.from([0x89, 0x50, 0x4e, 0x47]), ID)).toThrow();
  });

  it("makes identifiers the way the iPhone camera writes them", () => {
    const identifier = newContentIdentifier();
    expect(identifier).toMatch(/^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/);
    expect(newContentIdentifier()).not.toBe(identifier);
  });
});
