import { useRef, useState } from "react";
import { CalendarDays, X } from "lucide-react";
import { normalizedRange, rangeLabel, type DateRange } from "@/model/dates";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { locale, t } from "@/lib/i18n";
import { cn } from "@/lib/utils";

type DateFilterProps = {
  range: DateRange | null;
  /** Newest and oldest photo days, to suggest a range. */
  newest?: string;
  oldest?: string;
  onChange: (range: DateRange | null) => void;
};

/** A date input with its label and a button that opens the calendar. Sits in a two-column grid. */
export function DateField({ id, label, pickerLabel, ...props }: {
  id: string; label: string; pickerLabel: string;
} & React.ComponentProps<typeof Input>) {
  const input = useRef<HTMLInputElement>(null);
  return <>
    <label htmlFor={id}>{label}</label>
    <div className="relative">
      <Input {...props} id={id} ref={input} type="date" className="h-8 pr-9 [&::-webkit-calendar-picker-indicator]:hidden" />
      <Button type="button" variant="ghost" size="icon" className="absolute inset-y-0 right-0 size-8"
        aria-label={pickerLabel} onClick={() => input.current?.showPicker()}>
        <CalendarDays />
      </Button>
    </div>
  </>;
}

/** Narrow the grid to the photos taken between two days, inclusive. */
export function DateFilter({ range, newest, oldest, onChange }: DateFilterProps) {
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState(range?.from ?? "");
  const [to, setTo] = useState(range?.to ?? "");
  const label = range ? rangeLabel(range, locale()) : t("All dates");

  function openChange(next: boolean) {
    if (next) {
      setFrom(range?.from ?? newest ?? "");
      setTo(range?.to ?? newest ?? "");
    }
    setOpen(next);
  }

  return (
    <div className="flex items-center">
      <DropdownMenu open={open} onOpenChange={openChange}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className={cn("h-8 max-w-[230px] rounded-full bg-card text-[13px]", range && "border-primary text-primary", range && "rounded-r-none border-r-0")}
            aria-label={t("Filter by date")}
          >
            <CalendarDays className="text-muted-foreground" />
            <span className="truncate">{label}</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-[290px] p-3" onKeyDown={(event) => event.stopPropagation()}>
          <p className="text-[13px] font-semibold">{t("Filter by date")}</p>
          <p className="mt-1 text-[11.5px] text-muted-foreground">
            {t("Date taken, or file modified when no capture date is available. Dates use this computer's time zone.")}
          </p>
          <div className="mt-3 grid grid-cols-[44px_1fr] items-center gap-2 text-[12px]">
            <DateField id="date-from" label={t("From")} pickerLabel={t("Choose start date")} value={from} min={oldest} max={newest} onChange={(event) => setFrom(event.target.value)} />
            <DateField id="date-to" label={t("To")} pickerLabel={t("Choose end date")} value={to} min={oldest} max={newest} onChange={(event) => setTo(event.target.value)} />
          </div>
          <div className="mt-3 flex justify-between">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                onChange(null);
                setOpen(false);
              }}
            >
              {t("All dates")}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!normalizedRange({ from, to })}
              onClick={() => {
                onChange(normalizedRange({ from, to }));
                setOpen(false);
              }}
            >
              {t("Apply")}
            </Button>
          </div>
        </DropdownMenuContent>
      </DropdownMenu>
      {range ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 rounded-l-none rounded-r-full border-primary bg-card px-2 text-primary"
          aria-label={t("Clear date filter")}
          onClick={() => onChange(null)}
        >
          <X />
        </Button>
      ) : null}
    </div>
  );
}
