import { useEffect, useRef, useState } from "react";
import { Copy, Download, ImagePlus } from "lucide-react";
import { frameBitmap, renderLivePhoto, type LivePhotoFiles } from "@/model/liveShare";
import { defaultLiveSpeed, LIVE_SPEEDS, livePreviewEdge, liveSeconds, liveVideoAvailable, type LiveSpeed } from "@/model/liveVideo";
import { paintSharePhoto, renderShareCard, SHARE_STYLES, type ShareLayout, type ShareOptions, type ShareStyle, type WatermarkPosition } from "@/model/shareCard";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { plural, t } from "@/lib/i18n";
import { settings, updateSettings } from "@/lib/settings";

export type ShareFacts = {
  bird?: { name: string; englishName?: string | null; scientificName?: string | null } | null;
  camera?: string | null;
  settings?: string | null;
  location?: string | null;
};

/** The burst a photo belongs to, for sharing it as a Live Photo. */
export type ShareLive = {
  /** The burst's frames in capture order. */
  paths: readonly string[];
  /** The shared photo's place among them; it becomes the Live Photo's still. */
  key: number;
  /** A frame's upright preview as a JPEG. */
  loadFrame: (path: string) => Promise<Blob>;
  /** Open the dialog on the Live Photo. */
  start?: boolean;
};

type ShareDialogProps = {
  name: string;
  /** Upright preview pixels. */
  src?: string;
  facts: ShareFacts;
  busy: boolean;
  error?: string | null;
  /** Set when the photo is a burst frame. */
  live?: ShareLive | null;
  onSave: (canvas: HTMLCanvasElement) => void;
  onCopy: (canvas: HTMLCanvasElement) => void;
  /** Save a Live Photo; `render` draws and encodes it once a place is chosen. */
  onSaveLive?: (render: () => Promise<LivePhotoFiles>) => void;
  /** Save a Live Photo straight into the Mac's Photos library, where the pair is one item. */
  onSaveLiveToPhotos?: (render: () => Promise<LivePhotoFiles>) => void;
  onClose: () => void;
};

/** A loaded burst frame: its preview JPEG for the export, and a smaller picture for the moving preview. */
type LiveFrame = { jpeg: Blob; preview: ImageBitmap };

const POSITIONS: Array<{ id: WatermarkPosition; label: string }> = [
  { id: "bottomRight", label: "Bottom right" },
  { id: "bottomLeft", label: "Bottom left" },
  { id: "topRight", label: "Top right" },
  { id: "topLeft", label: "Top left" },
];

/**
 * A share card with optional bird names, app branding, and the website with its
 * QR code. The branding choices are remembered for the next card. A
 * burst frame can also be shared as a Live Photo that plays the whole burst on
 * the same card.
 */
