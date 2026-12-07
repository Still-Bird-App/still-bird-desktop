import { useState } from "react";
import type { ImageExtension } from "../../../shared/ipc";
import { t } from "@/lib/i18n";
import { settings, updateSettings, useSettings } from "@/lib/settings";
import { Button } from "./ui/button";

const impact = {
  heif: "Install HEIF Image Extensions to preview HEIC and HEIF photos in this folder.",
  raw: "Raw Image Extension is missing. Still Bird uses embedded JPEG previews for affected RAW photos when available.",
};

export function ImageExtensionNotice({ missing }: { missing: ImageExtension[] }) {
  const { ignoredImageExtensions } = useSettings();
  const [later, setLater] = useState<ImageExtension[]>([]);
  const bridge = window.still;
  if (bridge?.platform !== "win32") return null;
  const kind = missing.find(item => !ignoredImageExtensions.includes(item) && !later.includes(item));
  if (!kind) return null;
  return <Notice key={kind} kind={kind} install={() => bridge.openImageExtensionStore(kind)}
    later={() => setLater(items => [...items, kind])}
    ignore={() => updateSettings({ ignoredImageExtensions: [...settings().ignoredImageExtensions, kind] })} />;
}

function Notice({ kind, install, later, ignore }: {
  kind: ImageExtension;
  install: () => Promise<void>;
  later: () => void;
  ignore: () => void;
}) {
  const [failed, setFailed] = useState(false);
  async function openStore() {
    try {
      setFailed(false);
      await install();
    } catch {
      setFailed(true);
    }
  }
  return (
    <section className="mx-[22px] my-2 rounded-lg border border-primary/25 bg-secondary px-3 py-2 text-[12.5px]">
      <p role="status">{t(impact[kind])} {t("After installing, rescan this folder or restart Still Bird.")}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button size="sm" onClick={() => void openStore()}>{t("Install from Microsoft Store")}</Button>
        <Button size="sm" variant="outline" onClick={later}>{t("Remind me later")}</Button>
        <Button size="sm" variant="ghost" onClick={ignore}>{t("Don't show again")}</Button>
      </div>
      {failed && <p role="alert">{t("Couldn't open Microsoft Store or its website. Please try again.")}</p>}
    </section>
  );
}
