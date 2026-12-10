import { useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, ImageIcon, Plus } from "lucide-react";
import { apiRequest, readableError } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { VenueIcalSync } from "@/components/VenueIcalSync";
import { VenueUsualTerms } from "@/components/VenueUsualTerms";
import type { VenueEventSales } from "@shared/venueSales";
import {
  SLOT_PRICE_UNITS,
  SLOT_REPEAT_OPTIONS,
  addDays,
  clockMinutes,
  formatRepeat,
  formatSlotDay,
  formatSlotDays,
  formatSlotPriceWithUnit,
  formatWeekRange,
  localToday,
  minutesClock,
  nextOccurrences,
  openSlotInputSchema,
  slotExpiresOn,
  slotIsExpired,
  slotIsSingleDate,
  slotLastUpdated,
  slotsInWeek,
  weekStart,
  weekdayOf,
  type OpenSlot,
} from "@shared/venueOpenSlots";

/**
 * Schedule (Tim, point 78; board D7). One week planner for the venue:
 *
 *   - drag on the grid to fill in a time, tap a block to edit it, drag a
 *     block to move it (a slot on one date only; a weekly slot is edited)
 *   - New slot: One slot, Several hours, or Full day blocked, with a name,
 *     date, from and to, spots and compensation (per hour, per person, per
 *     slot, or different in words), and the card it shows as with Book
 *   - Connect your calendar: the iCal import and export
 *   - All slots, events booked by organisers included
 *   - Your usual terms (Slot 6)
 *
 * An open slot is the event card with Book in Events (point 26: not a
 * separate object). A full day blocked is a blocked availability period.
 */

type VenueOption = { id: string; name: string; approved?: boolean | null; status?: string | null; coverImageUrl?: string | null };

/**
 * The venue picker (Tim, 10 Dec): Events only shows slots of approved venues,
 * and a slot saved on an owner's other, rejected venue showed only here. The
 * Schedule opens on an approved venue and says so when one is not approved.
 */
function venueStatusNote(venue: VenueOption | undefined): string | null {
  if (!venue || venue.approved) return null;
  if (venue.status === "rejected") return "not approved";
  if (venue.status === "draft") return "not sent for review";
  return "waiting for approval";
}
type MySlot = OpenSlot & { venueName?: string; venueSlug?: string };
type AvailabilityRow = {
  id: string;
  startDate: string;
  endDate: string;
  status: string;
  source: string;
  notes?: string | null;
  lastSyncedAt?: string | null;
};

type FormKind = "slot" | "hours" | "blocked";
type SlotForm = {
  editingId: string | null;
  kind: FormKind;
  title: string;
  date: string;
  from: string;
  to: string;
  spots: string;
  price: string;
  priceUnit: string;
  priceNote: string;
  repeatWeeks: number;
};

const START_HOUR = 7;
const END_HOUR = 23;
const HOUR_PX = 44;
const SNAP = 30;

const KIND_OPTIONS: Array<{ id: FormKind; label: string }> = [
  { id: "slot", label: "One slot" },
  { id: "hours", label: "Several hours" },
  { id: "blocked", label: "Full day blocked" },
];

const COLORS = {
  live: "bg-[#D8F0DF] text-[#1F7A4D]",
  full: "bg-[#EDEBF3] text-[#6B6890]",
  draft: "bg-[#FFF1D6] text-[#8A5A00]",
  fresh: "bg-[#EEEBFF] text-[#4326E6] border-2 border-dashed border-[#4326E6]",
  event: "bg-[#E3EEFF] text-[#1D4ED8]",
};

const STRIPES = { backgroundImage: "repeating-linear-gradient(45deg,#EDEBF3,#EDEBF3 6px,#F8F7FC 6px,#F8F7FC 12px)" };

function emptyForm(date: string): SlotForm {
  return {
    editingId: null,
    kind: "slot",
    title: "",
    date,
    from: "17:00",
    to: "19:00",
    spots: "10",
    price: "",
    priceUnit: "person",
    priceNote: "",
    repeatWeeks: 1,
  };
}

function snap(minutes: number): number {
  return Math.round(minutes / SNAP) * SNAP;
}

function topFor(clock: string): number {
  return ((clockMinutes(clock) - START_HOUR * 60) / 60) * HOUR_PX;
}

function heightFor(from: string, to: string): number {
  return Math.max(HOUR_PX / 2, ((clockMinutes(to) - clockMinutes(from)) / 60) * HOUR_PX);
}

/** A date-time from the server, as the reader's own day and clock. */
function localDayAndClock(value: string | null | undefined): { day: string; clock: string } | null {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return { day: localToday(date), clock: `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}` };
}

/** A blocked period covers whole calendar days, both ends included. */
function blockCovers(row: AvailabilityRow, day: string): boolean {
  return row.status === "blocked" && String(row.startDate).slice(0, 10) <= day && day <= String(row.endDate).slice(0, 10);
}

function slotStatusLabel(slot: MySlot): { label: string; className: string } {
  if (slot.status === "draft") return { label: "Draft", className: "bg-[#FFF1D6] text-[#8A5A00]" };
  if (slotIsExpired(slot)) return { label: "Expired", className: "bg-gray-100 text-gray-600" };
  return { label: "Live", className: "bg-[#D8F0DF] text-[#1F7A4D]" };
}

