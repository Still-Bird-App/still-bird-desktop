import QRCode from "qrcode";

/**
 * Share cards, drawn like `PhotoSharer` in the Mac app: the photo on paper,
 * a footer with the bird's names, optional Still Bird branding and, when asked
 * for, the website and its QR code. Camera and GPS metadata are not embedded; anything shown is part of the picture.
 */

export const APP_NAME = "Still Bird";
export const WEBSITE_URL = "https://stillbird.app/";
export const WEBSITE_LABEL = "stillbird.app";

/** The suggested file for a saved card: the photo's name, an underscore, then the app's, such as "IMG_1234_Still Bird.jpg". */
export function shareImageName(photoPath: string): string {
  const name = photoPath.split(/[/\\]/).pop() ?? photoPath;
  const dot = name.lastIndexOf(".");
  return `${dot > 0 ? name.slice(0, dot) : name}_${APP_NAME}.jpg`;
}

export type WatermarkPosition = "bottomRight" | "bottomLeft" | "topRight" | "topLeft";

export type ShareBird = { name: string; englishName?: string | null; scientificName?: string | null };

export type ShareStyle = "classic" | "gallery" | "field" | "postcard";

export const SHARE_STYLES: Array<{ id: ShareStyle; label: string; paper: string; accent: string }> = [
  { id: "classic", label: "Classic paper", paper: "rgb(249 247 242)", accent: "rgb(44 100 77)" },
  { id: "gallery", label: "Night gallery", paper: "#182126", accent: "#d5b878" },
  { id: "field", label: "Field notes", paper: "#eef0e5", accent: "#49654a" },
  { id: "postcard", label: "Travel postcard", paper: "#fff8ed", accent: "#ad5040" },
];

export type ShareOptions = {
  style?: ShareStyle;
  /** False leaves out the card: only the photo and its watermark are drawn. */
  frame?: boolean;
  /** The app's icon and name. */
  showAppInfo?: boolean;
  /**
   * The website's address and QR code beside the app's name. Off unless asked
   * for: some social platforms hide posts whose pictures carry a link or a QR code.
   */
  showWebsite?: boolean;
  bird?: ShareBird | null;
  watermark?: string;
  watermarkPosition?: WatermarkPosition;
  cameraModel?: string | null;
  shootingParameters?: string | null;
  location?: string | null;
};

const SANS = "Inter Variable, Inter, system-ui, sans-serif";
const SERIF = "Georgia, 'Songti SC', 'Noto Serif CJK SC', serif";

export function singleLine(value: string): string {
  return value.split(/\s+/).filter(Boolean).join(" ");
}

export function detailLines(options: ShareOptions): string[] {
  if (options.frame === false) return [];
  return [options.cameraModel, options.shootingParameters, options.location]
    .map((value) => (value ? singleLine(value) : ""))
    .filter(Boolean);
}

/** Geometry in top-left coordinates, scaled by the photo's width like the Mac layout. */
export function shareLayout(
  image: { width: number; height: number },
  detailCount = 0,
  style: ShareStyle = "classic",
  options: Pick<ShareOptions, "showAppInfo" | "showWebsite" | "bird" | "frame"> = {},
) {
  const framed = options.frame !== false;
  // Without the card the picture is the photo alone, at its own size.
  const contentWidth = framed ? Math.max(300, image.width) : image.width;
  const unit = Math.max(300, image.width) / 1000;
  const margin = framed ? Math.ceil((style === "gallery" ? 64 : style === "postcard" ? 48 : 32) * unit) : 0;
  const headerHeight = framed ? Math.ceil((style === "field" ? 68 : style === "postcard" ? 48 : 0) * unit) : 0;
  const showAppInfo = framed && options.showAppInfo !== false;
  const showWebsite = showAppInfo && options.showWebsite === true;
  const hasBird = framed && Boolean(options.bird && singleLine(options.bird.name));
  if (!framed) detailCount = 0;
  // Keep integer QR modules, including on very small source photos.
  const qrModules = websiteQr().size + 8;
  const qrScale = Math.max(1, Math.floor((84 * unit) / qrModules));
  const qrSide = showWebsite ? qrModules * qrScale : 0;
  // The icon and name alone sit at the footer's right edge.
  const brandWidth = showWebsite ? qrSide + 200 * unit : showAppInfo ? 150 * unit : 0;
  const detailsHeight = detailCount * 22 * unit;
  const footerContentHeight = Math.max(hasBird ? 72 * unit : 0, detailsHeight, showWebsite ? qrSide : showAppInfo ? 28 * unit : 0);
  const footerHeight = footerContentHeight > 0 ? Math.ceil(12 * unit + footerContentHeight) : 0;
  const footerTop = margin + footerHeight;
  const width = contentWidth + margin * 2;
  const height = image.height + margin * 2 + headerHeight + footerHeight;
  const photo = { x: Math.floor((width - image.width) / 2), y: margin + headerHeight, width: image.width, height: image.height };
  const qrColumnX = width - margin - qrSide;
  const availableWidth = contentWidth - brandWidth;
  const detailsOffset = hasBird && detailCount > 0 ? availableWidth * 0.45 : 0;
  return {
    detailsX: margin + detailsOffset,
    detailsWidth: availableWidth - detailsOffset,
    detailsHeight,
    unit,
    margin,
    footerHeight,
    footerTop,
    width,
    height,
    photo,
    showAppInfo,
    showWebsite,
    qrColumnX,
    qrScale,
    qrSide,
    textWidth: detailsOffset > 0 ? detailsOffset - 20 * unit : availableWidth,
    /** Vertical center of the footer. */
    footerCenter: height - margin - footerContentHeight / 2,
  };
}

