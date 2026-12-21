import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Calendar } from "@/components/ui/calendar";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { dateToDay, dayToDate } from "@/components/CreateFlow/DayPickerField";
import { useAuth } from "@/hooks/useAuth";
import { apiRequest, queryClient, readableError } from "@/lib/queryClient";
import {
  formatSlotDay,
  formatSlotPrice,
  formatSlotTime,
  formatSpotsLeft,
  slotCutoffLine,
  slotHoldLine,
  slotIsFree,
  slotMinimum,
  slotMinScope,
  slotOpensLine,
  slotOpenToCollab,
  slotPaysOnline,
  slotRequestMessage,
  slotTicketType,
  slotUnitPrice,
  type OpenSlot,
  type SlotDate,
  type SlotTimeSpots,
} from "@shared/venueOpenSlots";
import { formatInZone } from "@shared/eventTime";
import { slotPriceView } from "@shared/slotCards";
import { SlotPrice } from "@/components/events/SlotPrice";
import { primaryButton, secondaryButton } from "./ProfileBits";
import { loginHref, useOpenDealRoom } from "./partnerActions";

/** A time as GET /api/venue-open-slots/:id/times sends it, with its minimum. */
type SheetTime = SlotTimeSpots & {
  minimum?: number | null;
  inSoFar?: number | null;
  deadline?: string | null;
  /** A paid time with a minimum opens for booking later (its card is held until the deadline). */
  opensAt?: string | null;
  /** The deadline passed without the minimum: it does not go ahead. */
  closed?: boolean;
};
/** A changed date (point 122.2) says so, with its own price. */
type TimesAnswer = { slotId: string; days: Array<{ day: string; changed?: boolean; pricePerPerson?: number | null; times: SheetTime[] }> };

/** Can this time be picked now? */
function pickable(time: SheetTime): boolean {
  return !time.full && !time.opensAt && !time.closed;
}

/** What a time button says under its start. */
function timeNote(time: SheetTime): string {
  if (time.closed) return "Off";
  if (time.opensAt) return `Opens ${formatInZone(time.opensAt, undefined, { year: false, weekday: false, time: false })}`;
  return formatSpotsLeft(time.left);
}
type Booked = { id: string; day: string; startTime: string; endTime: string; people: number; already?: boolean };

/**
 * Book a spot on a venue's open slot, like ClassPass (La Huella, 10 Dec):
 * pick a day on the calendar, then one time; each time says how many spots
 * are left, and a full time can't be picked.
 *
 * A free slot holds the spot at once: a booking with a confirmation that
 * shows in Plan. A paid or pay what you want time is a real booking (Tim,
 * 11 Dec): Pay to book opens the checkout of the time's event. With a minimum
 * group the card is only held until enough people are in (board SW3b: "pay
 * when the slot goes ahead"). Only a price in words or per slot still sends
 * the venue a request in a chat. An organiser who wants the space for their
 * own event asks in a chat too; that link shows only "As organiser".
 */
