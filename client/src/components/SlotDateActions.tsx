import { useEffect, useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest, readableError } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  formatSlotDay,
  localClock,
  slotDatesBetween,
  slotIsSingleDate,
  slotTicketType,
  slotTimes,
  type OpenSlot,
} from "@shared/venueOpenSlots";

/**
 * The actions of one date of a slot, in the Schedule (point 122.2). It shows
 * when the venue taps a block: the date, whether it was changed or cancelled,
 * and what can be done to that date only.
 *
 *   - Edit this date: its own start and end, spots or Great price; the rest
 *     of the weekly series stays as it is. Back to the series undoes it.
 *
 * One panel per date: a heading line with the date, its time, whether it
 * differs from the series and how many are booked, then the actions in one
 * row. Other per-date actions come in as `children` and sit in that row next
 * to Edit this date (Cancel this date with its refunds, SlotDateCancel).
 */

type DateSlot = OpenSlot & { booked?: Record<string, number> | null };

/** People booked on one day of a slot. */
function bookedOn(slot: DateSlot, day: string): number {
  return Object.entries(slot.booked || {})
    .filter(([key]) => key.startsWith(`${day}|`))
    .reduce((total, [, people]) => total + (Number(people) || 0), 0);
}

type DateForm = { from: string; to: string; spots: string; price: string };