type Ctx = CanvasRenderingContext2D;

function text(
  context: Ctx,
  value: string,
  rect: { x: number; y: number; width: number; height: number },
  font: string,
  color: string,
  options: { align?: "left" | "center" | "right"; tracking?: number } = {},
) {
  context.save();
  context.font = font;
  context.fillStyle = color;
  context.textBaseline = "top";
  if ("letterSpacing" in context && options.tracking) (context as Ctx & { letterSpacing: string }).letterSpacing = `${options.tracking}px`;
  let shown = value;
  if (context.measureText(shown).width > rect.width) {
    while (shown.length > 1 && context.measureText(`${shown}…`).width > rect.width) shown = shown.slice(0, -1);
    shown = `${shown}…`;
  }
  const width = context.measureText(shown).width;
  const x = options.align === "center" ? rect.x + (rect.width - width) / 2 : options.align === "right" ? rect.x + rect.width - width : rect.x;
  context.fillText(shown, x, rect.y);
  context.restore();
}

/** brand/icon.svg's colours: the tile, the bird, its wing and the perch. */
const EMBLEM = { tile: "#183d30", bird: "#f1efe0", wing: "#c7d6b0", perch: "#d8b46a" };

/** The app icon, drawn as vectors: brand/icon.svg's perched bird on its forest-green tile. */
export function drawEmblem(context: Ctx, rect: { x: number; y: number; width: number; height: number }) {
  // brand/icon.svg draws the bird in a 100-unit square at translate(50 50) scale(1.1) translate(-52 -51).
  const sx = rect.width / 100;
  const sy = rect.height / 100;
  const p = (x: number, y: number): [number, number] => [rect.x + (50 + 1.1 * (x - 52)) * sx, rect.y + (50 + 1.1 * (y - 51)) * sy];
  const unit = 1.1 * sx;
  context.save();
  context.fillStyle = EMBLEM.tile;
  context.beginPath();
  context.roundRect(rect.x, rect.y, rect.width, rect.height, rect.width * 0.225);
  context.fill();

  context.fillStyle = EMBLEM.bird;
  context.beginPath();
  context.moveTo(...p(84, 37));
  context.lineTo(...p(73.5, 32.5));
  context.bezierCurveTo(...p(71, 23.5), ...p(59, 20.5), ...p(53.5, 27.5));
  context.bezierCurveTo(...p(49, 33.5), ...p(47, 45), ...p(36, 57));
  context.lineTo(...p(15, 76.5));
  context.lineTo(...p(21.5, 78.5));
  context.lineTo(...p(42, 68));
  context.bezierCurveTo(...p(61, 71), ...p(75, 59), ...p(73.5, 41));
  context.closePath();
  context.fill();

  context.fillStyle = EMBLEM.wing;
  context.beginPath();
  context.moveTo(...p(52.5, 38));
  context.bezierCurveTo(...p(61, 44), ...p(63, 57), ...p(54, 64.5));
  context.bezierCurveTo(...p(48, 68), ...p(41, 68.5), ...p(36, 67.5));
  context.bezierCurveTo(...p(43, 60), ...p(47, 50), ...p(52.5, 38));
  context.closePath();
  context.fill();

  context.fillStyle = EMBLEM.tile;
  context.beginPath();
  const [ex, ey] = p(65.5, 31.5);
  context.arc(ex, ey, 2.3 * unit, 0, Math.PI * 2);
  context.fill();

  context.lineCap = "round";
  context.strokeStyle = EMBLEM.perch;
  context.lineWidth = 2.6 * unit;
  context.beginPath();
  context.moveTo(...p(26, 74.5));
  context.lineTo(...p(86, 74.5));
  context.stroke();

  context.strokeStyle = EMBLEM.bird;
  context.lineWidth = 2 * unit;
  context.beginPath();
  context.moveTo(...p(52, 69));
  context.lineTo(...p(51, 74.5));
  context.moveTo(...p(59.5, 68.5));
  context.lineTo(...p(60, 74.5));
  context.stroke();
  context.restore();
}

