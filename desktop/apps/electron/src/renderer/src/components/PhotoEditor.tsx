import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { FlipHorizontal2, FlipVertical2, Redo2, RotateCcw, RotateCw, Undo2 } from "lucide-react";
import type { ExportFormat, PhotoEditSpec } from "@/model/browse";
import {
  ASPECTS,
  birdCenteredCrop,
  aspectRatio,
  cropPreviewLayout,
  fittedCrop,
  flipCropHorizontal,
  flipCropVertical,
  FULL_CROP,
  isFullCrop,
  moveCrop,
  outputSize,
  resizeCrop,
  rotateCropClockwise,
  rotateCropCounterclockwise,
  rotatedAspect,
  type AspectId,
  type Crop,
  type Handle,
  type Size,
} from "@/model/crop";
import { Input } from "@/components/ui/input";
import { editedCopyPath, originalOverwriteFormat } from "@/model/editedCopy";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";

type Snapshot = { edit: PhotoEditSpec; aspect: AspectId };

const INITIAL: Snapshot = {
  edit: { quarterTurns: 0, flipHorizontal: false, flipVertical: false, crop: [...FULL_CROP] },
  aspect: "freeform",
};

/** The displayed photo turned a quarter clockwise. With one flip, the stored turn runs the other way. */
export function turned(edit: PhotoEditSpec, clockwise: boolean): PhotoEditSpec {
  const mirrored = edit.flipHorizontal !== edit.flipVertical;
  const step = clockwise !== mirrored ? 1 : 3;
  return {
    ...edit,
    quarterTurns: (edit.quarterTurns + step) % 4,
    crop: clockwise ? rotateCropClockwise(edit.crop) : rotateCropCounterclockwise(edit.crop),
  };
}

const HANDLES: Array<{ handle: Handle; className: string; label: string }> = [
  { handle: "topLeft", className: "-top-1.5 -left-1.5 cursor-nwse-resize", label: "top left corner" },
  { handle: "top", className: "-top-1.5 left-1/2 -translate-x-1/2 cursor-ns-resize", label: "top edge" },
  { handle: "topRight", className: "-top-1.5 -right-1.5 cursor-nesw-resize", label: "top right corner" },
  { handle: "right", className: "top-1/2 -right-1.5 -translate-y-1/2 cursor-ew-resize", label: "right edge" },
  { handle: "bottomRight", className: "-right-1.5 -bottom-1.5 cursor-nwse-resize", label: "bottom right corner" },
  { handle: "bottom", className: "-bottom-1.5 left-1/2 -translate-x-1/2 cursor-ns-resize", label: "bottom edge" },
  { handle: "bottomLeft", className: "-bottom-1.5 -left-1.5 cursor-nesw-resize", label: "bottom left corner" },
  { handle: "left", className: "top-1/2 -left-1.5 -translate-y-1/2 cursor-ew-resize", label: "left edge" },
];

type PhotoEditorProps = {
  name: string;
  /** Preview-size pixels of the upright photo. */
  src?: string;
  /** Pixel size of the original, for the exported size. */
  original: Size | null;
  birdBox?: Crop | null;
  onDetectBird?: () => Promise<Crop | null>;
  inPhotos?: boolean;
  saveInSameFolder?: boolean;
  onSaveInSameFolderChange?: (sameFolder: boolean) => void;
  saving: boolean;
  error?: string | null;
  onSave: (edit: PhotoEditSpec, format: ExportFormat, filename: string) => void;
  onSaveAs?: (edit: PhotoEditSpec, format: ExportFormat, filename: string) => void;
  onOverwrite?: (edit: PhotoEditSpec, format: ExportFormat) => void;
  onClose: () => void;
};