export function SlotBookSheet({
  open,
  onOpenChange,
  venue,
  dates,
  initialKey,
  asOrganiser = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  venue: { id: string; name: string; createdBy: string };
  dates: SlotDate[];
  initialKey?: string | null;
  /** B2B mode: offer "Want the space for your own event?". */
  asOrganiser?: boolean;
}) {
  const { user, isAuthenticated } = useAuth();
  const { open: openRoom, pending: roomPending } = useOpenDealRoom();

  // The slots in the sheet, each once, in the order of their next day.
  const slots = useMemo(() => {
    const seen = new Map<string, OpenSlot>();
    for (const entry of dates) if (!seen.has(entry.slot.id)) seen.set(entry.slot.id, entry.slot);
    return Array.from(seen.values());
  }, [dates]);

  const [initialSlot, initialDay] = String(initialKey || "").split("|");
  const [slotId, setSlotId] = useState<string>(initialSlot || slots[0]?.id || "");
  const [day, setDay] = useState<string>(initialDay || "");
  const [start, setStart] = useState<string>("");
  const [people, setPeople] = useState("1");
  const [note, setNote] = useState("");
  const [addonIds, setAddonIds] = useState<string[]>([]);
  const [booked, setBooked] = useState<Booked | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const [slotPart, dayPart] = String(initialKey || "").split("|");
    setSlotId(slotPart || slots[0]?.id || "");
    setDay(dayPart || "");
    setStart("");
    setPeople("1");
    setAddonIds([]);
    setBooked(null);
    setProblem(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialKey]);

  const slot = slots.find((entry) => entry.id === slotId) ?? slots[0];
  const free = slot ? slotIsFree(slot) : false;
  const paysOnline = slot ? slotPaysOnline(slot) : false;
  const minimum = slot ? slotMinimum(slot) : null;
  const perDay = slot ? slotMinScope(slot) === "day" : false;

  const { data: timesData, isLoading: timesLoading } = useQuery<TimesAnswer>({
    queryKey: ["/api/venue-open-slots", slot?.id, "times"],
    enabled: open && !!slot?.id,
  });
  const days = Array.isArray(timesData?.days) ? timesData!.days : [];
  const openDays = days.filter((entry) => entry.times.some(pickable));
  const openDaySet = new Set(openDays.map((entry) => entry.day));

  // The asked-for day when it can be booked, else the first day that can.
  useEffect(() => {
    if (!days.length) return;
    if (!day || !openDaySet.has(day)) setDay(openDays[0]?.day ?? days[0].day);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timesData]);

  const dayEntry = days.find((entry) => entry.day === day) ?? null;
  const dayTimes = dayEntry?.times ?? [];
  // The picked day as it is: a date the venue changed has its own price.
  const daySlot = slot && dayEntry?.changed && dayEntry.pricePerPerson !== undefined
    ? { ...slot, pricePerPerson: dayEntry.pricePerPerson }
    : slot;
  const time = dayTimes.find((entry) => entry.start === start && pickable(entry)) ?? null;

  // One time on the day: picked for the person.
  useEffect(() => {
    const openTimes = dayTimes.filter(pickable);
    if (openTimes.length === 1 && dayTimes.length === 1) setStart(openTimes[0].start);
    else if (!openTimes.some((entry) => entry.start === start)) setStart("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [day, timesData]);

  const max = Math.max(1, time ? time.left : Number(slot?.spots) || 1);
  const count = Math.min(max, Math.max(1, Math.floor(Number(people) || 1)));
  const addons = Array.isArray(slot?.addons) ? slot!.addons! : [];

  const book = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/venue-open-slots/${slot!.id}/book`, {
        day,
        startTime: time!.start,
        people: count,
        note: note.trim() || null,
        addonIds,
      });
      return (await res.json()) as Booked;
    },
    onSuccess: (result) => {
      setBooked(result);
      setProblem(null);
      queryClient.invalidateQueries({ queryKey: ["/api/venue-open-slots"] });
      queryClient.invalidateQueries({ queryKey: ["/api/slot-bookings/mine"] });
    },
    onError: (error) => {
      setProblem(readableError(error, "Could not book that time"));
      // Someone may just have taken the last spot: show the times as they are now.
      queryClient.invalidateQueries({ queryKey: ["/api/venue-open-slots", slot?.id, "times"] });
    },
  });

  const onBook = () => {
    if (!slot || !day || !time) return;
    if (!isAuthenticated) {
      window.location.assign(loginHref());
      return;
    }
    if (user?.id && user.id === venue.createdBy) {
      setProblem("This is your own slot.");
      return;
    }
    book.mutate();
  };

  // A paid time: its event's checkout takes the payment, or holds the card.
  const checkout = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/venue-open-slots/${slot!.id}/checkout`, {
        day,
        startTime: time!.start,
        people: count,
        addonIds,
      });
      return (await res.json()) as { checkoutUrl: string };
    },
    onSuccess: (result) => window.location.assign(result.checkoutUrl),
    onError: (error) => {
      setProblem(readableError(error, "Could not start the booking"));
      queryClient.invalidateQueries({ queryKey: ["/api/venue-open-slots", slot?.id, "times"] });
    },
  });

  const onPay = () => {
    if (!slot || !day || !time) return;
    if (!isAuthenticated) {
      window.location.assign(loginHref());
      return;
    }
    if (user?.id && user.id === venue.createdBy) {
      setProblem("This is your own slot.");
      return;
    }
    checkout.mutate();
  };

  // The minimum of the picked time (or of the day), in words.
  const firstTime = dayTimes.find((entry) => entry.minimum) ?? null;
  const shown = time ?? (perDay ? firstTime : null);
  const minimumLine = minimum && shown && shown.minimum
    ? shown.inSoFar != null && shown.inSoFar >= shown.minimum
      ? `Going ahead: ${shown.inSoFar} people are in.`
      : `Needs ${shown.minimum} people${perDay ? " across the day" : ""} to go ahead · ${shown.inSoFar ?? 0} in so far.`
    : null;
  const unitPrice = daySlot ? slotUnitPrice(daySlot) : 0;
  const pwyw = slot ? slotTicketType(slot) === "pwyw" : false;
  const payLabel = !time
    ? "Pick a time"
    : minimum && !(time.inSoFar != null && time.minimum != null && time.inSoFar >= time.minimum)
      ? `Reserve ${time.start}`
      : pwyw
        ? `Book ${time.start}`
        : `Pay ${formatSlotPrice(unitPrice * count, slot?.currency)} to book`;

  const sendRequest = async () => {
    if (!slot || !day) return;
    const chosen = addons.filter((entry) => addonIds.includes(entry.id));
    const extra = chosen.length ? `Add-ons: ${chosen.map((entry) => entry.name).join(", ")}.` : "";
    const sent = await openRoom({
      subjectType: "open_event",
      subjectId: slot.id,
      counterpartId: venue.createdBy,
      title: `${slot.title} at ${venue.name}`,
      venueId: venue.id,
      message: slotRequestMessage(slot, day, count, [extra, note].filter(Boolean).join("\n"), time),
    });
    if (sent) onOpenChange(false);
  };

  // An organiser who wants the space for their own event talks to the venue first.
  const askForOwnEvent = async () => {
    if (!slot) return;
    const sent = await openRoom({
      subjectType: "open_event",
      subjectId: slot.id,
      counterpartId: venue.createdBy,
      title: `${slot.title} at ${venue.name}`,
      venueId: venue.id,
      message: `I'd like to use "${slot.title.trim()}"${day ? ` on ${formatSlotDay(day)}` : ""} for my own event. Can we talk about it?`,
    });
    if (sent) onOpenChange(false);
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" className="max-h-[92vh] overflow-y-auto rounded-t-3xl sm:mx-auto sm:max-w-lg" data-testid="slot-book-sheet">
        <SheetHeader className="text-left">
          <SheetTitle>{booked ? "You're booked" : "Book a spot"}</SheetTitle>
          <SheetDescription>
            {booked
              ? `${venue.name} has your spot.`
              : free
                ? `${venue.name} · pick a day and a time. Your spot is held right away.`
                : paysOnline
                  ? minimum
                    ? `${venue.name} · pick a day and a time. Nothing is charged until the minimum is reached.`
                    : `${venue.name} · pick a day and a time, then pay to book.`
                  : `${venue.name} gets your request and confirms it in a chat. Nothing is charged now.`}
          </SheetDescription>
        </SheetHeader>

        {booked && slot ? (
          <div className="mt-4 space-y-4" data-testid="slot-booked">
            <div className="rounded-2xl border bg-emerald-50 p-4 text-sm dark:bg-emerald-950/40">
              <p className="font-bold text-gray-950 dark:text-white">{slot.title}</p>
              <p className="mt-1 text-gray-700 dark:text-gray-300">
                {formatSlotDay(booked.day)} · {booked.startTime} to {booked.endTime} · {booked.people} {booked.people === 1 ? "person" : "people"}
              </p>
              <p className="mt-1 text-gray-700 dark:text-gray-300">
                {booked.already ? "You had already booked this time." : "It's in your Plan. You can cancel it there."}
              </p>
            </div>
            <div className="flex gap-2">
              <Link href="/plan" className={`${primaryButton} flex-1`} data-testid="slot-booked-plan">See Plan</Link>
              <button type="button" className={`${secondaryButton} flex-1`} onClick={() => onOpenChange(false)}>Done</button>
            </div>
          </div>
        ) : (
          <div className="mt-4 space-y-4">
            {slots.length > 1 && (
              <div className="space-y-2">
                <Label>What</Label>
                <div className="flex flex-wrap gap-2">
                  {slots.map((entry) => (
                    <button
                      key={entry.id}
                      type="button"
                      aria-pressed={entry.id === slot?.id}
                      onClick={() => {
                        setSlotId(entry.id);
                        setDay("");
                        setStart("");
                        setAddonIds([]);
                        setProblem(null);
                      }}
                      className={`rounded-full border px-3 py-1.5 text-sm ${entry.id === slot?.id ? "border-primary bg-primary/10 font-semibold" : "bg-white dark:bg-gray-900"}`}
                      data-testid={`slot-choice-${entry.id}`}
                    >
                      {entry.title}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {slot && (
              <div className="rounded-2xl border p-3 text-sm">
                <p className="font-bold text-gray-950 dark:text-white">{slot.title}</p>
                {slot.description && <p className="mt-0.5 text-gray-700 dark:text-gray-300">{slot.description}</p>}
                <p className="mt-0.5 text-gray-600 dark:text-gray-400">
                  {formatSlotTime(dayTimes.length === 1 ? { startTime: dayTimes[0].start, endTime: dayTimes[0].end } : slot)} · <SlotPrice price={slotPriceView(daySlot ?? slot)} testId="slot-book-price" />
                </p>
                {slotCutoffLine(slot) && (
                  <p className="mt-0.5 text-xs text-gray-500" data-testid="slot-cutoff-line">{slotCutoffLine(slot)}.</p>
                )}
              </div>
            )}

            <div className="space-y-2">
              <Label>Day</Label>
              {timesLoading ? (
                <p className="text-sm text-gray-500">Loading the days…</p>
              ) : openDays.length === 0 ? (
                <p className="text-sm text-gray-500" data-testid="slot-no-days">No open times in the coming weeks.</p>
              ) : (
                <div className="flex justify-center rounded-2xl border">
                  <Calendar
                    mode="single"
                    weekStartsOn={1}
                    selected={dayToDate(day)}
                    defaultMonth={dayToDate(day) ?? dayToDate(openDays[0].day)}
                    onSelect={(date) => {
                      if (!date) return;
                      setDay(dateToDay(date));
                      setProblem(null);
                    }}
                    disabled={(date) => !openDaySet.has(dateToDay(date))}
                    data-testid="slot-calendar"
                  />
                </div>
              )}
            </div>

            {day && dayTimes.length > 0 && (
              <div className="space-y-2">
                <Label>Time on {formatSlotDay(day)}</Label>
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-4" role="radiogroup" aria-label="Time">
                  {dayTimes.map((entry) => {
                    const active = entry.start === start && pickable(entry);
                    return (
                      <button
                        key={entry.start}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        disabled={!pickable(entry)}
                        onClick={() => {
                          setStart(entry.start);
                          setProblem(null);
                        }}
                        className={`rounded-xl border px-2 py-2 text-center text-sm disabled:cursor-not-allowed disabled:bg-gray-100 disabled:text-gray-400 dark:disabled:bg-gray-800 ${
                          active ? "border-primary bg-primary/10" : "bg-white dark:bg-gray-900"
                        }`}
                        data-testid={`slot-time-${entry.start}`}
                      >
                        <b className="block">{entry.start}</b>
                        <span className="block text-xs text-gray-500">
                          {timeNote(entry)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {time?.opensAt && <p className="text-xs text-gray-500">{slotOpensLine(time.opensAt)}.</p>}
            {minimumLine && (
              <p className="rounded-xl bg-[#EEEBFF] px-3 py-2 text-sm text-[#4326E6]" data-testid="slot-minimum-line">{minimumLine}</p>
            )}

            <div className="space-y-2">
              <Label htmlFor="slot-people">People</Label>
              <Input
                id="slot-people"
                type="number"
                inputMode="numeric"
                min={1}
                max={max}
                value={people}
                onChange={(event) => setPeople(event.target.value)}
                data-testid="input-slot-people"
              />
              <p className="text-xs text-gray-500">{time ? `Up to ${max} at this time.` : `Up to ${max} on this slot.`}</p>
            </div>

            {addons.length > 0 && (
              <div className="space-y-2" data-testid="slot-book-addons">
                <Label>Add-ons (optional)</Label>
                {addons.map((entry) => {
                  const checked = addonIds.includes(entry.id);
                  return (
                    <label key={entry.id} className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => setAddonIds((current) => checked ? current.filter((id) => id !== entry.id) : [...current, entry.id])}
                        className="h-4 w-4 accent-[#4326E6]"
                        data-testid={`slot-book-addon-${entry.id}`}
                      />
                      <span>{entry.name}</span>
                      <span className="text-gray-500">{formatSlotPrice(entry.price, entry.currency)}</span>
                    </label>
                  );
                })}
                <p className="text-xs text-gray-500">{paysOnline ? "Added to your payment." : `You pay add-ons at ${venue.name}.`}</p>
              </div>
            )}

            {!paysOnline && (
              <div className="space-y-2">
                <Label htmlFor="slot-note">Anything the venue should know (optional)</Label>
                <Textarea id="slot-note" rows={2} value={note} onChange={(event) => setNote(event.target.value)} />
              </div>
            )}

            {problem && <p className="text-sm text-red-600" role="alert">{problem}</p>}

            {free ? (
              <button
                type="button"
                className={`${primaryButton} w-full`}
                onClick={onBook}
                disabled={!time || book.isPending}
                data-testid="button-book-slot-time"
              >
                {book.isPending ? "Booking…" : time ? `Book ${time.start}` : "Pick a time"}
              </button>
            ) : paysOnline ? (
              <>
                <button
                  type="button"
                  className={`${primaryButton} w-full`}
                  onClick={onPay}
                  disabled={!time || checkout.isPending}
                  data-testid="button-pay-slot-time"
                >
                  {checkout.isPending ? "Opening checkout…" : payLabel}
                </button>
                {minimum ? (
                  <p className="text-xs text-gray-500" data-testid="slot-how-it-works">
                    {slotHoldLine(minimum, (time ?? shown)?.deadline ?? null)} {venue.name} is responsible for the slot.
                  </p>
                ) : (
                  <p className="text-xs text-gray-500">You pay at checkout. {venue.name} is responsible for the slot.</p>
                )}
              </>
            ) : (
              <button
                type="button"
                className={`${primaryButton} w-full`}
                onClick={sendRequest}
                disabled={!slot || !day || (dayTimes.length > 1 && !time) || roomPending}
                data-testid="button-send-slot-request"
              >
                {roomPending ? "Sending…" : "Send booking request"}
              </button>
            )}

            {slot && asOrganiser && slotOpenToCollab(slot) && (
              <button
                type="button"
                onClick={askForOwnEvent}
                disabled={roomPending}
                className="w-full text-center text-sm font-semibold text-primary hover:underline"
                data-testid="button-slot-own-event"
              >
                Want the space for your own event? Ask {venue.name}
              </button>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