/** QR modules for the website, with medium error correction. */
export function websiteQr(): { size: number; dark: (row: number, column: number) => boolean } {
  const code = QRCode.create(WEBSITE_URL, { errorCorrectionLevel: "M" });
  return { size: code.modules.size, dark: (row, column) => Boolean(code.modules.get(row, column)) };
}

/** A share card's geometry, from `shareLayout`. */
export type ShareLayout = ReturnType<typeof shareLayout>;

/**
 * Draw the photo into its place on a card, with the watermark over it. A Live
 * Photo redraws just this for each frame; the card around it stays as it is.
 */
export function paintSharePhoto(context: Ctx, layout: Pick<ShareLayout, "photo" | "unit">, image: CanvasImageSource, options: Pick<ShareOptions, "watermark" | "watermarkPosition">) {
  const photo = layout.photo;
  const u = layout.unit;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, photo.x, photo.y, photo.width, photo.height);
  const watermark = options.watermark ? singleLine(options.watermark) : "";
  if (watermark) {
    const short = Math.min(photo.width, photo.height);
    const size = Math.max(1, short * 0.028);
    const inset = short * 0.035;
    const position = options.watermarkPosition ?? "bottomRight";
    const top = position.startsWith("top");
    const right = position.endsWith("Right");
    context.save();
    context.shadowColor = "rgb(0 0 0 / 0.85)";
    context.shadowBlur = 3 * u;
    context.shadowOffsetY = u;
    const markHeight = Math.min(photo.height, Math.ceil(size * 1.25 + 8 * u));
    text(
      context,
      watermark,
      { x: photo.x + inset, y: top ? photo.y + inset : photo.y + photo.height - inset - markHeight, width: Math.max(1, photo.width - inset * 2), height: markHeight },
      `500 ${size}px ${SANS}`,
      "rgb(255 255 255 / 0.88)",
      { align: right ? "right" : "left" },
    );
    context.restore();
  }
}

