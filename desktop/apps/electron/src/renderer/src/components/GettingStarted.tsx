import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { t } from "@/lib/i18n";
import { keyLabel, shortcutLabel } from "@/lib/platform";

export const TOUR = [
  {
    title: "Open a photo folder",
    body: "Open a folder or drop it into the window. You can browse your photos without running analysis.",
  },
  {
    title: "Choose a region and identify birds",
    body: "Choose a bird region for each folder when you first identify birds. You can change it above the photos. Analysis runs on your computer.",
  },
  {
    title: "Review your bird suggestions",
    body: "Explore Species albums. Suggestions can be wrong: inspect the bird and correct its species when needed.",
  },
  {
    title: "Choose your best photographs",
    body: "Find best shots finds qualifying photos across the folder. Pick best frames compares each burst. Rate your favorites, then open an original in your external editor.",
  },
] as const;

type GettingStartedProps = {
  open: boolean;
  /** The page it opens on: the tour, or straight to the shortcuts. */
  page?: "tour" | "shortcuts";
  onClose: () => void;
  onFeedback?: () => void;
};

/** The four-step quick start, then keyboard shortcuts. */
export function GettingStarted({ open, page: start = "tour", onClose, onFeedback }: GettingStartedProps) {
  const [step, setStep] = useState(0);
  const [page, setPage] = useState<"tour" | "shortcuts">(start);
  useEffect(() => {
    if (open) setPage(start);
  }, [open, start]);
  const last = step === TOUR.length - 1;
  const close = () => {
    setStep(0);
    setPage("tour");
    onClose();
  };
  const shortcuts = [
    [shortcutLabel("O"), t("Open folder")],
    [shortcutLabel("K"), t("Connect to server")],
    [shortcutLabel("I", { shift: true }), t("Identify birds")],
    [shortcutLabel("E"), t("Edit photo")],
    [shortcutLabel("E", { alt: true }), t("Open in external editor")],
    ["1–5", t("Rate · 0 clears")],
    ["K", t("Favorite")],
    [keyLabel("trash"), t("Mark for Trash")],
    ["Space", t("Preview")],
    ["D", `${t("Preview")} · ${t("Original size / 1:1")} ↔ ${t("Fit whole photo")}`],
    ["← →", t("Browse")],
    [t("Scroll"), t("Zoom the preview")],
    [keyLabel("undo"), t("Undo")],
  ];

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : close())}>
      <DialogContent sizeKey="getting-started" className="sm:max-w-[500px]">
        {page === "tour" ? (
          <>
            <DialogHeader>
              <DialogTitle>{t("Quick start")}</DialogTitle>
              <DialogDescription>
                {step + 1} / {TOUR.length}
              </DialogDescription>
            </DialogHeader>
            <Progress value={((step + 1) / TOUR.length) * 100} aria-label={t("Tour progress")} className="h-1.5" />
            <div className="min-h-[110px]">
              <p className="text-[17px] font-semibold tracking-[-0.01em]">{t(TOUR[step].title)}</p>
              <p className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">{t(TOUR[step].body)}</p>
            </div>
            <div className="flex items-center gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={close}>
                {t("Skip tour")}
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setPage("shortcuts")}>
                {t("Keyboard shortcuts")}
              </Button>
              <span className="flex-1" />
              {step > 0 ? (
                <Button type="button" variant="outline" size="sm" onClick={() => setStep(step - 1)}>
                  {t("Back")}
                </Button>
              ) : null}
              <Button type="button" size="sm" onClick={() => (last ? close() : setStep(step + 1))}>
                {last ? t("Done") : t("Next")}
              </Button>
            </div>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{t("Keyboard shortcuts")}</DialogTitle>
              <DialogDescription>{t("Shortcuts work in the grid and the preview.")}</DialogDescription>
            </DialogHeader>
            <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-1.5 text-[13px]">
              {shortcuts.map(([key, action]) => (
                <div key={key} className="contents">
                  <dt className="font-mono text-[12px] text-muted-foreground">{key}</dt>
                  <dd className="m-0">{action}</dd>
                </div>
              ))}
            </dl>
            <div className="flex items-center gap-2">
              {onFeedback ? (
                <Button type="button" variant="ghost" size="sm" onClick={onFeedback}>
                  {t("Send feedback")}
                </Button>
              ) : null}
              <span className="flex-1" />
              <Button type="button" variant="outline" size="sm" onClick={() => setPage("tour")}>
                {t("Back")}
              </Button>
              <Button type="button" size="sm" onClick={close}>
                {t("Done")}
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