/** Rotate, flip, and crop a photo, then save an edited copy or overwrite a writable original. */
export function PhotoEditor({
  name,
  src,
  original,
  birdBox,
  onDetectBird,
  inPhotos = false,
  saveInSameFolder,
  onSaveInSameFolderChange,
  saving: isSaving,
  error,
  onSave,
  onSaveAs,
  onOverwrite,
  onClose,
}: PhotoEditorProps) {
  const [detecting, setDetecting] = useState(false);
  const [cropError, setCropError] = useState<string | null>(null);
  const saving = isSaving || detecting;
  const overwriteFormat = inPhotos ? null : originalOverwriteFormat(name);
  const [history, setHistory] = useState<Snapshot[]>([INITIAL]);
  const [position, setPosition] = useState(0);
  const [confirmingName, setConfirmingName] = useState(false);
  const [confirmingOverwrite, setConfirmingOverwrite] = useState(false);
  const [sameFolderLocal, setSameFolderLocal] = useState(true);
  const sameFolder = saveInSameFolder ?? sameFolderLocal;
  const [filename, setFilename] = useState(() => `${name.replace(/\.[^.]+$/, "")} ${t("edited")}`);
  let filenameError: string | null = null;
  try { editedCopyPath("/photo/original.jpg", filename, "jpeg"); }
  catch { filenameError = t("Enter a valid filename without folder separators."); }
  const [format, setFormat] = useState<ExportFormat>(() => originalOverwriteFormat(name) ?? "jpeg");
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState({ width: 0, height: 0 });
  const drag = useRef<{ handle: Handle | "move"; x: number; y: number; crop: Crop; display: Size } | null>(null);
  const [dragView, setDragView] = useState<Crop | null>(null);
  const snapshot = history[position];
  const edit = snapshot.edit;
  const previewSize: Size = image
    ? edit.quarterTurns % 2 === 0
      ? { width: image.naturalWidth, height: image.naturalHeight }
      : { width: image.naturalHeight, height: image.naturalWidth }
    : { width: 0, height: 0 };
  const pixelSize: Size = original
    ? edit.quarterTurns % 2 === 0
      ? original
      : { width: original.height, height: original.width }
    : previewSize;
  const ratio = aspectRatio(snapshot.aspect, pixelSize);
  const output = original ? outputSize(original, edit.quarterTurns, edit.crop) : null;
  // Keep the photo stationary under the pointer, then fit the finished selection.
  const display = cropPreviewLayout(dragView ?? edit.crop, previewSize, stage);

  function commit(next: Snapshot) {
    setHistory((current) => [...current.slice(0, position + 1), next].slice(-50));
    setPosition((current) => Math.min(current + 1, 49));
  }

  /** Replace the latest step while a drag is in progress, so one drag is one undo step. */
  function replace(next: Snapshot) {
    setHistory((current) => current.map((item, index) => (index === position ? next : item)));
  }

  useEffect(() => {
    if (!src) return;
    const element = new Image();
    element.onload = () => setImage(element);
    element.src = src;
  }, [src]);

  // The dialog mounts its content after the first effects run, so measure through a callback ref.
  const observer = useRef<ResizeObserver | null>(null);
  const setStageElement = useCallback((element: HTMLDivElement | null) => {
    stageRef.current = element;
    observer.current?.disconnect();
    observer.current = null;
    if (!element) return;
    const measure = () => setStage({ width: element.clientWidth, height: element.clientHeight });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    observer.current = new ResizeObserver(measure);
    observer.current.observe(element);
  }, []);

  // Draw the turned and flipped photo; the crop frame sits on top.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !image || !display.width) return;
    const ratioPixels = window.devicePixelRatio || 1;
    // Allocate only viewport pixels, even when a tiny crop magnifies the photo.
    canvas.width = Math.round(stage.width * ratioPixels);
    canvas.height = Math.round(stage.height * ratioPixels);
    const context = canvas.getContext("2d");
    if (!context) return;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.scale(ratioPixels, ratioPixels);
    context.translate(display.left + display.width / 2, display.top + display.height / 2);
    context.scale(edit.flipHorizontal ? -1 : 1, edit.flipVertical ? -1 : 1);
    context.rotate((edit.quarterTurns * Math.PI) / 2);
    const turnedSide = edit.quarterTurns % 2 === 1;
    const width = turnedSide ? display.height : display.width;
    const height = turnedSide ? display.width : display.height;
    context.drawImage(image, -width / 2, -height / 2, width, height);
  }, [image, edit.quarterTurns, edit.flipHorizontal, edit.flipVertical, display.width, display.height, display.left, display.top, stage.width, stage.height]);

  async function cropToBird() {
    setDetecting(true);
    setCropError(null);
    try {
      let box = birdBox ?? await onDetectBird?.();
      if (!box) throw new Error(t("No bird detected. Try cropping manually."));
      for (let turn = 0; turn < edit.quarterTurns; turn++) box = rotateCropClockwise(box);
      if (edit.flipHorizontal) box = flipCropHorizontal(box);
      if (edit.flipVertical) box = flipCropVertical(box);
      const crop = birdCenteredCrop(box, ratio, pixelSize);
      if (!crop) throw new Error(t("No bird detected. Try cropping manually."));
      commit({ ...snapshot, edit: { ...edit, crop } });
    } catch (error) {
      setCropError(error instanceof Error ? error.message : String(error));
    } finally { setDetecting(false); }
  }

  function startDrag(event: PointerEvent, handle: Handle | "move") {
    if (saving || drag.current || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    drag.current = { handle, x: event.clientX, y: event.clientY, crop: edit.crop, display };
    setDragView(edit.crop);
    commit(snapshot);
    (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
  }

  function moveDrag(event: PointerEvent) {
    const current = drag.current;
    if (!current || !current.display.width) return;
    const dx = (event.clientX - current.x) / current.display.width;
    const dy = (event.clientY - current.y) / current.display.height;
    const crop = current.handle === "move" ? moveCrop(current.crop, dx, dy) : resizeCrop(current.crop, current.handle, dx, dy, ratio, pixelSize);
    replace({ ...snapshot, edit: { ...edit, crop } });
  }

  function endDrag() {
    drag.current = null;
    setDragView(null);
  }

  function onKeyDown(event: KeyboardEvent) {
    if (saving || confirmingOverwrite) return;
    const mod = event.metaKey || event.ctrlKey;
    if (mod && event.key.toLowerCase() === "z") {
      event.preventDefault();
      if (event.shiftKey) setPosition((current) => Math.min(current + 1, history.length - 1));
      else setPosition((current) => Math.max(current - 1, 0));
    }
  }

  function toggleSameFolder(checked: boolean) {
    if (onSaveInSameFolderChange) onSaveInSameFolderChange(checked);
    else setSameFolderLocal(checked);
    if (!checked) setConfirmingName(false);
  }

  const [cx, cy, cw, ch] = edit.crop;

  return (
    <>
      <Dialog open onOpenChange={(open) => (open || saving || confirmingOverwrite ? undefined : onClose())}>
        <DialogContent
          sizeKey="edit-photo"
          className="flex h-[calc(100vh-var(--titlebar-height)-40px)] min-h-[440px] w-[min(1200px,calc(100vw-40px))] min-w-[620px] max-w-none flex-col gap-3 sm:max-w-none"
          onKeyDown={onKeyDown}
        >
          <DialogHeader>
            <DialogTitle>{t("Edit photo")}</DialogTitle>
            <DialogDescription>
              {name} · {overwriteFormat && onOverwrite
                ? t("Save a copy or overwrite the original when you finish.")
                : t("Edits are applied to a new file when you save.")}
            </DialogDescription>
          </DialogHeader>
        <div className="flex min-h-0 flex-1 gap-4">
          <div ref={setStageElement} className="relative min-w-0 flex-1 overflow-hidden rounded-lg bg-photo-well" onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag} onLostPointerCapture={endDrag}>
            {!image ? <p className="absolute inset-0 grid place-items-center text-[13px] text-muted-foreground">{t("Loading photo…")}</p> : null}
            {image && display.width ? (
              <>
                <canvas ref={canvasRef} className="absolute inset-0 size-full" data-testid="editor-canvas" />
                <div
                  className="absolute"
                  style={display}
                  aria-label={t("Photo with adjustable crop frame")}
                  role="img"
                >
                  {/* Clip only the shade, leaving the resize handles accessible. */}
                  <div className="pointer-events-none absolute inset-0 overflow-hidden" data-testid="crop-shade">
                  <div
                    className="pointer-events-none absolute border border-white/90"
                    style={{
                      left: cx * display.width,
                      top: cy * display.height,
                      width: cw * display.width,
                      height: ch * display.height,
                      boxShadow: "0 0 0 9999px rgb(0 0 0 / 0.5)",
                    }}
                  />
                  </div>
                  <div
                    role="button"
                    tabIndex={0}
                    aria-label={t("Move crop frame")}
                    className="absolute cursor-move touch-none"
                    style={{ left: cx * display.width, top: cy * display.height, width: cw * display.width, height: ch * display.height }}
                    onPointerDown={(event) => startDrag(event, "move")}
                  >
                    <span className="pointer-events-none absolute inset-x-0 top-1/3 border-t border-white/40" />
                    <span className="pointer-events-none absolute inset-x-0 top-2/3 border-t border-white/40" />
                    <span className="pointer-events-none absolute inset-y-0 left-1/3 border-l border-white/40" />
                    <span className="pointer-events-none absolute inset-y-0 left-2/3 border-l border-white/40" />
                    {HANDLES.map(({ handle, className, label }) => (
                      <span
                        key={handle}
                        role="button"
                        aria-label={t("Resize crop {handle}", { handle: t(label) })}
                        className={cn("absolute size-3 touch-none rounded-sm border border-black/40 bg-white", className)}
                        onPointerDown={(event) => startDrag(event, handle)}
                      />
                    ))}
                  </div>
                </div>
              </>
            ) : null}
          </div>
          <aside className="flex w-[250px] shrink-0 flex-col gap-4 overflow-y-auto">
            <section>
              <p className="eyebrow text-muted-foreground">{t("Rotate & flip")}</p>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <Button type="button" variant="outline" size="sm" disabled={saving} onClick={() => commit({ edit: turned(edit, false), aspect: rotatedAspect(snapshot.aspect) })}>
                  <RotateCcw />
                  {t("Left 90°")}
                </Button>
                <Button type="button" variant="outline" size="sm" disabled={saving} onClick={() => commit({ edit: turned(edit, true), aspect: rotatedAspect(snapshot.aspect) })}>
                  <RotateCw />
                  {t("Right 90°")}
                </Button>
                <Button type="button" variant="outline" size="sm" disabled={saving} onClick={() => commit({ ...snapshot, edit: { ...edit, flipHorizontal: !edit.flipHorizontal, crop: flipCropHorizontal(edit.crop) } })}>
                  <FlipHorizontal2 />
                  {t("Flip horizontal")}
                </Button>
                <Button type="button" variant="outline" size="sm" disabled={saving} onClick={() => commit({ ...snapshot, edit: { ...edit, flipVertical: !edit.flipVertical, crop: flipCropVertical(edit.crop) } })}>
                  <FlipVertical2 />
                  {t("Flip vertical")}
                </Button>
              </div>
            </section>
            <section>
              <p className="eyebrow text-muted-foreground">{t("Crop")}</p>
              <p className="mt-1 text-[11.5px] text-muted-foreground">{t("Drag the frame to move it. Drag an edge or corner to crop.")}</p>
              <Button type="button" variant="outline" size="sm" className="mt-2 w-full"
                disabled={saving || !image || (!birdBox && !onDetectBird)} onClick={() => void cropToBird()}>
                {t(detecting ? "Detecting bird…" : "Auto crop around bird")}
              </Button>
              {cropError ? <p role="alert" className="mt-1 text-[12px] text-destructive">{cropError}</p> : null}
              <label className="mt-2 block text-[12px] font-medium">{t("Aspect ratio")}</label>
              <Select
                value={snapshot.aspect}
                onValueChange={(value) => {
                  const aspect = value as AspectId;
                  commit({ aspect, edit: { ...edit, crop: fittedCrop(aspectRatio(aspect, pixelSize), pixelSize) } });
                }}
                disabled={saving}
              >
                <SelectTrigger size="sm" className="mt-1 w-full" aria-label={t("Aspect ratio")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {ASPECTS.map((aspect) => (
                    <SelectItem key={aspect.id} value={aspect.id}>
                      {t(aspect.label)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="mt-1.5"
                disabled={saving || (isFullCrop(edit.crop) && snapshot.aspect === "freeform")}
                onClick={() => commit({ aspect: "freeform", edit: { ...edit, crop: [...FULL_CROP] } })}
              >
                {t("Clear crop")}
              </Button>
            </section>
            <section className="flex gap-2">
              <Button type="button" variant="outline" size="sm" disabled={saving || position === 0} onClick={() => setPosition((current) => Math.max(0, current - 1))} title={t("Undo the last edit")}>
                <Undo2 />
                {t("Undo")}
              </Button>
              <Button type="button" variant="outline" size="sm" disabled={saving || position >= history.length - 1} onClick={() => setPosition((current) => Math.min(history.length - 1, current + 1))} title={t("Redo the last edit")}>
                <Redo2 />
                {t("Redo")}
              </Button>
              <Button type="button" variant="ghost" size="sm" disabled={saving || position === 0} onClick={() => commit(INITIAL)}>
                {t("Reset")}
              </Button>
            </section>
            <section>
              <label className="block text-[12px] font-medium">{t("Format")}</label>
              <Select value={format} onValueChange={(value) => setFormat(value as ExportFormat)} disabled={saving}>
                <SelectTrigger size="sm" className="mt-1 w-full" aria-label={t("Format")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="jpeg">JPEG</SelectItem>
                  <SelectItem value="png">PNG</SelectItem>
                  <SelectItem value="tiff">TIFF</SelectItem>
                </SelectContent>
              </Select>
              {format === "jpeg" ? <p className="mt-1 text-[11px] text-muted-foreground">{t("JPEG uses high quality compression and a white background for transparency.")}</p> : null}
              {output ? (
                <p className="mt-2 text-[12px] tabular-nums text-muted-foreground" data-testid="editor-output-size">
                  {t("{width} × {height} pixels", { width: output.width, height: output.height })}
                </p>
              ) : null}
            </section>
            {error ? <p className="rounded-md bg-destructive/10 px-2.5 py-2 text-[12px] text-destructive" role="alert">{error}</p> : null}
            <div className="mt-auto flex flex-col gap-2">
              {onSaveAs ? (
                <label className="flex cursor-pointer items-center gap-2 text-[12px] text-foreground select-none">
                  <input
                    type="checkbox"
                    className="size-3.5 shrink-0 accent-primary"
                    checked={sameFolder}
                    disabled={saving}
                    onChange={(event) => toggleSameFolder(event.target.checked)}
                  />
                  <span>{inPhotos ? t("Save in Photos") : t("Save in same folder")}</span>
                </label>
              ) : null}
              {sameFolder && confirmingName ? (
                <form className="flex flex-col gap-2" onSubmit={(event) => {
                  event.preventDefault();
                  if (!saving && image && !filenameError) onSave(edit, format, filename);
                }}>
                  <label htmlFor="edited-filename" className="text-[12px] font-medium">{t("Filename")}</label>
                  <div className="flex items-center gap-1">
                    <Input id="edited-filename" autoFocus value={filename} disabled={saving}
                      onChange={(event) => setFilename(event.target.value)} />
                    <span className="text-[12px]">.{format === "jpeg" ? "jpg" : format}</span>
                  </div>
                  {filenameError ? <p role="alert" className="text-[12px] text-destructive">{filenameError}</p> : null}
                  <Button type="submit" disabled={saving || !image || !!filenameError}>
                    {saving ? t("Saving at full resolution…") : t("Confirm filename and save")}
                  </Button>
                </form>
              ) : (
                <Button
                  type="button"
                  disabled={saving || !image}
                  onClick={() => {
                    if (sameFolder || !onSaveAs) setConfirmingName(true);
                    else onSaveAs(edit, format, filename);
                  }}
                >
                  {saving && !sameFolder ? t("Saving at full resolution…") : t("Save copy…")}
                </Button>
              )}
              {!inPhotos && onOverwrite && !confirmingName ? (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={saving || !image || !overwriteFormat}
                    onClick={() => setConfirmingOverwrite(true)}
                  >
                    {t("Overwrite original…")}
                  </Button>
                  {!overwriteFormat ? (
                    <p className="text-[11px] text-muted-foreground">{t("Only JPEG, PNG, and TIFF originals can be overwritten.")}</p>
                  ) : null}
                </>
              ) : null}
              <Button type="button" variant="outline" disabled={saving} onClick={() => {
                if (confirmingName) setConfirmingName(false);
                else onClose();
              }}>
                {t("Cancel")}
              </Button>
              <p className="text-[11px] text-muted-foreground">
                {!sameFolder && onSaveAs
                  ? t("Choose a destination folder and filename when you save.")
                  : inPhotos
                    ? t("Confirm the filename to save a new item to Photos.")
                    : t("Confirm the filename to save beside the original and add it to the library.")}
              </p>
            </div>
          </aside>
        </div>
        </DialogContent>
      </Dialog>
      <AlertDialog open={confirmingOverwrite} onOpenChange={(open) => (open || saving ? undefined : setConfirmingOverwrite(false))}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Overwrite original photo?")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('Replace "{name}" on disk with the edited image? The original file cannot be restored.', { name })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={saving}>{t("Cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={saving || !overwriteFormat}
              onClick={() => {
                setConfirmingOverwrite(false);
                if (overwriteFormat && onOverwrite) onOverwrite(edit, overwriteFormat);
              }}
            >
              {t("Overwrite original")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
