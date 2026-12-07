import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { inflateSync } from "node:zlib";
import { fileURLToPath } from "node:url";

const appDir = join(dirname(fileURLToPath(import.meta.url)), "..");

function decodePng(buffer) {
  assert.equal(buffer.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat = [];
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString("ascii");
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      assert.equal(data[10], 0, "png is compressed");
      assert.equal(data[11], 0, "png is filtered");
      assert.equal(data[12], 0, "png is interlaced");
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    offset += 12 + length;
  }
  assert.equal(bitDepth, 8);
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  assert.ok(channels === 3 || channels === 4, `unexpected png color type ${colorType}`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = Buffer.alloc(height * stride);
  let source = 0;
  const paeth = (left, up, upperLeft) => {
    const estimate = left + up - upperLeft;
    const leftDistance = Math.abs(estimate - left);
    const upDistance = Math.abs(estimate - up);
    const upperLeftDistance = Math.abs(estimate - upperLeft);
    if (leftDistance <= upDistance && leftDistance <= upperLeftDistance) return left;
    return upDistance <= upperLeftDistance ? up : upperLeft;
  };
  for (let y = 0; y < height; y += 1) {
    const filter = raw[source];
    source += 1;
    const row = pixels.subarray(y * stride, (y + 1) * stride);
    const previous = y === 0 ? Buffer.alloc(stride) : pixels.subarray((y - 1) * stride, y * stride);
    const rawRow = raw.subarray(source, source + stride);
    source += stride;
    if (filter === 0) rawRow.copy(row);
    else if (filter === 1) {
      for (let i = 0; i < stride; i += 1) row[i] = (rawRow[i] + (i >= channels ? row[i - channels] : 0)) & 255;
    } else if (filter === 2) {
      for (let i = 0; i < stride; i += 1) row[i] = (rawRow[i] + previous[i]) & 255;
    } else if (filter === 3) {
      for (let i = 0; i < stride; i += 1) {
        const left = i >= channels ? row[i - channels] : 0;
        row[i] = (rawRow[i] + Math.floor((left + previous[i]) / 2)) & 255;
      }
    } else if (filter === 4) {
      for (let i = 0; i < stride; i += 1) {
        const left = i >= channels ? row[i - channels] : 0;
        const up = previous[i];
        const upperLeft = i >= channels ? previous[i - channels] : 0;
        row[i] = (rawRow[i] + paeth(left, up, upperLeft)) & 255;
      }
    } else throw new Error(`unsupported png filter ${filter}`);
  }
  return { width, height, channels, pixels };
}

function rgba(image, x, y) {
  const index = (y * image.width + x) * image.channels;
  return [
    image.pixels[index],
    image.pixels[index + 1],
    image.pixels[index + 2],
    image.channels === 4 ? image.pixels[index + 3] : 255,
  ];
}

export function checkAppIcon() {
  const image = decodePng(readFileSync(join(appDir, "resources/icon/icon.png")));
  assert.equal(image.width, 1024);
  assert.equal(image.height, 1024);
  assert.equal(image.channels, 4, "icon.png has an alpha channel for macOS squircle margins");

  // macOS icons must keep transparent outer margins outside the 824x824 squircle.
  for (const [x, y] of [
    [0, 0],
    [image.width - 1, 0],
    [0, image.height - 1],
    [image.width - 1, image.height - 1],
    [40, 40],
    [image.width - 41, 40],
    [40, image.height - 41],
    [image.width - 41, image.height - 41],
  ]) {
    const [, , , alpha] = rgba(image, x, y);
    assert.equal(alpha, 0, `outer corner ${x},${y} is transparent`);
  }

  // Squircle tile is opaque Still Bird forest green; the perched bird sits in the middle.
  let transparentPixels = 0;
  let greenTilePixels = 0;
  let creamBirdPixels = 0;
  let sageWingPixels = 0;
  let goldPerchPixels = 0;
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const [r, g, b, a] = rgba(image, x, y);
      if (a === 0) {
        transparentPixels += 1;
        continue;
      }
      if (a < 240) continue;
      if (g > r + 10 && g >= b && r < 95 && g < 150) greenTilePixels += 1;
      if (r > 225 && g > 225 && b > 200) creamBirdPixels += 1;
      if (r > 185 && r < 215 && g > 200 && g < 225 && b > 160 && b < 190) sageWingPixels += 1;
      if (r > 190 && g > 150 && b < 130 && r > b + 70) goldPerchPixels += 1;
    }
  }

  const total = image.width * image.height;
  assert.ok(transparentPixels > total * 0.15, "macOS icon has transparent squircle margins");
  assert.ok(greenTilePixels > total * 0.25, "macOS squircle tile uses Still Bird forest green");
  assert.ok(creamBirdPixels > total * 0.05, "perched bird fills the center in warm cream");
  assert.ok(sageWingPixels > total * 0.015, "the wing is sage");
  assert.ok(goldPerchPixels > 5000, "the perch is warm Still Bird gold");

  for (const [x, y] of [
    [512, 160],
    [170, 512],
    [854, 512],
  ]) {
    const [r, g, b, a] = rgba(image, x, y);
    assert.equal(a, 255, `tile point ${x},${y} is opaque`);
    assert.ok(g > r + 10 && g >= b, `tile point ${x},${y} is forest green (${r},${g},${b})`);
  }

  const [chestR, chestG, chestB, chestA] = rgba(image, 657, 485);
  assert.equal(chestA, 255);
  assert.ok(chestR > 230 && chestG > 230 && chestB > 210, "bird's chest is warm cream");

  const [eyeR, eyeG, eyeB] = rgba(image, 634, 335);
  const [faceR] = rgba(image, 600, 335);
  assert.ok(eyeR < 55 && eyeG < 80 && eyeB < 60 && faceR > 230, "dark eye on a cream head");

  const [perchR, perchG, perchB, perchA] = rgba(image, 675, 725);
  assert.equal(perchA, 255);
  assert.ok(perchR > 190 && perchG > 150 && perchB < 130, "perch is warm gold");

  const icns = readFileSync(join(appDir, "resources/icon/icon.icns"));
  assert.equal(icns.subarray(0, 4).toString("ascii"), "icns");
  assert.equal(icns.readUInt32BE(4), icns.length);
  const types = new Set();
  for (let offset = 8; offset + 8 <= icns.length; ) {
    types.add(icns.subarray(offset, offset + 4).toString("ascii"));
    const length = icns.readUInt32BE(offset + 4);
    assert.ok(length >= 8);
    offset += length;
  }
  for (const type of ["ic07", "ic08", "ic09", "ic10", "ic11", "ic12", "ic13", "ic14"]) {
    assert.ok(types.has(type), `icns is missing ${type}`);
  }

  const ico = readFileSync(join(appDir, "resources/icon/icon.ico"));
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1);
  const count = ico.readUInt16LE(4);
  assert.equal(count, 6);
  const sizes = [];
  for (let index = 0; index < count; index += 1) {
    const entry = 6 + index * 16;
    const size = ico[entry] || 256;
    assert.equal(ico[entry + 1] || 256, size);
    const bytes = ico.readUInt32LE(entry + 8);
    const imageOffset = ico.readUInt32LE(entry + 12);
    assert.equal(ico.subarray(imageOffset, imageOffset + 4).toString("hex"), "89504e47");
    decodePng(ico.subarray(imageOffset, imageOffset + bytes));
    sizes.push(size);
  }
  assert.deepEqual(sizes, [16, 32, 48, 64, 128, 256]);

  const builder = readFileSync(join(appDir, "electron-builder.yml"), "utf8");
  assert.match(builder, /^ {2}icon: resources\/icon\/icon\.icns$/m);
  assert.match(builder, /^ {2}icon: resources\/icon\/icon\.ico$/m);
  assert.doesNotMatch(builder, /src-tauri/);
  const main = readFileSync(join(appDir, "src/main/index.ts"), "utf8");
  assert.match(main, /join\(app\.getAppPath\(\), "resources", "icon", "icon\.png"\)/);
  assert.match(main, /setIcon\(icon\)/);
  return true;
}

const invokedDirectly = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (invokedDirectly) {
  checkAppIcon();
  console.log("perched bird app icon ok");
}