export function ShareDialog({ name, src, facts, busy, error, live, onSave, onCopy, onSaveLive, onSaveLiveToPhotos, onClose }: ShareDialogProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const layoutRef = useRef<ShareLayout | null>(null);
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const frameCount = live?.paths.length ?? 0;
  const [mode, setMode] = useState<"photo" | "live">(live?.start ? "live" : "photo");
  const [framed, setFramed] = useState(true);
  const [speed, setSpeed] = useState<LiveSpeed>(() => defaultLiveSpeed(frameCount));
  const [frames, setFrames] = useState<LiveFrame[] | null>(null);
  const [loaded, setLoaded] = useState(0);
  const [liveError, setLiveError] = useState<string | null>(null);
  /** Frames drawn into the Live Photo being saved. */
  const [encoded, setEncoded] = useState<number | null>(null);
  /** Where the Live Photo being made is going, which is the button that shows the progress. */
  const [target, setTarget] = useState<"files" | "photos">("files");
  const loading = useRef(false);
  const open = useRef(true);
  const held = useRef<LiveFrame[]>([]);
  const isLive = mode === "live" && Boolean(live);
  const [style, setStyle] = useState<ShareStyle>("classic");
  const [showAppInfo, setShowAppInfo] = useState(() => settings().shareAppInfo);
  const [showWebsite, setShowWebsite] = useState(() => settings().shareWebsite);
  const [includeBird, setIncludeBird] = useState(true);
  const [includeCamera, setIncludeCamera] = useState(true);
  const [includeSettings, setIncludeSettings] = useState(true);
  const [includeLocation, setIncludeLocation] = useState(false);
  const [watermark, setWatermark] = useState("");
  const [position, setPosition] = useState<WatermarkPosition>("bottomRight");
  const [drawError, setDrawError] = useState<string | null>(null);

  useEffect(() => {
    if (!src) return;
    const element = new Image();
    element.onload = () => setImage(element);
    element.src = src;
  }, [src]);

  const options: ShareOptions = {
    style,
    frame: !isLive || framed,
    showAppInfo,
    showWebsite,
    bird: includeBird ? facts.bird : null,
    watermark,
    watermarkPosition: position,
    cameraModel: includeCamera ? facts.camera : null,
    shootingParameters: includeSettings ? facts.settings : null,
    location: includeLocation ? facts.location : null,
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !image) return;
    try {
      layoutRef.current = renderShareCard(canvas, image, options);
      setDrawError(null);
    } catch (problem) {
      setDrawError(problem instanceof Error ? problem.message : String(problem));
    }
    // `options` is rebuilt on every render from the values listed here.
  }, [image, style, isLive, framed, showAppInfo, showWebsite, includeBird, includeCamera, includeSettings, includeLocation, watermark, position, facts]);

  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
      for (const frame of held.current) frame.preview.close();
      held.current = [];
    };
  }, []);

  // Read the burst's frames the first time the Live Photo is shown. They stay loaded while the dialog is open.
  useEffect(() => {
    if (!isLive || !live || !image || loading.current) return;
    loading.current = true;
    if (!liveVideoAvailable()) {
      setLiveError(t("This computer can't make Live Photo video."));
      return;
    }
    const edge = livePreviewEdge(live.paths.length);
    const scale = Math.min(1, edge / Math.max(image.width, image.height));
    const size = { width: Math.max(1, Math.round(image.width * scale)), height: Math.max(1, Math.round(image.height * scale)) };
    const results: LiveFrame[] = new Array(live.paths.length);
    let next = 0;
    let failed = false;
    const worker = async () => {
      while (open.current && !failed && next < live.paths.length) {
        const index = next++;
        const jpeg = await live.loadFrame(live.paths[index]);
        const frame = { jpeg, preview: await frameBitmap(jpeg, size, "medium") };
        if (!open.current) {
          frame.preview.close();
          return;
        }
        results[index] = frame;
        held.current.push(frame);
        setLoaded((count) => count + 1);
      }
    };
    // Two at a time keeps the engine busy without holding up the rest of the window.
    Promise.all([worker(), worker()]).then(
      () => { if (open.current) setFrames(results); },
      (problem: unknown) => {
        failed = true;
        if (open.current) setLiveError(problem instanceof Error ? problem.message : String(problem));
      },
    );
  }, [isLive, live, image]);

  // Play the burst inside the card. Only the photo is redrawn; the card around it stays.
  const playing = isLive && frames !== null && image !== null && encoded === null && !drawError;
  useEffect(() => {
    if (!playing || !frames || !live) return;
    let index = live.key;
    const timer = setInterval(() => {
      const context = canvasRef.current?.getContext("2d");
      const layout = layoutRef.current;
      if (!context || !layout) return;
      index = (index + 1) % frames.length;
      paintSharePhoto(context, layout, frames[index].preview, { watermark, watermarkPosition: position });
    }, 1000 / speed);
    return () => clearInterval(timer);
  }, [playing, frames, live, speed, watermark, position, style, framed, showAppInfo, showWebsite, includeBird, includeCamera, includeSettings, includeLocation, facts]);

  async function renderLive(): Promise<LivePhotoFiles> {
    if (!frames || !live) throw new Error(t("The burst's frames are still loading."));
    setEncoded(0);
    try {
      return await renderLivePhoto({ frames: frames.map((frame) => frame.jpeg), key: live.key, options, speed, onProgress: (done) => setEncoded(done) });
    } finally {
      if (open.current) setEncoded(null);
    }
  }

  const making = t("Making the Live Photo… {done} of {total}", { done: encoded ?? 0, total: frameCount });
  /** The card's own lines can be chosen while the card is drawn. */
  const carded = !isLive || framed;
  const toggle = (label: string, checked: boolean, onChange: (value: boolean) => void, available: boolean) => (
    <label className="flex items-center gap-2 text-[12.5px]">
      <input type="checkbox" checked={checked && available} disabled={!available || busy} onChange={(event) => onChange(event.target.checked)} className="accent-primary" />
      <span className={available ? undefined : "text-muted-foreground"}>{label}</span>
    </label>
  );

  return (
    <Dialog open onOpenChange={(open) => (open || busy ? undefined : onClose())}>
      <DialogContent
        sizeKey="share"
        className="flex h-[calc(100vh-var(--titlebar-height)-40px)] min-h-[420px] w-[min(1100px,calc(100vw-40px))] min-w-[600px] max-w-none flex-col gap-3 sm:max-w-none"
      >
        <DialogHeader>
          <DialogTitle>{t("Share photo")}</DialogTitle>
          <DialogDescription>
            {name} · {t("Camera and GPS metadata are not embedded; anything shown is part of the image.")}
          </DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 gap-4">
          <div className="relative min-w-0 flex-1 overflow-hidden rounded-lg bg-photo-well">
            <div className="absolute inset-3 flex items-center justify-center">
              {image ? (
                <canvas ref={canvasRef} className="max-h-full max-w-full object-contain shadow-lg" style={{ maxHeight: "100%", maxWidth: "100%" }} data-testid="share-canvas" />
              ) : (
                <p className="text-[13px] text-muted-foreground">{t("Loading photo…")}</p>
              )}
            </div>
          </div>
          <aside className="flex w-[260px] shrink-0 flex-col gap-3">
            {/* The choices scroll; what the buttons do with them stays in reach below. */}
            <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1" data-testid="share-choices">
              {live ? (
                <fieldset disabled={busy} className="shrink-0">
                  <legend className="eyebrow mb-2 text-muted-foreground">{t("Share as")}</legend>
                  <div className="grid grid-cols-2 gap-2">
                    {(["photo", "live"] as const).map((item) => (
                      <label key={item} className={`flex cursor-pointer items-center gap-2 rounded-md border p-2 text-[12px] ${mode === item ? "border-primary bg-primary/5" : "border-border"}`}>
                        <input type="radio" name="share-mode" value={item} checked={mode === item} onChange={() => setMode(item)} className="accent-primary" />
                        <span>{t(item === "photo" ? "Photo" : "Live Photo")}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              ) : null}
              {isLive ? (
                <div className="flex shrink-0 flex-col gap-2">
                  <p className="text-[12px] text-muted-foreground" role="status" data-testid="live-status">
                    {frames
                      ? `${plural(frames.length, "{count} burst frame", "{count} burst frames")} · ${t("{seconds} s", { seconds: liveSeconds(frames.length, speed).toFixed(1) })}`
                      : t("Loading burst frames… {done} of {total}", { done: loaded, total: frameCount })}
                  </p>
                  <Select value={String(speed)} onValueChange={(value) => setSpeed(Number(value) as LiveSpeed)} disabled={busy}>
                    <SelectTrigger size="sm" className="w-full" aria-label={t("Playback speed")}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper">
                      {LIVE_SPEEDS.map((item) => (
                        <SelectItem key={item} value={String(item)}>
                          {t("{count} frames a second", { count: item })}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {toggle(t("Card around the photo"), framed, setFramed, true)}
                  <p className="text-[11.5px] leading-snug text-muted-foreground">
                    {onSaveLiveToPhotos
                      ? t("Save to Photos adds it to your Photos library as one Live Photo. Save Live Photo… writes a photo and a video under one name: only the two together are a Live Photo, and the video on its own is an ordinary video.")
                      : t("Saves a photo and a video under one name. Only the two together are a Live Photo: select both and import them into Photos on a Mac. The video on its own is an ordinary video.")}
                  </p>
                </div>
              ) : null}
              <fieldset disabled={busy || (isLive && !framed)} className="shrink-0">
                <legend className="eyebrow mb-2 text-muted-foreground">{t("Card style")}</legend>
                <div className="grid grid-cols-2 gap-2">
                  {SHARE_STYLES.map((item) => (
                    <label key={item.id} className={`flex cursor-pointer items-center gap-2 rounded-md border p-2 text-[12px] ${style === item.id ? "border-primary bg-primary/5" : "border-border"}`}>
                      <input type="radio" name="share-style" value={item.id} checked={style === item.id} onChange={() => setStyle(item.id)} className="accent-primary" />
                      <span aria-hidden="true" className="h-6 w-4 shrink-0 rounded-sm border-b-4 shadow-sm" style={{ backgroundColor: item.paper, borderColor: item.accent }} />
                      <span>{t(item.label)}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <p className="eyebrow text-muted-foreground">{t("Show on the card")}</p>
              {toggle(t("App name and icon"), showAppInfo, (value) => { setShowAppInfo(value); updateSettings({ shareAppInfo: value }); }, carded)}
              {toggle(t("Website and QR code"), showWebsite, (value) => { setShowWebsite(value); updateSettings({ shareWebsite: value }); }, carded && showAppInfo)}
              {toggle(t("Bird name"), includeBird, setIncludeBird, carded && Boolean(facts.bird))}
              {toggle(t("Camera"), includeCamera, setIncludeCamera, carded && Boolean(facts.camera))}
              {toggle(t("Shooting settings"), includeSettings, setIncludeSettings, carded && Boolean(facts.settings))}
              {toggle(t("Location"), includeLocation, setIncludeLocation, carded && Boolean(facts.location))}
              <label className="mt-2 block text-[12px] font-medium" htmlFor="share-watermark">
                {t("Watermark")}
              </label>
              <Input id="share-watermark" value={watermark} maxLength={80} disabled={busy} placeholder={t("Your name or ©")} onChange={(event) => setWatermark(event.target.value)} />
              <Select value={position} onValueChange={(value) => setPosition(value as WatermarkPosition)} disabled={busy || !watermark.trim()}>
                <SelectTrigger size="sm" className="w-full" aria-label={t("Watermark position")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {POSITIONS.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {t(item.label)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {error || drawError || (isLive && liveError) ? (
              <p className="mr-1 shrink-0 rounded-md bg-destructive/10 px-2.5 py-2 text-[12px] text-destructive" role="alert">
                {error ?? drawError ?? liveError}
              </p>
            ) : null}
            <div className="flex shrink-0 flex-col gap-2 pr-1">
              {isLive ? (
                <>
                  {onSaveLiveToPhotos ? (
                    <Button type="button" disabled={busy || !frames || Boolean(drawError)} onClick={() => { setTarget("photos"); onSaveLiveToPhotos(renderLive); }}>
                      <ImagePlus />
                      {encoded !== null && target === "photos" ? making : t("Save to Photos")}
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant={onSaveLiveToPhotos ? "outline" : "default"}
                    disabled={busy || !frames || Boolean(drawError) || !onSaveLive}
                    onClick={() => { setTarget("files"); onSaveLive?.(renderLive); }}
                  >
                    <Download />
                    {encoded !== null && target === "files" ? making : t("Save Live Photo…")}
                  </Button>
                </>
              ) : (
                <>
                  <Button type="button" disabled={busy || !image || Boolean(drawError)} onClick={() => canvasRef.current && onSave(canvasRef.current)}>
                    <Download />
                    {t("Save image…")}
                  </Button>
                  <Button type="button" variant="outline" disabled={busy || !image || Boolean(drawError)} onClick={() => canvasRef.current && onCopy(canvasRef.current)}>
                    <Copy />
                    {t("Copy image")}
                  </Button>
                </>
              )}
              <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
                {t("Done")}
              </Button>
            </div>
          </aside>
        </div>
      </DialogContent>
    </Dialog>
  );
}