export function SlotDateActions({
  slot,
  day,
  today,
  onChanged,
  children,
}: {
  /** The slot as saved (the series), with dateExceptions and booked. */
  slot: DateSlot;
  day: string;
  today: string;
  onChanged?: () => void;
  /** More actions on this date, in the same row (Cancel this date). */
  children?: ReactNode;
}) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [entry] = slotDatesBetween(slot, day, day, { today, includeCancelled: true });
  const date = entry?.slot ?? slot;
  const [form, setForm] = useState<DateForm>(() => formOf(date));
  // The price is the series' own for a free slot or a price in words.
  const priced = slotTicketType(slot) !== "free" && slot.priceUnit !== "different";

  // Another block tapped: start again from that date.
  useEffect(() => {
    setOpen(false);
    setProblem(null);
    setForm(formOf(date));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slot.id, day, date.startTime, date.endTime, date.spots, date.pricePerPerson]);

  const done = (title: string) => {
    queryClient.invalidateQueries({ queryKey: ["/api/venue-open-slots/mine"] });
    queryClient.invalidateQueries({ queryKey: ["/api/venue-open-slots"] });
    // The date's own answer (its guests and the Cancel this date dialog) has
    // the time in it too, so it would keep the old one until a reload.
    queryClient.invalidateQueries({ queryKey: [`/api/venue-open-slots/${slot.id}/dates/${day}`] });
    onChanged?.();
    setOpen(false);
    setProblem(null);
    toast({ title });
  };

  const save = useMutation({
    mutationFn: async () => (await apiRequest("PUT", `/api/venue-open-slots/${slot.id}/dates/${day}`, {
      startTime: form.from,
      endTime: form.to,
      spots: form.spots,
      ...(priced ? { pricePerPerson: form.price === "" ? null : form.price } : {}),
    })).json(),
    onSuccess: (result: { status?: string }) => done(result?.status === "changed" ? "Date saved" : "Date is like the series again"),
    onError: (error) => setProblem(readableError(error, "Could not save this date")),
  });

  const reset = useMutation({
    mutationFn: async () => (await apiRequest("POST", `/api/venue-open-slots/${slot.id}/dates/${day}/reset`)).json(),
    onSuccess: () => done("Date is like the series again"),
    onError: (error) => setProblem(readableError(error, "Could not change this date")),
  });

  // A date outside the series (people booked before it changed): the other
  // actions still have their panel.
  if (!entry) {
    if (!children) return null;
    return (
      <div className="space-y-2 rounded-xl border border-[#E4E0F5] px-3 py-2 text-xs" data-testid="slot-date-actions">
        <p className="text-gray-700"><b>{formatSlotDay(day)}</b></p>
        <div className="flex flex-wrap items-start gap-2" data-testid="slot-date-buttons">{children}</div>
      </div>
    );
  }

  const series = !slotIsSingleDate(slot);
  const started = day < today || (day === today && date.startTime <= localClock());
  const cancelled = entry.status === "cancelled";
  const canEdit = series && !cancelled && !started && slot.status !== "withdrawn";
  const booked = bookedOn(slot, day);
  const status = cancelled
    ? "Cancelled"
    : entry.status === "changed"
      ? "Changed for this date only"
      : series ? "As the weekly series" : null;

  return (
    <div className="space-y-2 rounded-xl border border-[#E4E0F5] px-3 py-2 text-xs" data-testid="slot-date-actions" data-date-status={entry.status}>
      <p className="text-gray-700">
        <b>{formatSlotDay(day)}</b> · {date.startTime} to {date.endTime}
        {status && <span className={`ml-1 ${cancelled ? "font-bold text-red-600" : "text-gray-500"}`} data-testid="slot-date-status">· {status}</span>}
        {booked > 0
          ? <span className="ml-1 text-gray-500" data-testid="slot-date-booked">· {booked} booked</span>
          : !cancelled && <span className="ml-1 text-gray-500" data-testid="slot-date-booked">· nobody booked yet</span>}
      </p>

      <div className="flex flex-wrap items-start gap-2" data-testid="slot-date-buttons">
        {canEdit && !open && (
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="rounded-full border border-gray-300 bg-white px-3 py-1 font-extrabold text-[#4326E6]"
            data-testid="slot-date-edit"
          >
            Edit this date
          </button>
        )}
        {/* The other actions on this date: Cancel this date, with who is booked. */}
        {children}
      </div>

      {open && (
        <div className="space-y-2 rounded-lg bg-[#F8F7FC] p-2" data-testid="slot-date-form">
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <Label htmlFor="slot-date-from">From</Label>
              <Input id="slot-date-from" type="time" step={900} value={form.from}
                onChange={(event) => setForm((current) => ({ ...current, from: event.target.value }))} data-testid="slot-date-from" />
            </div>
            <div className="space-y-1">
              <Label htmlFor="slot-date-to">To</Label>
              <Input id="slot-date-to" type="time" step={900} value={form.to}
                onChange={(event) => setForm((current) => ({ ...current, to: event.target.value }))} data-testid="slot-date-to" />
            </div>
            <div className="space-y-1">
              <Label htmlFor="slot-date-spots">{slotTimes(slot).length > 1 ? "Spots per time" : "Spots"}</Label>
              <Input id="slot-date-spots" type="number" min={Math.max(1, booked)} value={form.spots}
                onChange={(event) => setForm((current) => ({ ...current, spots: event.target.value }))} data-testid="slot-date-spots" />
            </div>
            {priced && (
              <div className="space-y-1">
                <Label htmlFor="slot-date-price">Great price</Label>
                <div className="flex h-10 items-center rounded-md border border-input bg-white px-2 dark:bg-gray-900">
                  <span className="text-sm text-gray-500">€</span>
                  <input id="slot-date-price" type="number" min={0} step="0.5" value={form.price}
                    onChange={(event) => setForm((current) => ({ ...current, price: event.target.value }))}
                    className="w-full bg-transparent pl-1 text-sm outline-none" data-testid="slot-date-price" />
                </div>
              </div>
            )}
          </div>
          <p className="leading-relaxed text-gray-500">
            Only {formatSlotDay(day)} changes; the other weeks stay as they are.
            {booked > 0 && " People who booked keep what they paid, and are told when the time changes."}
          </p>
          {problem && <p className="text-red-600" role="alert" data-testid="slot-date-problem">{problem}</p>}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={save.isPending}
              onClick={() => {
                setProblem(null);
                save.mutate();
              }}
              className="h-8 rounded-full bg-primary px-3 font-extrabold text-white disabled:opacity-50"
              data-testid="slot-date-save"
            >
              Save this date
            </button>
            {entry.status === "changed" && (
              <button
                type="button"
                disabled={reset.isPending}
                onClick={() => {
                  setProblem(null);
                  reset.mutate();
                }}
                className="h-8 rounded-full border border-gray-300 bg-white px-3 font-extrabold disabled:opacity-50"
                data-testid="slot-date-reset"
              >
                Back to the series
              </button>
            )}
            <button type="button" onClick={() => setOpen(false)} className="h-8 px-2 font-semibold text-gray-600">
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function formOf(date: Pick<OpenSlot, "startTime" | "endTime" | "spots" | "pricePerPerson">): DateForm {
  return {
    from: date.startTime,
    to: date.endTime,
    spots: String(date.spots ?? ""),
    price: date.pricePerPerson == null || Number(date.pricePerPerson) === 0 ? "" : String(Number(date.pricePerPerson)),
  };
}