/** Draw a share card for an upright photo onto `canvas`. */
export function renderShareCard(canvas: HTMLCanvasElement, image: CanvasImageSource & { width: number; height: number }, options: ShareOptions) {
  const style = options.style ?? "classic";
  const theme = SHARE_STYLES.find((item) => item.id === style) ?? SHARE_STYLES[0];
  const ink = style === "gallery" ? "#f4f0e7" : style === "postcard" ? "#493a33" : "rgb(36 56 43)";
  const muted = style === "gallery" ? "#b8bcb6" : style === "postcard" ? "#856c5b" : "rgb(99 112 97)";
  const titleFont = style === "field" ? SANS : SERIF;
  const details = detailLines(options);
  const layout = shareLayout(image, details.length, style, options);
  const { unit: u, margin: x, textWidth, footerCenter: c } = layout;
  canvas.width = Math.round(layout.width);
  canvas.height = Math.round(layout.height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("The share card could not be drawn.");
  context.fillStyle = theme.paper;
  context.fillRect(0, 0, canvas.width, canvas.height);
  paintSharePhoto(context, layout, image, options);
  if (options.frame === false) return layout;

  // Decorations live in the same canvas as the photo, so exports include them.
  if (style === "gallery") {
    context.strokeStyle = theme.accent;
    context.lineWidth = u;
    context.strokeRect(layout.photo.x - 8 * u, layout.photo.y - 8 * u, layout.photo.width + 16 * u, layout.photo.height + 16 * u);
  } else if (style === "field") {
    context.fillStyle = theme.accent;
    context.fillRect(x, x, 5 * u, 32 * u);
    text(context, "FIELD NOTES / 观鸟手记", { x: x + 20 * u, y: x + 6 * u, width: layout.width - x * 2 - 20 * u, height: 24 * u }, `600 ${18 * u}px ${SANS}`, ink, { tracking: 2 * u });
  } else if (style === "postcard") {
    text(context, "A MOMENT IN THE WILD / 野外来信", { x, y: x, width: layout.width - x * 2, height: 24 * u }, `500 ${16 * u}px ${SERIF}`, theme.accent, { tracking: 1.5 * u });
    // Alternating postal stripes stay inside the paper border.
    for (let left = 0; left < layout.width; left += 48 * u) {
      context.fillStyle = Math.round(left / (48 * u)) % 2 === 0 ? theme.accent : "#66878b";
      context.fillRect(left, 0, 28 * u, 6 * u);
      context.fillRect(left, layout.height - 6 * u, 28 * u, 6 * u);
    }
  }

  const bird = options.bird;
  if (bird && singleLine(bird.name)) {
    const birdWidth = textWidth;
    const english = bird.englishName ? singleLine(bird.englishName) : "";
    const scientific = bird.scientificName ? singleLine(bird.scientificName) : "";
    const extra = (english ? 1 : 0) + (scientific ? 1 : 0);
    let top = c - ((30 + extra * 21) * u) / 2;
    text(context, singleLine(bird.name), { x, y: top, width: birdWidth, height: 30 * u }, `600 ${26 * u}px ${titleFont}`, ink);
    top += 30 * u;
    if (english) {
      text(context, english, { x: x + u, y: top, width: birdWidth, height: 23 * u }, `500 ${15 * u}px ${SANS}`, ink);
      top += 21 * u;
    }
    if (scientific) {
      text(context, scientific, { x: x + u, y: top, width: birdWidth, height: 23 * u }, `italic 400 ${14 * u}px ${SANS}`, muted);
    }
  }

  details.forEach((line, index) => {
    const y = c - layout.detailsHeight / 2 + (index * 22 + 2) * u;
    if (style === "field") {
      context.fillStyle = "rgb(73 101 74 / 0.2)";
      context.fillRect(layout.detailsX, y + 18 * u, layout.detailsWidth, u);
    }
    text(context, line, { x: layout.detailsX, y, width: layout.detailsWidth, height: 20 * u }, `500 ${14 * u}px ${SANS}`, ink);
  });

  if (layout.showAppInfo && !layout.showWebsite) {
    // The name ends at the paper's margin, with the icon before it.
    const font = `500 ${14 * u}px ${SANS}`;
    context.save();
    context.font = font;
    const nameWidth = Math.min(110 * u, context.measureText(APP_NAME).width);
    context.restore();
    const nameX = layout.width - x - nameWidth;
    drawEmblem(context, { x: nameX - 34 * u, y: c - 12 * u, width: 24 * u, height: 24 * u });
    text(context, APP_NAME, { x: nameX, y: c - 8 * u, width: nameWidth + u, height: 20 * u }, font, ink);
  } else if (layout.showWebsite) {
    const brandX = layout.qrColumnX - 180 * u;
    drawEmblem(context, { x: brandX, y: c - 12 * u, width: 24 * u, height: 24 * u });
    text(context, APP_NAME, { x: brandX + 34 * u, y: c - 18 * u, width: 130 * u, height: 20 * u }, `500 ${14 * u}px ${SANS}`, ink);
    text(context, WEBSITE_LABEL, { x: brandX + 34 * u, y: c + 4 * u, width: 130 * u, height: 16 * u }, `400 ${11 * u}px ${SANS}`, muted);

    // Integer module sizes and a four-module quiet zone survive JPEG export.
    const qr = websiteQr();
    const { qrScale: scale, qrSide: side } = layout;
    const qx = Math.floor(layout.qrColumnX);
    const qy = Math.floor(c - side / 2);
    context.fillStyle = "#ffffff";
    context.fillRect(qx, qy, side, side);
    context.fillStyle = "#000000";
    for (let row = 0; row < qr.size; row += 1) {
      for (let column = 0; column < qr.size; column += 1) {
        if (qr.dark(row, column)) context.fillRect(qx + (column + 4) * scale, qy + (row + 4) * scale, scale, scale);
      }
    }
  }

  return layout;
}

export function canvasBytes(canvas: HTMLCanvasElement, type: "image/jpeg" | "image/png", quality?: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error("The share card could not be saved."));
          return;
        }
        blob.arrayBuffer().then((buffer) => resolve(new Uint8Array(buffer)), reject);
      },
      type,
      quality,
    );
  });
}
