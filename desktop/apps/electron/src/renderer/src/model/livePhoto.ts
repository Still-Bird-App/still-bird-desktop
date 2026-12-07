/**
 * Live Photos, written as the pair Apple Photos imports: a JPEG whose Apple
 * maker note names a content identifier, and a QuickTime movie that carries the
 * same identifier plus a timed `still-image-time` mark at the key photo's frame.
 * Files with the same name and identifier join into one Live Photo in Photos.
 *
 * Everything here is plain bytes, so it runs the same on macOS and Windows.
 */

export const CONTENT_IDENTIFIER_KEY = "com.apple.quicktime.content.identifier";
export const STILL_IMAGE_TIME_KEY = "com.apple.quicktime.still-image-time";

/** Movie time units per second; 30 frames a second is 20 units a frame. */
export const MOVIE_TIMESCALE = 600;

export type MovieSample = { data: Uint8Array; key: boolean };

/** Color numbers of ISO/IEC 23001-8, as QuickTime's `nclc` stores them. */
export type MovieColor = { primaries: number; transfer: number; matrix: number };

export type LiveMovie = {
  width: number;
  height: number;
  /** Frames a second; every sample lasts one frame. */
  frameRate: number;
  /** H.264 samples in decode order, each NAL unit prefixed by its 4-byte length. */
  samples: readonly MovieSample[];
  /** The AVCDecoderConfigurationRecord for `avcC`. */
  description: Uint8Array;
  /** Shared with the key photo's JPEG. */
  identifier: string;
  /** The sample the key photo shows. */
  stillSample: number;
  color?: MovieColor | null;
  /** Seconds since 1970. */
  createdAt?: number;
};

const encoder = new TextEncoder();

function bytes(...parts: Array<Uint8Array | readonly number[]>): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function u16(value: number): number[] {
  return [(value >>> 8) & 0xff, value & 0xff];
}

function u32(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}

function ascii(value: string): Uint8Array {
  return encoder.encode(value);
}

function atom(type: string | readonly number[], ...payload: Array<Uint8Array | readonly number[]>): Uint8Array {
  const body = bytes(...payload);
  return bytes(u32(body.length + 8), typeof type === "string" ? ascii(type) : type, body);
}

/** An atom that starts with a version byte and three flag bytes. */
function full(type: string, flags: number, ...payload: Array<Uint8Array | readonly number[]>): Uint8Array {
  return atom(type, u32(flags & 0xffffff), ...payload);
}

/** A QuickTime counted string. */
function pascal(value: string): Uint8Array {
  const text = ascii(value);
  return bytes([text.length], text);
}

const IDENTITY_MATRIX = [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000].flatMap(u32);

function handler(component: "mhlr" | "dhlr", subtype: string, name: string): Uint8Array {
  return full("hdlr", 0, ascii(component), ascii(subtype), ascii("appl"), u32(0), u32(0), pascal(name));
}

function dataInformation(): Uint8Array {
  // One self-reference: the samples are in this file.
  return atom("dinf", full("dref", 0, u32(1), full("alis", 1)));
}

function runs(durations: readonly number[]): Array<[count: number, duration: number]> {
  const out: Array<[number, number]> = [];
  for (const duration of durations) {
    const last = out[out.length - 1];
    if (last && last[1] === duration) last[0] += 1;
    else out.push([1, duration]);
  }
  return out;
}

function sampleTable(description: Uint8Array, durations: readonly number[], sizes: readonly number[], offsets: readonly number[], sync?: readonly number[]): Uint8Array {
  const timing = runs(durations);
  return atom(
    "stbl",
    full("stsd", 0, u32(1), description),
    full("stts", 0, u32(timing.length), timing.flatMap(([count, duration]) => [...u32(count), ...u32(duration)])),
    // Without a sync table every sample is a key frame.
    sync && sync.length < sizes.length ? full("stss", 0, u32(sync.length), sync.flatMap((index) => u32(index + 1))) : [],
    // One sample in each chunk.
    full("stsc", 0, u32(1), u32(1), u32(1), u32(1)),
    full("stsz", 0, u32(0), u32(sizes.length), sizes.flatMap(u32)),
    full("stco", 0, u32(offsets.length), offsets.flatMap(u32)),
  );
}

