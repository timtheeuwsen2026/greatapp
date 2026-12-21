import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { apiRequest, readableError } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { VenueIcalSync } from "@/components/VenueIcalSync";
import { VenueUsualTerms } from "@/components/VenueUsualTerms";
import { SlotGuestsLinks } from "@/components/SlotGuestsLinks";
import { BookedPeopleDialog, SlotDateCancel, bookingsConflict, type AffectedDate } from "@/components/SlotDateCancel";
import DayPickerField from "@/components/CreateFlow/DayPickerField";
import { AddPhotoSlot } from "@/components/events/IdeaCard";
import { PhotoPreview, SharedPhotoUpload } from "@/components/SharedPhotoUpload";
import { SlotDateActions } from "@/components/SlotDateActions";
import type { VenueEventSales } from "@shared/venueSales";
import { slotPayout } from "@shared/slotPayout";
import type { SlotFeeSettings } from "@shared/slotFees";
import {
  SLOT_DESCRIPTION_MAX,
  SLOT_LENGTH_PRESETS,
  SLOT_MIN_DEADLINE_HOURS,
  SLOT_MIN_SCOPES,
  SLOT_HOLD_DAYS,
  SLOT_CUTOFF_HOURS_MAX,
  SLOT_HOUSE_RULES_EXAMPLE,
  SLOT_HOUSE_RULES_MAX,
  SLOT_PRICE_UNITS,
  SLOT_REFUND_HOURS_DEFAULT,
  SLOT_REFUND_HOURS_MAX,
  SLOT_REFUND_POLICIES,
  SLOT_REPEAT_OPTIONS,
  SLOT_SERIES_WINDOW_WEEKS,
  SLOT_SOLD_OUT,
  SLOT_TICKET_TYPES,
  addDays,
  clockMinutes,
  dayLanes,
  firstFreeStart,
  formatRepeat,
  formatSlotDay,
  formatSlotDays,
  formatSlotLength,
  formatSlotPrice,
  formatSlotPriceWithUnit,
  formatWeekRange,
  isSlotEventSlug,
  localClock,
  localToday,
  minutesClock,
  nextSlotDateFrom,
  openSlotInputSchema,
  slotCutoffLine,
  overlappingSlots,
  slotExpiresOn,
  slotIsExpired,
  slotIsSingleDate,
  slotLastUpdated,
  slotOccurrences,
  slotPaysOnline,
  slotTicketType,
  slotTimes,
  slotsInWeek,
  weekStart,
  weekdayOf,
  type OpenSlot,
  type SlotOverlap,
  type SlotRefundPolicy,
  type SlotTicketType,
} from "@shared/venueOpenSlots";

/**
 * Schedule (Tim, point 78; board D7). One week planner for the venue:
 *
 *   - drag on the grid to fill in a time, tap a block to edit it, drag a
 *     block to move it (a slot on one date only; a weekly slot is edited)
 *   - Open slot: One slot, Several hours, or Full day blocked, with a title,
 *     a line on what people do, date, from and to, bookable times (one
 *     booking, or every 30 min, hour or other length, each with its own
 *     spots), ticket type (Paid, Free, Pay what you want), compensation
 *     (per hour, per person, per slot, or different in words), add-ons from
 *     the venue's catalog, and the card it shows as, with its photo
 *   - A new slot is always a new row. A time that overlaps another slot asks
 *     first (Keep both or Change the time), and overlapping blocks sit side
 *     by side (Tim, 9 Dec)
 *   - A weekly slot can repeat with no end date (point 122.2): its dates show
 *     on a rolling window of SLOT_SERIES_WINDOW_WEEKS. Each date of a series
 *     has its own actions (SlotDateActions): Edit this date changes the time,
 *     spots or price of that date only. A cancelled date shows as Cancelled.
 *   - Paid venue slots (point 122): walk-in price (crossed out next to the
 *     Great price), refund policy, house rules and a booking cut-off
 *   - Connect your calendar: the iCal import and export
 *   - All slots, events booked by organisers included, with what the venue
 *     gets per booking and when it is paid out
 *   - Your usual terms (Slot 6)
 *
 * An open slot is the event card with Book in Events (point 26: not a
 * separate object). A full day blocked is a blocked availability period.
 */

type VenueOption = {
  id: string;
  name: string;
  approved?: boolean | null;
  status?: string | null;
  coverImageUrl?: string | null;
  /** The venue's own house rules: a slot without its own shows these (point 122.5). */
  houseRules?: string | null;
};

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
type MySlot = OpenSlot & { venueName?: string; venueSlug?: string; booked?: Record<string, number> | null };
/** An item of the venue's own add-on catalog (venue profile, Add-ons). */
type CatalogItem = { id: string; name: string; venuePrice: number; active?: boolean };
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
  /** One line on what people do. */
  description: string;
  photoUrl: string;
  ticketType: SlotTicketType;
  /** "whole": one booking for the whole time; else minutes per time ("custom" uses customMinutes). */
  length: "whole" | "30" | "60" | "custom";
  customMinutes: string;
  addonIds: string[];
  /** Minimum group (Tim, 11 Dec): "" is none. */
  minPeople: string;
  minScope: "time" | "day";
  /** Point 122.2: every week, no end date (repeatWeeks is then ignored). */
  repeatForever: boolean;
  /** Point 122.1: shown crossed out next to the Great price. "" is none. */
  walkInPrice: string;
  /** Point 122.4. */
  refundPolicy: SlotRefundPolicy;
  refundHours: string;
  /** Point 122.5. "" is the venue's own house rules. */
  houseRules: string;
  /** Point 122.3: no bookings in the last N hours. "" is until the start. */
  cutoffHours: string;
};

/** GET /api/venue/stripe/connect-status, one row per venue. */
type ConnectStatus = { venueId: string; connected: boolean; status: string };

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
    description: "",
    photoUrl: "",
    ticketType: "paid",
    length: "whole",
    customMinutes: "45",
    addonIds: [],
    minPeople: "",
    minScope: "time",
    repeatForever: false,
    walkInPrice: "",
    refundPolicy: "non_refundable",
    refundHours: String(SLOT_REFUND_HOURS_DEFAULT),
    houseRules: "",
    cutoffHours: "",
  };
}

/** Minutes per bookable time from the form, or null for one booking. */
function formMinutes(form: SlotForm): number | null {
  if (form.length === "whole") return null;
  if (form.length === "custom") return Math.floor(Number(form.customMinutes) || 0) || null;
  return Number(form.length);
}

