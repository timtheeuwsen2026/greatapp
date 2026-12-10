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
  formatSlotPriceWithUnit,
  formatSlotTime,
  formatSpotsLeft,
  slotIsFree,
  slotOpenToCollab,
  slotRequestMessage,
  type OpenSlot,
  type SlotDate,
  type SlotTimeSpots,
} from "@shared/venueOpenSlots";
import { primaryButton, secondaryButton } from "./ProfileBits";
import { loginHref, useOpenDealRoom } from "./partnerActions";

type TimesAnswer = { slotId: string; days: Array<{ day: string; times: SlotTimeSpots[] }> };
type Booked = { id: string; day: string; startTime: string; endTime: string; people: number; already?: boolean };

/**
 * Book a spot on a venue's open slot, like ClassPass (La Huella, 10 Dec):
 * pick a day on the calendar, then one time; each time says how many spots
 * are left, and a full time can't be picked.
 *
 * A free slot holds the spot at once: a booking with a confirmation that
 * shows in Plan. A paid or pay what you want slot still sends the venue a
 * request in a chat with the day and time, until card payment for slots is
 * built. Someone who wants the space for their own event asks in a chat too.
 */
export function SlotBookSheet({
  open,
  onOpenChange,
  venue,
  dates,
  initialKey,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  venue: { id: string; name: string; createdBy: string };
  dates: SlotDate[];
  initialKey?: string | null;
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

  const { data: timesData, isLoading: timesLoading } = useQuery<TimesAnswer>({
    queryKey: ["/api/venue-open-slots", slot?.id, "times"],
    enabled: open && !!slot?.id,
  });
  const days = Array.isArray(timesData?.days) ? timesData!.days : [];
  const openDays = days.filter((entry) => entry.times.some((time) => !time.full));
  const openDaySet = new Set(openDays.map((entry) => entry.day));

  // The asked-for day when it can be booked, else the first day that can.
  useEffect(() => {
    if (!days.length) return;
    if (!day || !openDaySet.has(day)) setDay(openDays[0]?.day ?? days[0].day);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timesData]);

  const dayTimes = days.find((entry) => entry.day === day)?.times ?? [];
  const time = dayTimes.find((entry) => entry.start === start && !entry.full) ?? null;

  // One time on the day: picked for the person.
  useEffect(() => {
    const openTimes = dayTimes.filter((entry) => !entry.full);
    if (openTimes.length === 1 && dayTimes.length === 1) setStart(openTimes[0].start);
    else if (!openTimes.some((entry) => entry.start === start)) setStart("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [day, timesData]);

  const max = Math.max(1, free && time ? time.left : Number(slot?.spots) || 1);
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
                <p className="mt-0.5 text-gray-600 dark:text-gray-400">{formatSlotTime(slot)} · {formatSlotPriceWithUnit(slot)}</p>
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
                    const active = entry.start === start && !entry.full;
                    return (
                      <button
                        key={entry.start}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        disabled={entry.full}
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
                          {free ? formatSpotsLeft(entry.left) : `to ${entry.end}`}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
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
              <p className="text-xs text-gray-500">{free && time ? `Up to ${max} at this time.` : `Up to ${max} on this slot.`}</p>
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
                <p className="text-xs text-gray-500">You pay add-ons at {venue.name}.</p>
              </div>
            )}

            <div className="space-y-2">
              <Label htmlFor="slot-note">Anything the venue should know (optional)</Label>
              <Textarea id="slot-note" rows={2} value={note} onChange={(event) => setNote(event.target.value)} />
            </div>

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

            {slot && slotOpenToCollab(slot) && (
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