function trackHeader(id: number, duration: number, created: number, width: number, height: number): Uint8Array {
  return full(
    "tkhd",
    0xf,
    u32(created),
    u32(created),
    u32(id),
    u32(0),
    u32(duration),
    u32(0),
    u32(0),
    u16(0),
    u16(0),
    u16(0),
    u16(0),
    IDENTITY_MATRIX,
    u32(width << 16),
    u32(height << 16),
  );
}

function mediaHeader(duration: number, created: number): Uint8Array {
  // Language "und".
  return full("mdhd", 0, u32(created), u32(created), u32(MOVIE_TIMESCALE), u32(duration), u16(0x55c4), u16(0));
}

/**
 * The movie half of a Live Photo. Samples are written in order after the file
 * type, and the index follows them.
 */
export function livePhotoMovie(movie: LiveMovie): Uint8Array {
  const { width, height, samples } = movie;
  if (samples.length === 0) throw new Error("A Live Photo needs at least one video frame.");
  if (!Number.isInteger(MOVIE_TIMESCALE / movie.frameRate)) throw new Error("The frame rate must divide the movie timescale.");
  const frame = MOVIE_TIMESCALE / movie.frameRate;
  const duration = frame * samples.length;
  // QuickTime counts seconds from 1904.
  const created = Math.floor(movie.createdAt ?? Date.now() / 1000) + 2082844800;
  const stillSample = Math.min(samples.length - 1, Math.max(0, Math.floor(movie.stillSample)));

  const fileType = atom("ftyp", ascii("qt  "), u32(0), ascii("qt  "));
  // The mark's sample: one value under local key 1, -1 as the iPhone camera writes it.
  const mark = bytes(u32(9), u32(1), [0xff]);
  const dataStart = fileType.length + 8;
  const offsets: number[] = [];
  let offset = dataStart;
  for (const sample of samples) {
    offsets.push(offset);
    offset += sample.data.length;
  }
  const markOffset = offset;
  const data = atom("mdat", ...samples.map((sample) => sample.data), mark);

  const color = movie.color;
  const visual = atom(
    "avc1",
    [0, 0, 0, 0, 0, 0],
    u16(1),
    u16(0),
    u16(0),
    ascii("appl"),
    u32(0),
    u32(0x200),
    u16(width),
    u16(height),
    u32(0x00480000),
    u32(0x00480000),
    u32(0),
    u16(1),
    bytes(pascal("H.264"), new Uint8Array(32 - 6)),
    u16(24),
    u16(0xffff),
    atom("avcC", movie.description),
    color ? atom("colr", ascii("nclc"), u16(color.primaries), u16(color.transfer), u16(color.matrix)) : [],
  );
  const sync = samples.flatMap((sample, index) => (sample.key ? [index] : []));
  const video = atom(
    "trak",
    trackHeader(1, duration, created, width, height),
    atom(
      "mdia",
      mediaHeader(duration, created),
      handler("mhlr", "vide", "Core Media Video"),
      atom(
        "minf",
        full("vmhd", 1, u16(0x40), u16(0x8000), u16(0x8000), u16(0x8000)),
        handler("dhlr", "alis", "Core Media Data Handler"),
        dataInformation(),
        sampleTable(visual, samples.map(() => frame), samples.map((sample) => sample.data.length), offsets, sync),
      ),
    ),
  );

  // The key photo's place in the movie: an empty edit up to its frame, then one frame of the mark.
  const stillTime = stillSample * frame;
  const keys = atom(
    "mebx",
    [0, 0, 0, 0, 0, 0],
    u16(1),
    atom("keys", atom(u32(1), atom("keyd", ascii("mdta"), ascii(STILL_IMAGE_TIME_KEY)), atom("dtyp", u32(0), u32(65)))),
  );
  const edits = [
    ...(stillTime > 0 ? [[stillTime, 0xffffffff]] : []),
    [frame, 0],
  ];
  const marker = atom(
    "trak",
    trackHeader(2, stillTime + frame, created, 0, 0),
    atom("tref", atom("cdsc", u32(1))),
    atom("edts", full("elst", 0, u32(edits.length), edits.flatMap(([length, start]) => [...u32(length), ...u32(start), ...u32(0x00010000)]))),
    atom(
      "mdia",
      mediaHeader(frame, created),
      handler("mhlr", "meta", "Core Media Metadata"),
      atom(
        "minf",
        atom("gmhd", full("gmin", 0, u16(0x40), u16(0x8000), u16(0x8000), u16(0x8000), u16(0), u16(0))),
        handler("dhlr", "alis", "Core Media Data Handler"),
        dataInformation(),
        sampleTable(keys, [frame], [mark.length], [markOffset]),
      ),
    ),
  );

  const identifier = ascii(movie.identifier);
  // QuickTime's movie metadata: a key table and one UTF-8 value under key 1.
  const metadata = atom(
    "meta",
    full("hdlr", 0, u32(0), ascii("mdta"), u32(0), u32(0), u32(0), [0, 0]),
    full("keys", 0, u32(1), u32(8 + CONTENT_IDENTIFIER_KEY.length), ascii("mdta"), ascii(CONTENT_IDENTIFIER_KEY)),
    atom("ilst", atom(u32(1), atom("data", u32(1), u32(0), identifier))),
  );
  const header = full(
    "mvhd",
    0,
    u32(created),
    u32(created),
    u32(MOVIE_TIMESCALE),
    u32(duration),
    u32(0x00010000),
    u16(0x0100),
    new Uint8Array(10),
    IDENTITY_MATRIX,
    new Uint8Array(24),
    u32(3),
  );
  return bytes(fileType, data, atom("moov", header, video, marker, metadata));
}