function lengthOf(minutes: number | null | undefined): Pick<SlotForm, "length" | "customMinutes"> {
  const value = Math.floor(Number(minutes) || 0);
  if (!value) return { length: "whole", customMinutes: "45" };
  if ((SLOT_LENGTH_PRESETS as readonly number[]).includes(value)) return { length: String(value) as "30" | "60", customMinutes: "45" };
  return { length: "custom", customMinutes: String(value) };
}

/** Upload results can be site-relative; keep a full URL, as the idea builder does. */
function absoluteUrl(url: string): string {
  try {
    return new URL(url, window.location.origin).href;
  } catch {
    return url;
  }
}

/** People booked on a slot from today on, or on one day. */
function bookedCount(slot: MySlot, day?: string): number {
  return Object.entries(slot.booked || {})
    .filter(([key]) => !day || key.startsWith(`${day}|`))
    .reduce((total, [, people]) => total + (Number(people) || 0), 0);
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

type EventTimes = { day: string; start: string | null; end: string | null };

/**
 * An organiser's event at the venue: its own day, start and end in its
 * city's time, as Sales and the venue page show it. Its stored startDate is
 * only the day (midday UTC), so read as a moment it showed a 09:30 run at
 * 13:00 or 17:00. An older answer without them falls back to that moment.
 */
function eventDayAndTimes(event: VenueEventSales): EventTimes | null {
  if (event.at) return event.at;
  const at = localDayAndClock(event.startDate);
  return at ? { day: at.day, start: at.clock, end: null } : null;
}

/** "09:30 to 11:30", "09:30", or the whole day when the event has no times. */
function eventTimesLine(at: EventTimes): string {
  if (!at.start) return "All day";
  return at.end ? `${at.start} to ${at.end}` : at.start;
}

/** A blocked period covers whole calendar days, both ends included. */
function blockCovers(row: AvailabilityRow, day: string): boolean {
  return row.status === "blocked" && String(row.startDate).slice(0, 10) <= day && day <= String(row.endDate).slice(0, 10);
}

/** People a date of a slot can take: its spots on each of its times. */
function dateCapacity(slot: MySlot): number {
  return (Number(slot.spots) || 0) * Math.max(1, slotTimes(slot).length);
}

/** "Sold out", "3 booked", "8 spots" for a block in the planner. */
function blockLine(slot: MySlot, day: string): string {
  if (slot.status === "draft") return "draft";
  const booked = bookedCount(slot, day);
  if (booked > 0 && booked >= dateCapacity(slot)) return SLOT_SOLD_OUT;
  return booked > 0 ? `${booked} booked` : `${slot.spots} spots`;
}

/** A form number field as the API takes it: "" is not set. */
function optionalNumber(value: string): string | null {
  return value.trim() === "" ? null : value.trim();
}

function slotStatusLabel(slot: MySlot): { label: string; className: string } {
  if (slot.status === "draft") return { label: "Draft", className: "bg-[#FFF1D6] text-[#8A5A00]" };
  if (slotIsExpired(slot)) return { label: "Expired", className: "bg-gray-100 text-gray-600" };
  return { label: "Live", className: "bg-[#D8F0DF] text-[#1F7A4D]" };
}

/** The slot and date a link asks for (?slot=…&day=…), or null. */
function linkedSlotDate(): { slotId: string; day: string } | null {
  if (typeof window === "undefined") return null;
  const params = new URLSearchParams(window.location.search);
  const slotId = params.get("slot");
  const day = params.get("day");
  return slotId && day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? { slotId, day } : null;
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
  // The date of the block that was tapped: its own actions show under the form heading.
  const [editingDay, setEditingDay] = useState<string | null>(null);
  const [selection, setSelection] = useState<{ day: string; from: string; to: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // A new or moved time that overlaps another slot: the venue chooses (Tim, 9 Dec).
  const [overlap, setOverlap] = useState<{ status: "published" | "draft"; list: SlotOverlap<MySlot>[] } | null>(null);
  const daysRef = useRef<HTMLDivElement | null>(null);
  const formRef = useRef<HTMLDivElement | null>(null);
  const fromRef = useRef<HTMLInputElement | null>(null);
  // A finger scrolls the grid: on touch a tap opens a slot or edits a block,
  // and only a mouse or pen drags.
  const creating = useRef<{ day: string; start: number; touch: boolean; x: number; y: number } | null>(null);
  const moving = useRef<{ slot: MySlot; day: string; x: number; y: number; moved: boolean; touch: boolean } | null>(null);
  const [ghost, setGhost] = useState<{ key: string; day: string; from: string; to: string } | null>(null);
  // Taking a slot down or blocking a day with people booked: the venue sees
  // who first and confirms; their dates are then cancelled and refunded (122.4).
  const [bookedGuard, setBookedGuard] = useState<{
    kind: "withdraw" | "block";
    message: string;
    affected: AffectedDate[];
    retry: () => void;
  } | null>(null);
  const cancelBookingsRef = useRef(false);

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
  // Optional extras come from the venue's own add-on catalog (venue profile, Add-ons).
  const { data: catalogData } = useQuery<CatalogItem[]>({
    queryKey: [`/api/venues/${venueId}/addon-catalog`],
    enabled: !!venueId,
    retry: false,
  });
  const catalog = (Array.isArray(catalogData) ? catalogData : []).filter((item) => item && item.active !== false && Number(item.venuePrice) > 0);
  // Great's fee on this venue's slots (point 122.8): each slot says the great
  // price, the fee and what the venue receives, from the venue's own fee.
  const { data: feeData } = useQuery<{ settings: SlotFeeSettings }>({
    queryKey: [`/api/venues/${venueId}/slot-fee`],
    enabled: !!venueId,
    retry: false,
  });
  const feeSettings = feeData?.settings ?? null;
  const { data: salesData } = useQuery<VenueEventSales[]>({ queryKey: ["/api/venue/sales"], retry: false });
  const sales = Array.isArray(salesData) ? salesData : [];
  // A paid time of a slot is a hidden event of the venue's own: it shows as the slot, not as an organiser's event.
  const venueEvents = sales.filter((event) => event.timing !== "cancelled" && !isSlotEventSlug(event.slugOrId)
    && (venues.length === 1 || event.venueName === venue?.name));
  // Paid slots are paid online and paid out to the venue's Stripe account (Tim, 11 Dec).
  const { data: connectData } = useQuery<ConnectStatus[]>({ queryKey: ["/api/venue/stripe/connect-status"], retry: false });
  const connect = (Array.isArray(connectData) ? connectData : []).find((entry) => entry.venueId === venueId);
  const needsPayouts = !!connectData && connect?.status !== "verified"
    && slots.some((slot) => slot.status !== "withdrawn" && slotPaysOnline(slot));

  const blocks = slotsInWeek(slots, monday, today);
  const eventBlocks = venueEvents
    .map((event) => ({ event, at: eventDayAndTimes(event) }))
    .filter((entry): entry is { event: VenueEventSales; at: EventTimes } => !!entry.at && days.includes(entry.at.day));

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/venue-open-slots/mine"] });
    queryClient.invalidateQueries({ queryKey: ["/api/venue-open-slots"] });
    queryClient.invalidateQueries({ queryKey: ["/api/venues", venueId, "availability"] });
  };

  const editing = form.editingId ? slots.find((slot) => slot.id === form.editingId) ?? null : null;
  const repeatingEdit = !!editing && !slotIsSingleDate(editing);

  /**
   * A new slot, never an edit: the form forgets any slot it showed. From the
   * Open button (no times given) it starts at the first free time of that day
   * from 17:00, so a new slot does not land exactly on top of one already there.
   */
  const startNew = (day: string, from?: string, to?: string) => {
    let start = from ?? "17:00";
    let end = to ?? "19:00";
    if (from === undefined) {
      const length = clockMinutes(end) - clockMinutes(start);
      const daySlots = slots.filter((slot) => slot.status !== "withdrawn" && slotOccurrences(slot, day, 1).length > 0);
      const free = firstFreeStart(daySlots, start, length);
      if (free) {
        start = free;
        end = minutesClock(clockMinutes(free) + length);
      }
    }
    setForm((current) => ({ ...emptyForm(day), kind: current.kind === "blocked" ? "slot" : current.kind, from: start, to: end }));
    setEditingDay(null);
    setSelection({ day, from: start, to: end });
    setProblem(null);
    setOverlap(null);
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
      description: slot.description || "",
      photoUrl: slot.photoUrl || "",
      ticketType: slotTicketType(slot),
      ...lengthOf(slot.slotMinutes),
      addonIds: (slot.addons || []).map((addon) => addon.id),
      minPeople: Number(slot.minPeople) >= 2 ? String(slot.minPeople) : "",
      minScope: slot.minScope === "day" ? "day" : "time",
      repeatForever: !!slot.repeatForever,
      walkInPrice: slot.walkInPrice == null || Number(slot.walkInPrice) === 0 ? "" : String(Number(slot.walkInPrice)),
      refundPolicy: slot.refundPolicy === "flexible" ? "flexible" : "non_refundable",
      refundHours: slot.refundHours ? String(slot.refundHours) : String(SLOT_REFUND_HOURS_DEFAULT),
      houseRules: slot.houseRules || "",
      cutoffHours: slot.bookingCutoffHours ? String(slot.bookingCutoffHours) : "",
    });
    setEditingDay(slotIsSingleDate(slot) ? slot.startsOn : day);
    setSelection(null);
    setProblem(null);
    setOverlap(null);
    formRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  };

  // A link to one date (a bell notice about people booked on a day that was
  // closed): its week and its date panel open, with Cancel this date.
  const linkedDate = useRef(linkedSlotDate());
  useEffect(() => {
    const target = linkedDate.current;
    if (!target || !Array.isArray(mineData)) return;
    linkedDate.current = null;
    const slot = mineData.find((entry) => entry.id === target.slotId);
    if (!slot) return;
    setVenueId(slot.venueId);
    setMonday(weekStart(target.day));
    editSlot(slot, target.day);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mineData]);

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
      ticketType: slot.ticketType,
      slotMinutes: formMinutes(slot),
      description: slot.description.trim() || null,
      photoUrl: slot.photoUrl || null,
      addonIds: slot.addonIds,
      minPeople: slot.minPeople.trim() === "" ? null : slot.minPeople,
      minScope: slot.minScope,
      repeatForever: slot.repeatForever,
      // Paid venue slots (point 122). Free slots have no walk-in price or refund policy.
      walkInPrice: slot.ticketType === "free" || slot.priceUnit === "different" ? null : optionalNumber(slot.walkInPrice),
      refundPolicy: slot.refundPolicy,
      refundHours: slot.refundPolicy === "flexible" ? optionalNumber(slot.refundHours) : null,
      houseRules: slot.houseRules.trim() || null,
      bookingCutoffHours: optionalNumber(slot.cutoffHours),
    };
  };

  /**
   * Publish or save as draft. A time that overlaps another slot of this venue
   * on the same day asks first: Keep both, or Change the time. An edit asks
   * only when its day or time changed.
   */
  const submit = (status: "published" | "draft", keepBoth = false) => {
    setProblem(null);
    if (form.kind !== "blocked" && !keepBoth) {
      const payload = slotPayload(form, status);
      // Say what is missing first; the overlap question only for a slot that can be saved.
      const checked = openSlotInputSchema.safeParse(payload);
      if (!checked.success) {
        setOverlap(null);
        setProblem(checked.error.issues[0]?.message || "Check the slot details");
        return;
      }
      const moved = !editing
        || editing.startTime !== payload.startTime
        || editing.endTime !== payload.endTime
        || editing.startsOn !== payload.startsOn
        || editing.weekdays.join() !== (payload.weekdays as string[]).join();
      const list = moved && payload.startsOn && payload.startTime < payload.endTime
        ? overlappingSlots({ ...payload, weekdays: payload.weekdays as string[], repeatWeeks: Number(payload.repeatWeeks) || 1, repeatForever: payload.repeatForever }, slots, form.editingId)
        : [];
      if (list.length) {
        setOverlap({ status, list });
        return;
      }
    }
    setOverlap(null);
    save.mutate(status);
  };

  const save = useMutation({
    mutationFn: async (status: "published" | "draft") => {
      if (!repeatingEdit && form.date < today) throw new Error("Pick today or a later date");
      if (form.kind === "blocked") {
        // Confirmed in the booked-people dialog: cancel and refund their dates.
        const cancelBookings = cancelBookingsRef.current;
        cancelBookingsRef.current = false;
        const res = await apiRequest("POST", `/api/venues/${venueId}/availability`, {
          startDate: form.date,
          endDate: form.date,
          status: "blocked",
          notes: form.title.trim() || "Closed",
          ...(cancelBookings ? { cancelBookings: true } : {}),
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
        title: form.kind === "blocked" ? "Day blocked" : status === "published" ? (form.editingId ? "Slot saved" : "Slot published") : "Draft saved",
        description: form.kind === "blocked"
          ? "Nobody can book on that day."
          : status === "published" ? "It shows in Events and on your venue page with a Book button." : "Open it when you're ready.",
      });
      // The form is a new slot again: the next Publish is a new row, never this one.
      setForm(emptyForm(form.date));
      setEditingDay(null);
      setSelection(null);
      setProblem(null);
      setOverlap(null);
      setBookedGuard(null);
    },
    onError: (error) => {
      const conflict = form.kind === "blocked" ? bookingsConflict(error) : null;
      if (conflict) {
        setBookedGuard({
          kind: "block",
          ...conflict,
          retry: () => {
            cancelBookingsRef.current = true;
            save.mutate("published");
          },
        });
        return;
      }
      setBookedGuard(null);
      setProblem(readableError(error, "Could not save that"));
    },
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
    mutationFn: async ({ id, action, cancelBookings }: { id: string; action: "published" | "draft" | "withdrawn" | "confirm"; cancelBookings?: boolean }) =>
      action === "confirm"
        ? (await apiRequest("POST", `/api/venue-open-slots/${id}/confirm`)).json()
        : (await apiRequest("PATCH", `/api/venue-open-slots/${id}`, { status: action, ...(cancelBookings ? { cancelBookings: true } : {}) })).json(),
    onSuccess: (_result, { action, cancelBookings }) => {
      refresh();
      setBookedGuard(null);
      if (action === "withdrawn") {
        setForm(emptyForm(form.date));
        setEditingDay(null);
      }
      if (action === "withdrawn" && cancelBookings) {
        toast({ title: "Slot taken down", description: "Everyone who was booked is refunded in full and told by email." });
      }
      if (action === "confirm") toast({ title: "Thanks, the slot stays open" });
    },
    onError: (error, { id, action }) => {
      const conflict = action === "withdrawn" ? bookingsConflict(error) : null;
      if (conflict) {
        setBookedGuard({ kind: "withdraw", ...conflict, retry: () => change.mutate({ id, action: "withdrawn", cancelBookings: true }) });
        return;
      }
      setBookedGuard(null);
      refresh();
      toast({ title: "Could not change that slot", description: readableError(error), variant: "destructive" });
    },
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

  const previewPrice = form.ticketType === "paid" && form.priceUnit !== "different" && !(Number(form.price) > 0) ? "Add a price" : formatSlotPriceWithUnit({
    pricePerPerson: form.price === "" ? null : form.price,
    currency: "EUR",
    priceUnit: form.priceUnit,
    priceNote: form.priceNote,
    ticketType: form.ticketType,
  });
  // The walk-in price crossed out next to the Great price (point 122.1), only when it is higher.
  const previewWalkIn = form.ticketType !== "free" && form.priceUnit !== "different" && Number(form.walkInPrice) > 0
    && Number(form.walkInPrice) > (Number(form.price) || 0)
    ? formatSlotPrice(form.walkInPrice, "EUR")
    : null;
  const previewCutoff = slotCutoffLine({ bookingCutoffHours: Number(form.cutoffHours) || null });
  const spotsCount = Number(form.spots) || 0;
  const previewTimes = slotTimes({ startTime: form.from, endTime: form.to, slotMinutes: formMinutes(form) });
  const previewPhoto = form.photoUrl || venue?.coverImageUrl || "";
  const chosenAddons = catalog.filter((item) => form.addonIds.includes(item.id));
  const hours = Array.from({ length: END_HOUR - START_HOUR }, (_, index) => START_HOUR + index);

  // A date whose class already began today is not "next": the clock counts too.
  const clock = localClock();
  const listRows = [
    ...slots.filter((slot) => slot.status !== "withdrawn").map((slot) => {
      const next = nextSlotDateFrom(slot, today, clock);
      return { key: slot.id, sort: next ? `${next.day} ${next.slot.startTime}` : `${slot.startsOn} ${slot.startTime}`, slot, event: null as VenueEventSales | null };
    }),
    ...venueEvents.map((event) => {
      const at = eventDayAndTimes(event);
      return { key: event.experienceId, sort: at ? `${at.day} ${at.start ?? "00:00"}` : event.startDate ?? "", slot: null as MySlot | null, event };
    }),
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
          {needsPayouts && (
            <p className="mt-2 rounded-xl bg-[#FFF1D6] px-3 py-2 text-sm text-[#8A5A00]" data-testid="schedule-payouts-note">
              People pay online for your paid slots. To get the money,{" "}
              <a href="/venue-dashboard?tab=payouts" className="font-bold underline">connect payouts</a>.
              {" "}Until then we keep it for you and send it once you have.
            </p>
          )}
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
                            {(() => {
                              const dayBlocks = blocks.filter((block) => block.day === day);
                              // Slots that overlap sit side by side: none hides another (Tim, 9 Dec).
                              const lanes = dayLanes(dayBlocks.map((block) => ({ key: block.key, startTime: block.slot.startTime, endTime: block.slot.endTime })));
                              return dayBlocks.map((block) => {
                                const isGhost = ghost?.key === block.key;
                                const cancelled = block.status === "cancelled";
                                const color = cancelled || block.slot.status !== "draft" && (slotIsExpired(block.slot) || blockLine(block.slot, day) === SLOT_SOLD_OUT)
                                  ? COLORS.full
                                  : block.slot.status === "draft" ? COLORS.draft : COLORS.live;
                                const selected = form.editingId === block.slot.id && (!editingDay || editingDay === day);
                                const { lane, lanes: count } = lanes[block.key] ?? { lane: 0, lanes: 1 };
                                return (
                                  <button
                                    key={block.key}
                                    type="button"
                                    // The series is what the form edits; the date's own actions show above it.
                                    onPointerDown={onBlockDown(block.series, day)}
                                    onPointerMove={onBlockMove}
                                    onPointerUp={onBlockUp}
                                    className={`absolute cursor-grab overflow-hidden rounded-lg px-1.5 py-1 text-left text-[11px] leading-tight ${color} ${selected ? "ring-2 ring-[#4326E6]" : ""} ${isGhost ? "opacity-40" : ""}`}
                                    style={{
                                      top: topFor(block.slot.startTime),
                                      height: heightFor(block.slot.startTime, block.slot.endTime),
                                      left: `calc(${(lane / count) * 100}% + 2px)`,
                                      width: `calc(${100 / count}% - 4px)`,
                                    }}
                                    data-testid="schedule-block"
                                    data-date-status={block.status}
                                  >
                                    <div className={`truncate font-extrabold ${cancelled ? "line-through" : ""}`}>{block.slot.title}</div>
                                    <div className="truncate font-semibold opacity-85">
                                      {block.slot.startTime} · {cancelled ? "Cancelled" : blockLine(block.slot, day)}{block.status === "changed" ? " · this date" : ""}
                                    </div>
                                  </button>
                                );
                              });
                            })()}
                            {eventBlocks.filter((entry) => entry.at.day === day).map(({ event, at }) => {
                              // Its own start and end; no start time: from the top of the day.
                              const from = at.start ?? `${String(START_HOUR).padStart(2, "0")}:00`;
                              return (
                                <div
                                  key={event.experienceId}
                                  className={`absolute inset-x-0.5 overflow-hidden rounded-lg px-1.5 py-1 text-[11px] leading-tight ${event.capacity && event.expected >= event.capacity ? COLORS.full : COLORS.event}`}
                                  style={{ top: topFor(from), height: at.start && at.end ? heightFor(at.start, at.end) : HOUR_PX * 2 }}
                                  title="Booked by an organiser"
                                  data-testid="schedule-event-block"
                                >
                                  <div className="truncate font-extrabold">{event.title}</div>
                                  <div className="truncate font-semibold opacity-85">
                                    {eventTimesLine(at)} · {event.capacity ? `${event.expected}/${event.capacity}` : `${event.expected} going`}
                                  </div>
                                </div>
                              );
                            })}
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
                        <div key={block.key} className="flex items-center gap-1">
                        <button
                          key={block.key}
                          type="button"
                          onClick={() => editSlot(block.series, day)}
                          className={`flex w-full justify-between rounded-lg px-3 py-2 text-left text-xs ${block.status === "cancelled" ? COLORS.full : block.slot.status === "draft" ? COLORS.draft : COLORS.live}`}
                          data-testid="schedule-list-slot"
                          data-date-status={block.status}
                        >
                          <span className={`font-extrabold ${block.status === "cancelled" ? "line-through" : ""}`}>
                            {block.slot.startTime} to {block.slot.endTime} · {block.slot.title}
                            {block.status === "changed" && <span className="ml-1 font-semibold opacity-80">(this date only)</span>}
                          </span>
                          <span className="font-semibold">
                            {block.status === "cancelled" ? "Cancelled" : block.slot.status === "draft" ? "Draft" : blockLine(block.slot, day)}
                          </span>
                        </button>
                        <SlotGuestsLinks slot={block.slot} day={day} className="shrink-0" />
                        </div>
                      ))}
                      {events.map(({ event, at }) => (
                        <div key={event.experienceId} className={`flex justify-between rounded-lg px-3 py-2 text-xs ${COLORS.event}`}>
                          <span className="font-extrabold">{eventTimesLine(at)} · {event.title}</span>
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
            <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded bg-[#EDEBF3]" />Sold out, cancelled or blocked</span>
            <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded bg-[#FFF1D6]" />Draft</span>
            <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded bg-[#E3EEFF]" />Organiser event</span>
            <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded border-[1.5px] border-dashed border-[#4326E6] bg-[#EEEBFF]" />New</span>
          </div>
        </div>

        {/* ── Open slot / edit ── */}
        <div ref={formRef} className="min-w-0 flex-1 space-y-3 rounded-2xl border bg-white p-4 dark:bg-gray-900" data-testid="schedule-form">
          <h3 className="text-base font-extrabold" data-testid="schedule-form-heading">{editing ? "Edit slot" : "Open slot"}</h3>

          {/* Tapping a block opens it here to change it. Say so, and how to add a new one (Tim, 9 Dec). */}
          {editing && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#FFF1D6] px-3 py-2 text-xs text-[#8A5A00]" data-testid="slot-editing-note">
              <span>
                You are changing <b>{editing.title}</b>. Publish saves over it.
                {bookedCount(editing) > 0 && ` ${bookedCount(editing)} ${bookedCount(editing) === 1 ? "person" : "people"} booked it: let them know if you change the time.`}
              </span>
              <SlotGuestsLinks slot={editing} day={form.date} />
              <button
                type="button"
                onClick={() => startNew(form.date < today ? today : form.date)}
                className="rounded-full bg-white px-3 py-1 font-extrabold text-[#4326E6]"
                data-testid="slot-new-instead"
              >
                Open a new slot instead
              </button>
            </div>
          )}

          {/* One date of the slot, one panel: the date and who is booked, then
              Edit this date (122.2) and Cancel this date (122.4). */}
          {editing && editingDay && (
            <SlotDateActions slot={editing} day={editingDay} today={today} onChanged={refresh}>
              {editing.status !== "draft" && (
                <SlotDateCancel key={`${editing.id}|${editingDay}`} slotId={editing.id} slotTitle={editing.title} day={editingDay} inline />
              )}
            </SlotDateActions>
          )}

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
            <Label htmlFor="slot-title">{form.kind === "blocked" ? "Why (only you see this)" : "Title"}</Label>
            <Input
              id="slot-title"
              value={form.title}
              placeholder={form.kind === "blocked" ? "Private event" : "Open studio evening"}
              onChange={(event) => setForm((current) => ({ ...current, title: event.target.value }))}
              data-testid="slot-title"
            />
          </div>

          {form.kind !== "blocked" && (
            <div className="space-y-1">
              <Label htmlFor="slot-description">
                One line on what people do <span className="font-normal text-gray-500">(optional)</span>
              </Label>
              <Textarea
                id="slot-description"
                value={form.description}
                maxLength={SLOT_DESCRIPTION_MAX + 20}
                placeholder="Train the Hyrox stations with a coach"
                onChange={(event) => setForm((current) => ({ ...current, description: event.target.value }))}
                className="min-h-[64px]"
                data-testid="slot-description"
              />
            </div>
          )}

          <div className="space-y-1">
            <Label>Date</Label>
            {repeatingEdit && editing ? (
              <p className="flex h-10 items-center text-xs font-semibold text-gray-700" data-testid="slot-repeat-days">
                {formatSlotDays(editing.weekdays)}
              </p>
            ) : (
              <DayPickerField
                value={form.date}
                min={today}
                placeholder="Date"
                onChange={(date) => {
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
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <Label htmlFor="slot-from">From</Label>
                  <Input
                    id="slot-from"
                    ref={fromRef}
                    type="time"
                    step={900}
                    value={form.from}
                    onChange={(event) => {
                      const from = event.target.value;
                      setForm((current) => ({ ...current, from }));
                      setOverlap(null);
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
                      setOverlap(null);
                      if (selection) setSelection({ ...selection, to });
                    }}
                    data-testid="slot-to"
                  />
                </div>
              </div>

              {/* La Huella, 10 Dec: a block cut into times people book one by one. */}
              <div className="space-y-1">
                <Label>Bookable times</Label>
                <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Bookable times">
                  {([
                    { id: "whole", label: "One booking" },
                    { id: "30", label: "Every 30 min" },
                    { id: "60", label: "Every hour" },
                    { id: "custom", label: "Other length" },
                  ] as const).map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      role="radio"
                      aria-checked={form.length === option.id}
                      onClick={() => setForm((current) => ({ ...current, length: option.id }))}
                      className={`h-8 rounded-full px-3 text-xs font-extrabold ${form.length === option.id ? "bg-primary text-white" : "border border-gray-300 bg-white text-gray-900 dark:bg-gray-900 dark:text-white"}`}
                      data-testid={`slot-length-${option.id}`}
                    >
                      {option.label}
                    </button>
                  ))}
                  {form.length === "custom" && (
                    <span className="flex items-center gap-1 text-xs text-gray-600">
                      <Input
                        type="number"
                        min={10}
                        step={5}
                        value={form.customMinutes}
                        onChange={(event) => setForm((current) => ({ ...current, customMinutes: event.target.value }))}
                        className="h-8 w-20"
                        aria-label="Minutes per time"
                        data-testid="slot-length-minutes"
                      />
                      minutes
                    </span>
                  )}
                </div>
                <p className="text-xs leading-relaxed text-gray-500" data-testid="slot-times-preview">
                  {form.length === "whole"
                    ? "People book the whole time, from start to end."
                    : previewTimes.length
                      ? `${previewTimes.length} ${previewTimes.length === 1 ? "time" : "times"}: ${previewTimes.slice(0, 4).map((time) => time.start).join(", ")}${previewTimes.length > 4 ? " …" : ""}. Each time has its own spots.`
                      : "The length doesn't fit between from and to."}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <Label htmlFor="slot-spots">{form.length === "whole" ? "Spots" : "Spots per time"}</Label>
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
                    value={form.repeatForever ? "forever" : form.repeatWeeks}
                    onChange={(event) => {
                      const value = event.target.value;
                      setForm((current) => value === "forever"
                        ? { ...current, repeatForever: true }
                        : { ...current, repeatForever: false, repeatWeeks: Number(value) });
                    }}
                    className="h-10 w-full rounded-md border border-input bg-background px-2 text-sm"
                    data-testid="slot-repeat"
                  >
                    {SLOT_REPEAT_OPTIONS.map((weeks) => (
                      <option key={weeks} value={weeks}>{weeks === 1 ? "Just this date" : formatRepeat(weeks)}</option>
                    ))}
                    <option value="forever">{formatRepeat(1, true)}</option>
                  </select>
                </div>
              </div>
              {form.repeatForever && (
                <p className="text-xs leading-relaxed text-gray-500" data-testid="slot-repeat-forever-help">
                  Every future date shows by itself, {SLOT_SERIES_WINDOW_WEEKS} weeks ahead. Change or cancel one date in the planner
                  without changing the rest.
                </p>
              )}

              {/* Minimum group (Tim, 11 Dec; board SW3b): goes ahead once enough people booked. */}
              <div className="space-y-1">
                <Label htmlFor="slot-min-people">Minimum people (optional)</Label>
                <div className="flex items-center gap-2">
                  <Input
                    id="slot-min-people"
                    type="number"
                    min={2}
                    placeholder="No minimum"
                    value={form.minPeople}
                    onChange={(event) => setForm((current) => ({ ...current, minPeople: event.target.value }))}
                    className="w-32"
                    data-testid="slot-min-people"
                  />
                  {form.minPeople.trim() !== "" && form.length !== "whole" && (
                    <div className="flex flex-1 gap-1 rounded-xl bg-[#EEEBFF] p-1" role="radiogroup" aria-label="The minimum counts">
                      {SLOT_MIN_SCOPES.map((scope) => (
                        <button
                          key={scope.id}
                          type="button"
                          role="radio"
                          aria-checked={form.minScope === scope.id}
                          onClick={() => setForm((current) => ({ ...current, minScope: scope.id }))}
                          className={`flex-1 rounded-[9px] px-1 py-1.5 text-center text-xs ${form.minScope === scope.id ? "bg-white font-extrabold text-[#4326E6] shadow-sm" : "font-semibold text-gray-800"}`}
                          data-testid={`slot-min-scope-${scope.id}`}
                        >
                          Counts {scope.label.toLowerCase()}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                {form.minPeople.trim() !== "" && (
                  <p className="text-xs leading-relaxed text-gray-500" data-testid="slot-min-help">
                    {form.length !== "whole" && form.minScope === "day"
                      ? "All times of the day go ahead together once this many people booked across the day."
                      : "Each time goes ahead once this many people booked it."}
                    {" "}Nobody pays before that. If it isn't reached {SLOT_MIN_DEADLINE_HOURS} hours before, the bookings are cancelled and people are told.
                    {form.ticketType !== "free" && ` Paid times open for booking ${SLOT_HOLD_DAYS} days before, because a card can only be held for about a week.`}
                  </p>
                )}
              </div>

              {/* Ticket type, as in the event builder: Paid, Free or Pay what you want. */}
              <div className="space-y-1">
                <Label>Ticket type</Label>
                <div className="flex gap-1 rounded-xl bg-[#EEEBFF] p-1" role="radiogroup" aria-label="Ticket type">
                  {SLOT_TICKET_TYPES.map((type) => (
                    <button
                      key={type.id}
                      type="button"
                      role="radio"
                      aria-checked={form.ticketType === type.id}
                      onClick={() => setForm((current) => ({ ...current, ticketType: type.id }))}
                      className={`flex-1 rounded-[9px] px-1 py-2 text-center text-xs ${form.ticketType === type.id ? "bg-white font-extrabold text-[#4326E6] shadow-sm" : "font-semibold text-gray-800"}`}
                      data-testid={`slot-ticket-${type.id}`}
                    >
                      {type.label}
                    </button>
                  ))}
                </div>
                {form.ticketType === "free" && (
                  <p className="text-xs text-gray-500">People book a time and their spot is held at once.</p>
                )}
              </div>

              {form.ticketType === "paid" && (
                <div className="space-y-1">
                  <Label htmlFor="slot-price">Great price</Label>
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
                    What people pay on Great for this slot. Pick "different" to write it in words, for example a free spot
                    for each 7 people, or a share of ticket sales.
                  </p>
                </div>
              )}

              {form.ticketType === "pwyw" && (
                <div className="space-y-1">
                  <Label htmlFor="slot-price">Suggested price <span className="font-normal text-gray-500">(optional)</span></Label>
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
                </div>
              )}

              {/* Paid venue slots (point 122): walk-in price and refund policy for paid slots only. */}
              {form.ticketType !== "free" && form.priceUnit !== "different" && (
                <div className="space-y-1">
                  <Label htmlFor="slot-walk-in">Walk-in price <span className="font-normal text-gray-500">(optional)</span></Label>
                  <div className="flex h-10 w-28 items-center rounded-md border border-input px-2">
                    <span className="text-sm text-gray-500">€</span>
                    <input
                      id="slot-walk-in"
                      type="number"
                      min={0}
                      step="0.5"
                      value={form.walkInPrice}
                      placeholder="e.g. 25.00"
                      onChange={(event) => setForm((current) => ({ ...current, walkInPrice: event.target.value }))}
                      className="w-full bg-transparent pl-1 text-sm outline-none placeholder:text-gray-400"
                      data-testid="slot-walk-in"
                    />
                  </div>
                  <p className="text-xs leading-relaxed text-gray-500">Shown crossed out next to your Great price.</p>
                </div>
              )}

              {form.ticketType !== "free" && (
                <div className="space-y-1">
                  <Label>Refund policy</Label>
                  <div className="flex gap-1 rounded-xl bg-[#EEEBFF] p-1" role="radiogroup" aria-label="Refund policy">
                    {SLOT_REFUND_POLICIES.map((policy) => (
                      <button
                        key={policy.id}
                        type="button"
                        role="radio"
                        aria-checked={form.refundPolicy === policy.id}
                        onClick={() => setForm((current) => ({
                          ...current,
                          refundPolicy: policy.id,
                          refundHours: current.refundHours.trim() ? current.refundHours : String(SLOT_REFUND_HOURS_DEFAULT),
                        }))}
                        className={`flex-1 rounded-[9px] px-1 py-2 text-center text-xs ${form.refundPolicy === policy.id ? "bg-white font-extrabold text-[#4326E6] shadow-sm" : "font-semibold text-gray-800"}`}
                        data-testid={`slot-refund-${policy.id}`}
                      >
                        {policy.label}
                      </button>
                    ))}
                  </div>
                  {form.refundPolicy === "flexible" ? (
                    <p className="flex flex-wrap items-center gap-1 text-xs text-gray-700" data-testid="slot-refund-flexible">
                      Refund if cancelled at least
                      <Input
                        type="number"
                        min={1}
                        max={SLOT_REFUND_HOURS_MAX}
                        value={form.refundHours}
                        onChange={(event) => setForm((current) => ({ ...current, refundHours: event.target.value }))}
                        className="h-8 w-16"
                        aria-label="Hours before the start"
                        data-testid="slot-refund-hours"
                      />
                      hours before the start.
                    </p>
                  ) : (
                    <p className="text-xs leading-relaxed text-gray-500">
                      No refund when a participant cancels or doesn't show up. If you cancel a date, everyone on it is refunded.
                    </p>
                  )}
                </div>
              )}

              <div className="space-y-1">
                <Label htmlFor="slot-house-rules">House rules <span className="font-normal text-gray-500">(optional)</span></Label>
                <Textarea
                  id="slot-house-rules"
                  value={form.houseRules}
                  maxLength={SLOT_HOUSE_RULES_MAX}
                  placeholder={venue?.houseRules?.trim() || SLOT_HOUSE_RULES_EXAMPLE}
                  onChange={(event) => setForm((current) => ({ ...current, houseRules: event.target.value }))}
                  className="min-h-[64px] placeholder:text-gray-400"
                  data-testid="slot-house-rules"
                />
                <p className="text-xs leading-relaxed text-gray-500">
                  Shown on the slot, at checkout and in the emails. Empty: your venue's house rules.
                </p>
              </div>

              <div className="space-y-1">
                <Label htmlFor="slot-cutoff">Booking cut-off <span className="font-normal text-gray-500">(optional)</span></Label>
                <p className="flex flex-wrap items-center gap-1 text-xs text-gray-700">
                  No bookings in the last
                  <Input
                    id="slot-cutoff"
                    type="number"
                    min={0}
                    max={SLOT_CUTOFF_HOURS_MAX}
                    value={form.cutoffHours}
                    placeholder="e.g. 2"
                    onChange={(event) => setForm((current) => ({ ...current, cutoffHours: event.target.value }))}
                    className="h-8 w-20 placeholder:text-gray-400"
                    data-testid="slot-cutoff"
                  />
                  hours before the start.
                </p>
                <p className="text-xs leading-relaxed text-gray-500">Empty: people can book until it starts.</p>
              </div>

              {/* Optional paid extras from the venue's own add-on catalog. */}
              <div className="space-y-1" data-testid="slot-addons">
                <Label>Add-ons <span className="font-normal text-gray-500">(optional)</span></Label>
                {catalog.length === 0 ? (
                  <p className="text-xs leading-relaxed text-gray-500">
                    You have no add-ons yet. Add them, for example a coffee, under Add-ons in your{" "}
                    <a href={`/venue-profile-setup?edit=${encodeURIComponent(venueId)}`} className="font-semibold text-primary underline">venue profile</a>.
                  </p>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    {catalog.map((item) => {
                      const checked = form.addonIds.includes(item.id);
                      return (
                        <label key={item.id} className="flex items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => setForm((current) => ({
                              ...current,
                              addonIds: checked ? current.addonIds.filter((id) => id !== item.id) : [...current.addonIds, item.id],
                            }))}
                            className="h-4 w-4 accent-[#4326E6]"
                            data-testid={`slot-addon-${item.id}`}
                          />
                          <span>{item.name}</span>
                          <span className="text-gray-500">{formatSlotPrice(item.venuePrice)}</span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>

              <div>
                <p className="mb-1.5 text-[11px] font-extrabold uppercase tracking-wider text-gray-500">How it shows in the Events stack</p>
                <div className="overflow-hidden rounded-2xl border" data-testid="slot-preview">
                  {form.photoUrl ? (
                    <PhotoPreview
                      src={form.photoUrl}
                      alt=""
                      onRemove={() => setForm((current) => ({ ...current, photoUrl: "" }))}
                      className="h-32 w-full rounded-none"
                    />
                  ) : (
                    <SharedPhotoUpload
                      onUploadComplete={(url) => setForm((current) => ({ ...current, photoUrl: absoluteUrl(url) }))}
                      maxFileSize={10 * 1024 * 1024}
                      multiple={false}
                      className="rounded-none border-0"
                    >
                      {previewPhoto ? (
                        <div className="relative">
                          <img src={previewPhoto} alt="" className="h-32 w-full object-cover" />
                          <span className="absolute bottom-2 right-2 rounded-full bg-white/90 px-3 py-1 text-xs font-extrabold text-primary">+ Add photo</span>
                        </div>
                      ) : (
                        <AddPhotoSlot>+ Add photo</AddPhotoSlot>
                      )}
                    </SharedPhotoUpload>
                  )}
                  <div className="space-y-1 p-3">
                    <p className="font-extrabold">{form.title.trim() || "Title"}</p>
                    {form.description.trim() && <p className="line-clamp-2 text-xs text-gray-700">{form.description.trim()}</p>}
                    <p className="text-xs text-gray-600">
                      {[
                        repeatingEdit && editing ? formatSlotDays(editing.weekdays) : formatSlotDay(form.date),
                        `${form.from} to ${form.to}`,
                        venue?.name,
                        form.length === "whole" ? `${spotsCount} ${spotsCount === 1 ? "spot" : "spots"}` : formatSlotLength(formMinutes(form)),
                      ].filter(Boolean).join(" · ")}
                    </p>
                    {chosenAddons.length > 0 && (
                      <p className="text-xs text-gray-500">Add {chosenAddons.map((item) => `${item.name} ${formatSlotPrice(item.venuePrice)}`).join(", ")}</p>
                    )}
                    {previewCutoff && <p className="text-xs text-gray-500" data-testid="slot-preview-cutoff">{previewCutoff}</p>}
                    <div className="flex items-center justify-between pt-1">
                      <span className="text-sm font-extrabold">
                        {previewWalkIn && (
                          <s className="mr-1.5 font-semibold text-gray-400" data-testid="slot-preview-walk-in">{previewWalkIn}</s>
                        )}
                        {previewPrice}
                      </span>
                      <span className="rounded-full bg-primary px-4 py-1.5 text-sm font-extrabold text-white">Book</span>
                    </div>
                  </div>
                </div>
                <p className="mt-1 text-xs text-gray-500">The photo is optional. Without one, the card shows your venue photo.</p>
              </div>
            </>
          )}

          {overlap && (
            <div className="space-y-2 rounded-xl border border-[#F5C26B] bg-[#FFF8EA] p-3 text-sm" role="alert" data-testid="slot-overlap">
              <p className="font-semibold text-[#8A5A00]">
                This time overlaps {overlap.list[0].slot.title} ({overlap.list[0].slot.startTime} to {overlap.list[0].slot.endTime}) on{" "}
                {formatSlotDay(overlap.list[0].day)}
                {overlap.list.length > 1 ? ` and ${overlap.list.length - 1} more` : ""}.
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => submit(overlap.status, true)}
                  disabled={save.isPending}
                  className="h-9 flex-1 rounded-xl bg-primary text-xs font-extrabold text-white disabled:opacity-50"
                  data-testid="slot-overlap-keep"
                >
                  Keep both
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setOverlap(null);
                    fromRef.current?.focus();
                  }}
                  className="h-9 flex-1 rounded-xl border border-gray-300 bg-white text-xs font-extrabold"
                  data-testid="slot-overlap-change"
                >
                  Change the time
                </button>
              </div>
            </div>
          )}

          {problem && <p className="text-sm text-red-600" role="alert">{problem}</p>}
          {editing && (
            <p className="text-xs text-gray-500">
              {slotLastUpdated(editing)}{repeatingEdit ? " · Changes every week of this slot. To change one date only, use Edit this date above." : ""}
            </p>
          )}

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
                  onClick={() => submit("draft")}
                  className="h-11 flex-1 rounded-2xl border border-gray-300 text-sm font-extrabold disabled:opacity-50"
                  data-testid="slot-save-draft"
                >
                  Save as draft
                </button>
                <button
                  type="button"
                  disabled={save.isPending}
                  onClick={() => submit("published")}
                  className="h-11 flex-1 rounded-2xl bg-primary text-sm font-extrabold text-white disabled:opacity-50"
                  data-testid="slot-open"
                >
                  Publish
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
                    const at = eventDayAndTimes(event);
                    return (
                      <tr key={key} className="border-t" data-testid="schedule-event-row">
                        <td className="py-2">{at ? `${formatSlotDay(at.day)} ${eventTimesLine(at)}` : event.when}</td>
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
                  const next = nextSlotDateFrom(slot, today, clock);
                  const expires = slotExpiresOn(slot);
                  const expiringSoon = slot.status === "published" && !!expires && expires <= addDays(today, 7);
                  return (
                    <tr key={key} className="border-t" data-testid="schedule-row">
                      <td className="py-2">
                        {slotIsSingleDate(slot) ? formatSlotDay(slot.startsOn) : `${formatSlotDays(slot.weekdays)}${next ? `, next ${formatSlotDay(next.day)}` : ""}`} {next && !slotIsSingleDate(slot) ? next.slot.startTime : slot.startTime}
                        {slot.repeatForever && <span className="block text-[11px] text-gray-500">{formatRepeat(1, true)}</span>}
                      </td>
                      <td className="py-2">
                        <span className="font-semibold">{slot.title}</span>
                        {formatSlotLength(slot.slotMinutes) && (
                          <span className="block text-[11px] text-gray-500">{formatSlotLength(slot.slotMinutes)}, {slot.spots} spots each</span>
                        )}
                        {/* What the venue gets per booking and when (La Huella, 10 Dec), with its own fee (point 122.8). */}
                        {feeSettings && (
                          <span className="block text-[11px] text-gray-500" data-testid="slot-payout-line">{slotPayout(slot, { feeSettings }).line}</span>
                        )}
                      </td>
                      <td className="py-2">
                        {slot.spots}
                        {bookedCount(slot) > 0 && <span className="block text-[11px] font-semibold text-[#1F7A4D]">{bookedCount(slot)} booked</span>}
                      </td>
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
                        <button type="button" onClick={() => editSlot(slot, next?.day ?? slot.startsOn)} className="text-xs font-extrabold text-primary">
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
          for 30 days expires and leaves Events until you press Still open. A weekly slot people pay for online, or one
          that repeats with no end date, stays open.
        </p>
      </div>

      {/* ── Your usual terms (Slot 6) ── */}
      {venueId && <VenueUsualTerms venueId={venueId} />}

      <BookedPeopleDialog
        open={!!bookedGuard}
        title={bookedGuard?.kind === "block" ? "Block this day?" : "Take this slot down?"}
        message={bookedGuard?.message || ""}
        affected={bookedGuard?.affected ?? []}
        confirmLabel={bookedGuard?.kind === "block" ? "Block and refund everyone" : "Take down and refund everyone"}
        pending={change.isPending || save.isPending}
        onConfirm={() => bookedGuard?.retry()}
        onClose={() => setBookedGuard(null)}
      />
    </div>
  );
}
