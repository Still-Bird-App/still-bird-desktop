import appIcon from "../../../../resources/icon/icon.png";

export function BrandMark({ className }: { className?: string }) {
  return <img src={appIcon} alt="" draggable={false} className={className} />;
}