/**
 * The same JPEG with an Exif block whose Apple maker note holds the content
 * identifier (tag 17). Nothing else is added: no camera, time, or location.
 */
export function withContentIdentifier(jpeg: Uint8Array, identifier: string): Uint8Array {
  if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw new Error("The share image is not a JPEG.");
  const value = bytes(ascii(identifier), [0]);
  // Offsets inside the maker note count from its first byte.
  const note = bytes(ascii("Apple iOS"), [0, 0, 1], ascii("MM"), u16(1), u16(0x0011), u16(2), u32(value.length), u32(32), u32(0), value);
  // TIFF header, IFD0 with the Exif pointer, then the Exif IFD with the maker note.
  const tiff = bytes(
    ascii("MM"),
    u16(42),
    u32(8),
    u16(1),
    u16(0x8769),
    u16(4),
    u32(1),
    u32(26),
    u32(0),
    u16(1),
    u16(0x927c),
    u16(7),
    u32(note.length),
    u32(44),
    u32(0),
    note,
  );
  const exif = bytes(ascii("Exif"), [0, 0], tiff);
  const segment = bytes([0xff, 0xe1], u16(exif.length + 2), exif);
  // Keep a JFIF header first, where decoders expect it.
  let at = 2;
  if (jpeg[2] === 0xff && jpeg[3] === 0xe0) at = 4 + ((jpeg[4] << 8) | jpeg[5]);
  return bytes(jpeg.subarray(0, at), segment, jpeg.subarray(at));
}

/** An upper-case UUID, like the identifiers the iPhone camera writes. */
export function newContentIdentifier(): string {
  return crypto.randomUUID().toUpperCase();
}