export function VenueSchedule({ venues }: { venues: VenueOption[] }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const today = localToday();
  const [venueId, setVenueId] = useState((venues.find((entry) => entry.approved) ?? venues[0])?.id || "");
  const [monday, setMonday] = useState(() => weekStart(today));
  // A phone opens on the list; the week grid is there one tap away.
  const [view, setView] = useState<"week" | "list">(() =>
    typeof window !== "undefined" && window.innerWidth < 640 ? "list" : "week");
  const [form, setForm] = useState<SlotForm>(() => emptyForm(today));
  const [selection, setSelection] = useState<{ day: string; from: string; to: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const daysRef = useRef<HTMLDivElement | null>(null);
  const formRef = useRef<HTMLDivElement | null>(null);
  // A finger scrolls the grid: on touch a tap opens a slot or edits a block,
  // and only a mouse or pen drags.
  const creating = useRef<{ day: string; start: number; touch: boolean; x: number; y: number } | null>(null);
  const moving = useRef<{ slot: MySlot; day: string; x: number; y: number; moved: boolean; touch: boolean } | null>(null);
  const [ghost, setGhost] = useState<{ key: string; day: string; from: string; to: string } | null>(null);

  const venue = venues.find((entry) => entry.id === venueId) ?? venues[0];
  const days = useMemo(() => Array.from({ length: 7 }, (_, index) => addDays(monday, index)), [monday]);

  // Each list is checked: an error answer is an object, and .filter on it
  // would take the whole dashboard down (see VenueDashboardAvailability.test).
  const { data: mineData } = useQuery<MySlot[]>({ queryKey: ["/api/venue-open-slots/mine"] });
  const slots = (Array.isArray(mineData) ? mineData : []).filter((slot) => slot.venueId === venueId);
  const { data: availabilityData } = useQuery<AvailabilityRow[]>({
    queryKey: ["/api/venues", venueId, "availability"],
    enabled: !!venueId,
  });
  const availability = Array.isArray(availabilityData) ? availabilityData : [];
  const { data: salesData } = useQuery<VenueEventSales[]>({ queryKey: ["/api/venue/sales"], retry: false });
  const sales = Array.isArray(salesData) ? salesData : [];
  const venueEvents = sales.filter((event) => event.timing !== "cancelled" && (venues.length === 1 || event.venueName === venue?.name));

  const blocks = slotsInWeek(slots, monday);
  const eventBlocks = venueEvents
    .map((event) => ({ event, at: localDayAndClock(event.startDate) }))
    .filter((entry): entry is { event: VenueEventSales; at: { day: string; clock: string } } => !!entry.at && days.includes(entry.at.day));

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/venue-open-slots/mine"] });
    queryClient.invalidateQueries({ queryKey: ["/api/venue-open-slots"] });
    queryClient.invalidateQueries({ queryKey: ["/api/venues", venueId, "availability"] });
  };

  const editing = form.editingId ? slots.find((slot) => slot.id === form.editingId) ?? null : null;
  const repeatingEdit = !!editing && !slotIsSingleDate(editing);

  const startNew = (day: string, from = form.from, to = form.to) => {
    setForm((current) => ({ ...emptyForm(day), kind: current.kind === "blocked" ? "slot" : current.kind, from, to }));
    setSelection({ day, from, to });
    setProblem(null);
  };

  const editSlot = (slot: MySlot, day: string) => {
    setForm({
      editingId: slot.id,
      kind: slot.kind === "hours" ? "hours" : "slot",
      title: slot.title,
      date: slotIsSingleDate(slot) ? slot.startsOn : day,
      from: slot.startTime,
      to: slot.endTime,
      spots: String(slot.spots ?? ""),
      price: slot.pricePerPerson == null || Number(slot.pricePerPerson) === 0 ? "" : String(Number(slot.pricePerPerson)),
      priceUnit: slot.priceUnit || "person",
      priceNote: slot.priceNote || "",
      repeatWeeks: Number(slot.repeatWeeks) || 1,
    });
    setSelection(null);
    setProblem(null);
    formRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  };

  /** The body for POST or PUT /api/venue-open-slots. */
  const slotPayload = (slot: SlotForm, status: "published" | "draft") => {
    const keepSeries = editing && !slotIsSingleDate(editing);
    return {
      venueId,
      title: slot.title,
      weekdays: keepSeries ? editing!.weekdays : [weekdayOf(slot.date)].filter(Boolean),
      startTime: slot.from,
      endTime: slot.to,
      spots: slot.spots,
      pricePerPerson: slot.priceUnit === "different" || slot.price === "" ? null : slot.price,
      priceUnit: slot.priceUnit,
      priceNote: slot.priceUnit === "different" ? slot.priceNote : null,
      startsOn: keepSeries ? editing!.startsOn : slot.date,
      repeatWeeks: slot.repeatWeeks,
      openTo: editing?.openTo ?? ["bookings", "group"],
      kind: slot.kind === "hours" ? "hours" : "slot",
      status,
    };
  };

  const save = useMutation({
    mutationFn: async (status: "published" | "draft") => {
      if (!repeatingEdit && form.date < today) throw new Error("Pick today or a later date");
      if (form.kind === "blocked") {
        const res = await apiRequest("POST", `/api/venues/${venueId}/availability`, {
          startDate: form.date,
          endDate: form.date,
          status: "blocked",
          notes: form.title.trim() || "Closed",
        });
        return res.json();
      }
      const payload = slotPayload(form, status);
      const parsed = openSlotInputSchema.safeParse(payload);
      if (!parsed.success) throw new Error(parsed.error.issues[0]?.message || "Check the slot details");
      const res = form.editingId
        ? await apiRequest("PUT", `/api/venue-open-slots/${form.editingId}`, payload)
        : await apiRequest("POST", "/api/venue-open-slots", payload);
      return res.json();
    },
    onSuccess: (_result, status) => {
      refresh();
      toast({
        title: form.kind === "blocked" ? "Day blocked" : status === "published" ? (form.editingId ? "Slot saved" : "Slot opened") : "Draft saved",
        description: form.kind === "blocked"
          ? "Nobody can book on that day."
          : status === "published" ? "It shows in Events and on your venue page with a Book button." : "Open it when you're ready.",
      });
      setForm(emptyForm(form.date));
      setSelection(null);
      setProblem(null);
    },
    onError: (error) => setProblem(readableError(error, "Could not save that")),
  });

  const move = useMutation({
    mutationFn: async ({ slot, day, from, to }: { slot: MySlot; day: string; from: string; to: string }) => {
      const res = await apiRequest("PUT", `/api/venue-open-slots/${slot.id}`, {
        venueId,
        title: slot.title,
        weekdays: [weekdayOf(day)],
        startTime: from,
        endTime: to,
        spots: slot.spots,
        pricePerPerson: slot.pricePerPerson == null ? null : Number(slot.pricePerPerson),
        priceUnit: slot.priceUnit || "person",
        priceNote: slot.priceNote || null,
        startsOn: day,
        repeatWeeks: 1,
        openTo: slot.openTo,
        kind: slot.kind || "slot",
        status: slot.status === "draft" ? "draft" : "published",
      });
      return res.json();
    },
    onSuccess: () => {
      refresh();
      toast({ title: "Slot moved" });
    },
    onError: (error) => toast({ title: "Could not move that slot", description: readableError(error), variant: "destructive" }),
    onSettled: () => setGhost(null),
  });

  const change = useMutation({
    mutationFn: async ({ id, action }: { id: string; action: "published" | "draft" | "withdrawn" | "confirm" }) =>
      action === "confirm"
        ? (await apiRequest("POST", `/api/venue-open-slots/${id}/confirm`)).json()
        : (await apiRequest("PATCH", `/api/venue-open-slots/${id}`, { status: action })).json(),
    onSuccess: (_result, { action }) => {
      refresh();
      if (action === "withdrawn") setForm(emptyForm(form.date));
      if (action === "confirm") toast({ title: "Thanks, the slot stays open" });
    },
    onError: (error) => toast({ title: "Could not change that slot", description: readableError(error), variant: "destructive" }),
  });

  const unblock = useMutation({
    mutationFn: async (id: string) => (await apiRequest("DELETE", `/api/venues/availability/${id}`)).json(),
    onSuccess: () => {
      refresh();
      toast({ title: "Day open again" });
    },
    onError: (error) => toast({ title: "Could not open that day", description: readableError(error), variant: "destructive" }),
  });

  // ── Pointer: drag on the grid to fill in a time; drag a block to move it ──

  const minutesAt = (event: ReactPointerEvent, element: HTMLElement) => {
    const rect = element.getBoundingClientRect();
    return START_HOUR * 60 + ((event.clientY - rect.top) / HOUR_PX) * 60;
  };

  const dayAt = (clientX: number): string | null => {
    const rect = daysRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const index = Math.floor(((clientX - rect.left) / rect.width) * 7);
    return index >= 0 && index < 7 ? days[index] : null;
  };

  const onColumnDown = (day: string) => (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || event.target !== event.currentTarget) return;
    const start = Math.max(START_HOUR * 60, Math.min(END_HOUR * 60 - 60, snap(minutesAt(event, event.currentTarget) - SNAP / 2)));
    const touch = event.pointerType === "touch";
    creating.current = { day, start, touch, x: event.clientX, y: event.clientY };
    if (touch) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setSelection({ day, from: minutesClock(start), to: minutesClock(start + 60) });
  };

  const onColumnMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = creating.current;
    if (!current || current.touch) return;
    const end = Math.max(current.start + SNAP, Math.min(END_HOUR * 60, snap(minutesAt(event, event.currentTarget))));
    setSelection({ day: current.day, from: minutesClock(current.start), to: minutesClock(end) });
  };

  const onColumnUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = creating.current;
    creating.current = null;
    if (!current) return;
    if (current.touch) {
      // A tap, not a scroll: one hour from where the finger was.
      if (Math.hypot(event.clientX - current.x, event.clientY - current.y) > 8) return;
      startNew(current.day, minutesClock(current.start), minutesClock(current.start + 60));
    } else if (selection) {
      startNew(selection.day, selection.from, selection.to);
    } else {
      return;
    }
    formRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  };

  const onBlockDown = (slot: MySlot, day: string) => (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    const touch = event.pointerType === "touch";
    moving.current = { slot, day, x: event.clientX, y: event.clientY, moved: false, touch };
    if (!touch) event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onBlockMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const current = moving.current;
    if (!current) return;
    if (current.touch) {
      if (Math.hypot(event.clientX - current.x, event.clientY - current.y) > 8) current.moved = true;
      return;
    }
    const dx = event.clientX - current.x;
    const dy = event.clientY - current.y;
    if (!current.moved && Math.hypot(dx, dy) < 6) return;
    current.moved = true;
    if (!slotIsSingleDate(current.slot)) return;
    const length = clockMinutes(current.slot.endTime) - clockMinutes(current.slot.startTime);
    const start = Math.max(START_HOUR * 60, Math.min(END_HOUR * 60 - length, snap(clockMinutes(current.slot.startTime) + (dy / HOUR_PX) * 60)));
    setGhost({
      key: `${current.slot.id}|${current.day}`,
      day: dayAt(event.clientX) ?? current.day,
      from: minutesClock(start),
      to: minutesClock(start + length),
    });
  };

  const onBlockUp = () => {
    const current = moving.current;
    moving.current = null;
    if (!current) return;
    if (!current.moved) {
      editSlot(current.slot, current.day);
      return;
    }
    // A finger that moved was scrolling the grid.
    if (current.touch) return;
    if (!slotIsSingleDate(current.slot)) {
      toast({ title: "This slot repeats every week", description: "Tap it to change its day or time." });
      return;
    }
    if (ghost && (ghost.day !== current.day || ghost.from !== current.slot.startTime)) {
      move.mutate({ slot: current.slot, day: ghost.day, from: ghost.from, to: ghost.to });
    } else {
      setGhost(null);
    }
  };

  // ── What the form shows as ────────────────────────────────────────────────

  const previewPrice = formatSlotPriceWithUnit({
    pricePerPerson: form.price === "" ? null : form.price,
    currency: "EUR",
    priceUnit: form.priceUnit,
    priceNote: form.priceNote,
  });
  const spotsCount = Number(form.spots) || 0;
  const hours = Array.from({ length: END_HOUR - START_HOUR }, (_, index) => START_HOUR + index);

  const listRows = [
    ...slots.filter((slot) => slot.status !== "withdrawn").map((slot) => {
      const next = nextOccurrences(slot, today, 1)[0] ?? slot.startsOn;
      return { key: slot.id, sort: `${next} ${slot.startTime}`, slot, event: null as VenueEventSales | null };
    }),
    ...venueEvents.map((event) => ({ key: event.experienceId, sort: event.startDate ?? "", slot: null as MySlot | null, event })),
  ].sort((a, b) => a.sort.localeCompare(b.sort));

  const weekList = days.map((day) => ({
    day,
    blocked: availability.filter((row) => blockCovers(row, day)),
    slots: blocks.filter((block) => block.day === day).sort((a, b) => a.slot.startTime.localeCompare(b.slot.startTime)),
    events: eventBlocks.filter((entry) => entry.at.day === day),
  }));

  return (
    <div className="space-y-5" data-testid="venue-schedule">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl">
          <p className="text-sm text-gray-600 dark:text-gray-400">
            Every moment you open is a card in the Events stack on Great, with a Book button. A session, class, gym or
            coworking slot, day pass or ticket is the same thing here: a time, spots and a price. You choose the title.
            Fill in the planner, see the card on the right, and open it.
          </p>
          {venueStatusNote(venue) && (
            <p className="mt-2 rounded-xl bg-[#FFF1D6] px-3 py-2 text-sm font-semibold text-[#8A5A00]" data-testid="schedule-venue-status">
              {venue?.name} is {venueStatusNote(venue)}. Its slots don't show in Events until it is approved.
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          {venues.length > 1 && (
            <select
              value={venueId}
              onChange={(event) => {
                setVenueId(event.target.value);
                setForm(emptyForm(form.date));
              }}
              className="h-9 rounded-full border border-gray-300 bg-white px-3 text-sm font-semibold dark:bg-gray-900"
              aria-label="Venue"
              data-testid="schedule-venue"
            >
              {venues.map((entry) => {
                const note = venueStatusNote(entry);
                return <option key={entry.id} value={entry.id}>{note ? `${entry.name} (${note})` : entry.name}</option>;
              })}
            </select>
          )}
          <button
            type="button"
            onClick={() => {
              startNew(form.date < today ? today : form.date);
              formRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
            }}
            className="inline-flex h-9 items-center gap-1 rounded-full bg-primary px-4 text-sm font-extrabold text-white"
            data-testid="schedule-open-slot"
          >
            <Plus className="h-4 w-4" /> Open a slot
          </button>
        </div>
      </div>

      <div className="flex flex-col gap-5 xl:flex-row">
        {/* ── The planner ── */}
        <div className="min-w-0 flex-[1.4] rounded-2xl border bg-white p-4 dark:bg-gray-900">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button type="button" aria-label="Previous week" onClick={() => setMonday(addDays(monday, -7))} className="flex h-8 w-8 items-center justify-center rounded-full border border-gray-300">
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="min-w-[8rem] text-center text-sm font-extrabold" data-testid="schedule-week">{formatWeekRange(monday)}</span>
              <button type="button" aria-label="Next week" onClick={() => setMonday(addDays(monday, 7))} className="flex h-8 w-8 items-center justify-center rounded-full border border-gray-300">
                <ChevronRight className="h-4 w-4" />
              </button>
              <button type="button" onClick={() => setMonday(weekStart(today))} className="h-8 rounded-full border border-gray-300 px-3 text-xs font-extrabold">Today</button>
            </div>
            <div className="flex gap-1 rounded-[10px] bg-[#EEEBFF] p-[3px]" role="tablist">
              {(["week", "list"] as const).map((entry) => (
                <button
                  key={entry}
                  type="button"
                  role="tab"
                  aria-selected={view === entry}
                  onClick={() => setView(entry)}
                  className={`rounded-lg px-3 py-1 text-xs font-extrabold ${view === entry ? "bg-white text-[#4326E6]" : "text-gray-600"}`}
                  data-testid={`schedule-view-${entry}`}
                >
                  {entry === "week" ? "Week" : "List"}
                </button>
              ))}
            </div>
          </div>

          {view === "week" ? (
            <>
              <p className="mb-2 text-xs text-gray-500">Drag on the grid to fill in time. Tap a block to edit it. Drag a block to move it.</p>
              <div className="overflow-x-auto">
                <div className="min-w-[620px]">
                  <div className="flex pl-12">
                    {days.map((day) => (
                      <div key={day} className={`flex-1 pb-1 text-center text-xs font-extrabold ${day === today ? "text-primary" : "text-gray-700"}`}>
                        {formatSlotDay(day).split(" ").slice(0, 2).join(" ")}
                      </div>
                    ))}
                  </div>
                  <div className="flex">
                    <div className="w-12 shrink-0">
                      {hours.map((hour) => (
                        <div key={hour} className="pr-1 text-right text-[10px] text-gray-400" style={{ height: HOUR_PX }}>
                          {hour}:00
                        </div>
                      ))}
                    </div>
                    <div ref={daysRef} className="relative flex flex-1 select-none" style={{ height: hours.length * HOUR_PX }}>
                      {days.map((day) => {
                        const blocked = availability.filter((row) => blockCovers(row, day));
                        // A day that has passed can't get a new slot.
                        const past = day < today;
                        return (
                          <div
                            key={day}
                            className={`relative flex-1 border-l border-[#F0EEF8] ${past ? "bg-gray-50/80" : "cursor-crosshair"}`}
                            style={{ backgroundImage: `repeating-linear-gradient(to bottom, transparent, transparent ${HOUR_PX - 1}px, #F0EEF8 ${HOUR_PX - 1}px, #F0EEF8 ${HOUR_PX}px)` }}
                            onPointerDown={blocked.length || past ? undefined : onColumnDown(day)}
                            onPointerMove={onColumnMove}
                            onPointerUp={onColumnUp}
                            data-testid={`schedule-day-${day}`}
                          >
                            {blocked.map((row) => (
                              <div
                                key={row.id}
                                className="absolute inset-x-0.5 inset-y-0.5 rounded-lg p-1.5 text-[11px] leading-tight text-[#6B6890]"
                                style={STRIPES}
                                data-testid="schedule-blocked"
                              >
                                <div className="font-extrabold">{row.source === "manual" ? (row.notes || "Closed") : "Busy"}</div>
                                <div className="font-semibold opacity-80">{row.source === "manual" ? "all day" : "from your calendar"}</div>
                                {row.source === "manual" && (
                                  <button
                                    type="button"
                                    onClick={() => unblock.mutate(row.id)}
                                    className="mt-1 rounded-full bg-white/80 px-2 py-0.5 text-[10px] font-extrabold text-[#4326E6]"
                                  >
                                    Open day
                                  </button>
                                )}
                              </div>
                            ))}
                            {blocks.filter((block) => block.day === day).map((block) => {
                              const isGhost = ghost?.key === block.key;
                              const color = block.slot.status === "draft" ? COLORS.draft : slotIsExpired(block.slot) ? COLORS.full : COLORS.live;
                              const selected = form.editingId === block.slot.id;
                              return (
                                <button
                                  key={block.key}
                                  type="button"
                                  onPointerDown={onBlockDown(block.slot, day)}
                                  onPointerMove={onBlockMove}
                                  onPointerUp={onBlockUp}
                                  className={`absolute inset-x-0.5 cursor-grab overflow-hidden rounded-lg px-1.5 py-1 text-left text-[11px] leading-tight ${color} ${selected ? "ring-2 ring-[#4326E6]" : ""} ${isGhost ? "opacity-40" : ""}`}
                                  style={{ top: topFor(block.slot.startTime), height: heightFor(block.slot.startTime, block.slot.endTime) }}
                                  data-testid="schedule-block"
                                >
                                  <div className="truncate font-extrabold">{block.slot.title}</div>
                                  <div className="truncate font-semibold opacity-85">
                                    {block.slot.startTime} · {block.slot.status === "draft" ? "draft" : `${block.slot.spots} spots`}
                                  </div>
                                </button>
                              );
                            })}
                            {eventBlocks.filter((entry) => entry.at.day === day).map(({ event, at }) => (
                              <div
                                key={event.experienceId}
                                className={`absolute inset-x-0.5 overflow-hidden rounded-lg px-1.5 py-1 text-[11px] leading-tight ${event.capacity && event.expected >= event.capacity ? COLORS.full : COLORS.event}`}
                                style={{ top: topFor(at.clock), height: HOUR_PX * 2 }}
                                title="Booked by an organiser"
                              >
                                <div className="truncate font-extrabold">{event.title}</div>
                                <div className="truncate font-semibold opacity-85">
                                  {at.clock} · {event.capacity ? `${event.expected}/${event.capacity}` : `${event.expected} going`}
                                </div>
                              </div>
                            ))}
                            {ghost && ghost.day === day && (
                              <div
                                className={`pointer-events-none absolute inset-x-0.5 rounded-lg ${COLORS.fresh}`}
                                style={{ top: topFor(ghost.from), height: heightFor(ghost.from, ghost.to) }}
                              />
                            )}
                            {selection && selection.day === day && !form.editingId && form.kind !== "blocked" && (
                              <div
                                className={`pointer-events-none absolute inset-x-0.5 overflow-hidden rounded-lg px-1.5 py-1 text-[11px] leading-tight ${COLORS.fresh}`}
                                style={{ top: topFor(selection.from), height: heightFor(selection.from, selection.to) }}
                                data-testid="schedule-new-block"
                              >
                                <div className="truncate font-extrabold">{form.title.trim() || "New slot"}</div>
                                <div className="truncate font-semibold">{selection.from} to {selection.to}</div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>
            </>
          ) : (
            <div className="space-y-3" data-testid="schedule-list">
              {weekList.map(({ day, blocked, slots: daySlots, events }) => (
                <div key={day}>
                  <p className={`text-xs font-extrabold ${day === today ? "text-primary" : "text-gray-700"}`}>{formatSlotDay(day)}</p>
                  {blocked.length === 0 && daySlots.length === 0 && events.length === 0 ? (
                    day < today ? (
                      <p className="mt-1 text-xs text-gray-300">Nothing</p>
                    ) : (
                      <button type="button" onClick={() => startNew(day)} className="mt-1 text-xs font-semibold text-gray-400 hover:text-primary">
                        Nothing yet · open a slot
                      </button>
                    )
                  ) : (
                    <div className="mt-1 space-y-1">
                      {blocked.map((row) => (
                        <div key={row.id} className="rounded-lg px-3 py-2 text-xs text-[#6B6890]" style={STRIPES}>
                          <span className="font-extrabold">{row.source === "manual" ? row.notes || "Closed" : "Busy"}</span> · all day
                        </div>
                      ))}
                      {daySlots.map((block) => (
                        <button
                          key={block.key}
                          type="button"
                          onClick={() => editSlot(block.slot, day)}
                          className={`flex w-full justify-between rounded-lg px-3 py-2 text-left text-xs ${block.slot.status === "draft" ? COLORS.draft : COLORS.live}`}
                        >
                          <span className="font-extrabold">{block.slot.startTime} to {block.slot.endTime} · {block.slot.title}</span>
                          <span className="font-semibold">{block.slot.status === "draft" ? "Draft" : `${block.slot.spots} spots`}</span>
                        </button>
                      ))}
                      {events.map(({ event, at }) => (
                        <div key={event.experienceId} className={`flex justify-between rounded-lg px-3 py-2 text-xs ${COLORS.event}`}>
                          <span className="font-extrabold">{at.clock} · {event.title}</span>
                          <span className="font-semibold">Organiser event</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          <div className="mt-3 flex flex-wrap gap-4 text-xs text-gray-600">
            <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded bg-[#D8F0DF]" />Live</span>
            <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded bg-[#EDEBF3]" />Full or blocked</span>
            <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded bg-[#FFF1D6]" />Draft</span>
            <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded bg-[#E3EEFF]" />Organiser event</span>
            <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded border-[1.5px] border-dashed border-[#4326E6] bg-[#EEEBFF]" />New</span>
          </div>
        </div>

        {/* ── New slot / edit ── */}
        <div ref={formRef} className="min-w-0 flex-1 space-y-3 rounded-2xl border bg-white p-4 dark:bg-gray-900" data-testid="schedule-form">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-extrabold">{form.editingId ? "Edit slot" : "New slot"}</h3>
            {form.editingId && (
              <button type="button" onClick={() => setForm(emptyForm(form.date))} className="text-xs font-semibold text-gray-500 hover:text-primary">
                New instead
              </button>
            )}
          </div>

          {!form.editingId && (
            <div className="flex gap-1 rounded-xl bg-[#EEEBFF] p-1" role="radiogroup" aria-label="What is it">
              {KIND_OPTIONS.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={form.kind === option.id}
                  onClick={() => setForm((current) => ({ ...current, kind: option.id }))}
                  className={`flex-1 rounded-[9px] px-1 py-2 text-center text-xs ${form.kind === option.id ? "bg-white font-extrabold text-[#4326E6] shadow-sm" : "font-semibold text-gray-800"}`}
                  data-testid={`schedule-kind-${option.id}`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          )}
          <p className="text-xs leading-relaxed text-gray-500">
            Several hours: one opening, people book a spot within it (gym, coworking, open studio). One slot is a single
            session. Full day blocked closes the day, nobody can book.
          </p>

          <div className="space-y-1">
            <Label htmlFor="slot-title">{form.kind === "blocked" ? "Why (only you see this)" : "Name of the slot"}</Label>
            <Input
              id="slot-title"
              value={form.title}
              placeholder={form.kind === "blocked" ? "Private event" : "Open studio evening"}
              onChange={(event) => setForm((current) => ({ ...current, title: event.target.value }))}
              data-testid="slot-title"
            />
          </div>

          <div className={`grid gap-2 ${form.kind === "blocked" ? "grid-cols-1" : "grid-cols-3"}`}>
            <div className="space-y-1">
              <Label htmlFor="slot-date">Date</Label>
              {repeatingEdit && editing ? (
                <p className="flex h-10 items-center text-xs font-semibold text-gray-700" data-testid="slot-repeat-days">
                  {formatSlotDays(editing.weekdays)}
                </p>
              ) : (
                <Input
                  id="slot-date"
                  type="date"
                  value={form.date}
                  min={today}
                  onChange={(event) => {
                    const date = event.target.value;
                    setForm((current) => ({ ...current, date }));
                    if (date) {
                      setMonday(weekStart(date));
                      if (selection) setSelection({ ...selection, day: date });
                    }
                  }}
                  data-testid="slot-date"
                />
              )}
            </div>
            {form.kind !== "blocked" && (
              <>
                <div className="space-y-1">
                  <Label htmlFor="slot-from">From</Label>
                  <Input
                    id="slot-from"
                    type="time"
                    step={900}
                    value={form.from}
                    onChange={(event) => {
                      const from = event.target.value;
                      setForm((current) => ({ ...current, from }));
                      if (selection) setSelection({ ...selection, from });
                    }}
                    data-testid="slot-from"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="slot-to">To</Label>
                  <Input
                    id="slot-to"
                    type="time"
                    step={900}
                    value={form.to}
                    onChange={(event) => {
                      const to = event.target.value;
                      setForm((current) => ({ ...current, to }));
                      if (selection) setSelection({ ...selection, to });
                    }}
                    data-testid="slot-to"
                  />
                </div>
              </>
            )}
          </div>

          {form.kind !== "blocked" && (
            <>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <Label htmlFor="slot-spots">Spots</Label>
                  <Input
                    id="slot-spots"
                    type="number"
                    min={1}
                    value={form.spots}
                    onChange={(event) => setForm((current) => ({ ...current, spots: event.target.value }))}
                    data-testid="slot-spots"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="slot-repeat">Repeats</Label>
                  <select
                    id="slot-repeat"
                    value={form.repeatWeeks}
                    onChange={(event) => setForm((current) => ({ ...current, repeatWeeks: Number(event.target.value) }))}
                    className="h-10 w-full rounded-md border border-input bg-background px-2 text-sm"
                    data-testid="slot-repeat"
                  >
                    {SLOT_REPEAT_OPTIONS.map((weeks) => (
                      <option key={weeks} value={weeks}>{weeks === 1 ? "Just this date" : formatRepeat(weeks)}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="space-y-1">
                <Label htmlFor="slot-price">Compensation</Label>
                <div className="flex flex-wrap items-center gap-2">
                  {form.priceUnit !== "different" && (
                    <div className="flex h-10 w-28 items-center rounded-md border border-input px-2">
                      <span className="text-sm text-gray-500">€</span>
                      <input
                        id="slot-price"
                        type="number"
                        min={0}
                        step="0.5"
                        value={form.price}
                        placeholder="0"
                        onChange={(event) => setForm((current) => ({ ...current, price: event.target.value }))}
                        className="w-full bg-transparent pl-1 text-sm outline-none"
                        data-testid="slot-price"
                      />
                    </div>
                  )}
                  {SLOT_PRICE_UNITS.map((unit) => (
                    <button
                      key={unit.id}
                      type="button"
                      onClick={() => setForm((current) => ({ ...current, priceUnit: unit.id }))}
                      className={`h-8 rounded-full px-3 text-xs font-extrabold ${form.priceUnit === unit.id ? "bg-primary text-white" : "border border-gray-300 bg-white text-gray-900 dark:bg-gray-900 dark:text-white"}`}
                      data-testid={`slot-unit-${unit.id}`}
                    >
                      {unit.label}
                    </button>
                  ))}
                </div>
                {form.priceUnit === "different" && (
                  <Input
                    value={form.priceNote}
                    placeholder="A free spot for each 7 people"
                    onChange={(event) => setForm((current) => ({ ...current, priceNote: event.target.value }))}
                    data-testid="slot-price-note"
                  />
                )}
                <p className="text-xs leading-relaxed text-gray-500">
                  What you ask for this slot. Pick "different" to write it in words, for example a free spot for each 7
                  people, or a share of ticket sales.
                </p>
              </div>

              <div>
                <p className="mb-1.5 text-[11px] font-extrabold uppercase tracking-wider text-gray-500">How it shows in the Events stack</p>
                <div className="overflow-hidden rounded-2xl border" data-testid="slot-preview">
                  {venue?.coverImageUrl ? (
                    <img src={venue.coverImageUrl} alt="" className="h-28 w-full object-cover" />
                  ) : (
                    <div className="flex h-28 items-center justify-center bg-gray-100 text-xs text-gray-400">
                      <ImageIcon className="mr-1 h-4 w-4" /> Cover photo
                    </div>
                  )}
                  <div className="space-y-1 p-3">
                    <p className="font-extrabold">{form.title.trim() || "Name of the slot"}</p>
                    <p className="text-xs text-gray-600">
                      {[
                        repeatingEdit && editing ? formatSlotDays(editing.weekdays) : formatSlotDay(form.date),
                        `${form.from} to ${form.to}`,
                        venue?.name,
                        `${spotsCount} ${spotsCount === 1 ? "spot" : "spots"}`,
                      ].filter(Boolean).join(" · ")}
                    </p>
                    <div className="flex items-center justify-between pt-1">
                      <span className="text-sm font-extrabold">{previewPrice}</span>
                      <span className="rounded-full bg-primary px-4 py-1.5 text-sm font-extrabold text-white">Book</span>
                    </div>
                  </div>
                </div>
              </div>
            </>
          )}

          {problem && <p className="text-sm text-red-600" role="alert">{problem}</p>}
          {editing && <p className="text-xs text-gray-500">{slotLastUpdated(editing)}{repeatingEdit ? " · Changes every week of this slot" : ""}</p>}

          <div className="flex gap-2">
            {form.kind === "blocked" ? (
              <button
                type="button"
                disabled={save.isPending || !form.date}
                onClick={() => save.mutate("published")}
                className="h-11 flex-1 rounded-2xl bg-primary text-sm font-extrabold text-white disabled:opacity-50"
                data-testid="slot-block-day"
              >
                Block this day
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={save.isPending}
                  onClick={() => save.mutate("draft")}
                  className="h-11 flex-1 rounded-2xl border border-gray-300 text-sm font-extrabold disabled:opacity-50"
                  data-testid="slot-save-draft"
                >
                  Save as draft
                </button>
                <button
                  type="button"
                  disabled={save.isPending}
                  onClick={() => save.mutate("published")}
                  className="h-11 flex-1 rounded-2xl bg-primary text-sm font-extrabold text-white disabled:opacity-50"
                  data-testid="slot-open"
                >
                  {form.editingId ? "Save and open" : "Open slot"}
                </button>
              </>
            )}
          </div>
          {form.editingId && (
            <button
              type="button"
              onClick={() => change.mutate({ id: form.editingId!, action: "withdrawn" })}
              className="w-full text-center text-xs font-semibold text-red-600"
              data-testid="slot-withdraw"
            >
              Take this slot down
            </button>
          )}
        </div>
      </div>

      {/* ── Connect your calendar ── */}
      {venueId && (
        <div className="rounded-2xl border bg-white p-4 dark:bg-gray-900" data-testid="schedule-calendar">
          <h3 className="text-base font-extrabold">Connect your calendar</h3>
          <p className="mb-3 text-sm text-gray-600 dark:text-gray-400">
            Paste the iCal link of your calendar or booking site (Google Calendar, Airbnb, Booking.com). Busy times are
            blocked here automatically. Great also gives you an iCal link with the bookings made on Great, so nothing is
            booked twice.
          </p>
          <VenueIcalSync venueId={venueId} />
        </div>
      )}

      {/* ── All slots ── */}
      <div className="rounded-2xl border bg-white p-4 dark:bg-gray-900" data-testid="schedule-all-slots">
        <h3 className="mb-2 text-base font-extrabold">All slots</h3>
        {listRows.length === 0 ? (
          <p className="text-sm text-gray-500">Nothing open yet. Drag on the planner or press Open a slot.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-sm">
              <thead className="text-xs uppercase tracking-wider text-gray-500">
                <tr>
                  <th className="py-2 font-semibold">When</th>
                  <th className="py-2 font-semibold">What</th>
                  <th className="py-2 font-semibold">Spots</th>
                  <th className="py-2 font-semibold">Price</th>
                  <th className="py-2 font-semibold">Status</th>
                  <th className="py-2" />
                </tr>
              </thead>
              <tbody>
                {listRows.map(({ key, slot, event }) => {
                  if (event) {
                    const at = localDayAndClock(event.startDate);
                    return (
                      <tr key={key} className="border-t">
                        <td className="py-2">{at ? `${formatSlotDay(at.day)} ${at.clock}` : event.when}</td>
                        <td className="py-2 font-semibold">{event.title}</td>
                        <td className="py-2">{event.capacity ? `${event.expected} of ${event.capacity}` : event.expected}</td>
                        <td className="py-2 text-gray-500">Organiser</td>
                        <td className="py-2"><span className="rounded-full bg-[#E3EEFF] px-2 py-0.5 text-xs font-bold text-[#1D4ED8]">{event.timing === "past" ? "Past" : "Booked"}</span></td>
                        <td className="py-2" />
                      </tr>
                    );
                  }
                  if (!slot) return null;
                  const status = slotStatusLabel(slot);
                  const next = nextOccurrences(slot, today, 1)[0];
                  const expires = slotExpiresOn(slot);
                  const expiringSoon = slot.status === "published" && !!expires && expires <= addDays(today, 7);
                  return (
                    <tr key={key} className="border-t" data-testid="schedule-row">
                      <td className="py-2">
                        {slotIsSingleDate(slot) ? formatSlotDay(slot.startsOn) : `${formatSlotDays(slot.weekdays)}${next ? `, next ${formatSlotDay(next)}` : ""}`} {slot.startTime}
                      </td>
                      <td className="py-2 font-semibold">{slot.title}</td>
                      <td className="py-2">{slot.spots}</td>
                      <td className="py-2">{formatSlotPriceWithUnit(slot)}</td>
                      <td className="py-2">
                        <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${status.className}`}>{status.label}</span>
                        <span className="ml-2 text-[11px] text-gray-400">{slotLastUpdated(slot)}</span>
                      </td>
                      <td className="space-x-2 whitespace-nowrap py-2 text-right">
                        {(expiringSoon || slotIsExpired(slot)) && (
                          <button
                            type="button"
                            onClick={() => change.mutate({ id: slot.id, action: "confirm" })}
                            className="text-xs font-extrabold text-[#1F7A4D]"
                            data-testid="slot-confirm"
                          >
                            Still open
                          </button>
                        )}
                        {slot.status === "draft" && (
                          <button type="button" onClick={() => change.mutate({ id: slot.id, action: "published" })} className="text-xs font-extrabold text-primary">
                            Open
                          </button>
                        )}
                        <button type="button" onClick={() => editSlot(slot, next ?? slot.startsOn)} className="text-xs font-extrabold text-primary">
                          Edit
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-2 text-xs text-gray-500">
          Events booked by organisers at your venue show here too, with their own status. A slot you have not confirmed
          for 30 days expires and leaves Events until you press Still open.
        </p>
      </div>

      {/* ── Your usual terms (Slot 6) ── */}
      {venueId && <VenueUsualTerms venueId={venueId} />}
    </div>
  );
}
