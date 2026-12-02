import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { apiRequest, readableError } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Chip, primaryButton, secondaryButton } from "@/components/profiles/ProfileBits";
import {
  SLOT_OPEN_TO,
  SLOT_REPEAT_OPTIONS,
  SLOT_WEEKDAYS,
  formatRepeat,
  formatSlotDays,
  localToday,
  openSlotInputSchema,
  slotSummary,
  type OpenSlot,
} from "@shared/venueOpenSlots";

/**
 * A venue opens a slot on one sheet (Tim, 2 Dec, board PF4): what, days, from
 * and to, spots, price per person, who it is open to and how many weeks, with
 * the card it will show as underneath. Published slots appear on the venue
 * page and in Venues with a Book button.
 */

type VenueOption = { id: string; name: string; approved?: boolean | null };
type MySlot = OpenSlot & { venueName?: string };

const pill = (active: boolean) =>
  `inline-flex h-[34px] items-center rounded-full px-3 text-[13px] font-extrabold ${
    active ? "bg-primary text-white" : "border border-gray-300 bg-white text-gray-950 dark:bg-gray-900 dark:text-white"
  }`;

function emptyForm(venueId: string) {
  return {
    venueId,
    title: "",
    weekdays: [] as string[],
    startTime: "09:00",
    endTime: "18:00",
    spots: "4",
    pricePerPerson: "",
    openTo: ["bookings"] as string[],
    startsOn: localToday(),
    repeatWeeks: 4,
  };
}

export function VenueOpenSlots({ venues }: { venues: VenueOption[] }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(() => emptyForm(venues[0]?.id || ""));
  const [problem, setProblem] = useState<string | null>(null);

  const { data: mine = [] } = useQuery<MySlot[]>({ queryKey: ["/api/venue-open-slots/mine"] });

  const venueName = venues.find((venue) => venue.id === form.venueId)?.name || "Your venue";
  const toggle = (key: "weekdays" | "openTo", id: string) =>
    setForm((current) => {
      const has = current[key].includes(id);
      let next = has ? current[key].filter((entry) => entry !== id) : [...current[key], id];
      if (key === "openTo") {
        if (id === "bookings" && !has) next = ["bookings"];
        else if (id !== "bookings") next = next.filter((entry) => entry !== "bookings");
        if (!next.length) next = ["bookings"];
      }
      return { ...current, [key]: next };
    });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/venue-open-slots/mine"] });
    queryClient.invalidateQueries({ queryKey: ["/api/venue-open-slots"] });
  };

  const save = useMutation({
    mutationFn: async (status: "published" | "draft") => {
      const payload = { ...form, pricePerPerson: form.pricePerPerson === "" ? null : form.pricePerPerson, status };
      const parsed = openSlotInputSchema.safeParse(payload);
      if (!parsed.success) throw new Error(parsed.error.issues[0]?.message || "Check the slot details");
      const res = await apiRequest("POST", "/api/venue-open-slots", payload);
      return res.json();
    },
    onSuccess: (_slot, status) => {
      refresh();
      toast({
        title: status === "published" ? "Slot published" : "Draft saved",
        description: status === "published" ? "It shows on your venue page and in Venues." : "Publish it when you're ready.",
      });
      setOpen(false);
      setForm(emptyForm(venues[0]?.id || ""));
      setProblem(null);
    },
    onError: (error) => setProblem(readableError(error, "Could not save that slot")),
  });

  const change = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) => (await apiRequest("PATCH", `/api/venue-open-slots/${id}`, { status })).json(),
    onSuccess: refresh,
    onError: (error) => toast({ title: "Could not change that slot", description: readableError(error), variant: "destructive" }),
  });

  const preview = {
    title: form.title.trim() || "What you are opening",
    startTime: form.startTime,
    endTime: form.endTime,
    spots: Number(form.spots) || 0,
    pricePerPerson: form.pricePerPerson === "" ? null : form.pricePerPerson,
    currency: "EUR",
  };

  return (
    <div className="space-y-3 rounded-2xl border bg-white p-4 dark:bg-gray-900" data-testid="venue-open-slots">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-lg font-extrabold">Open slots</h3>
          <p className="text-sm text-gray-600 dark:text-gray-400">Times people can book a spot, shown on your venue page with a Book button.</p>
        </div>
        <button type="button" className={`${primaryButton} h-10 flex-none text-sm`} onClick={() => setOpen(true)} disabled={!venues.length} data-testid="button-open-slot">
          <Plus className="mr-1 h-4 w-4" /> Open a slot
        </button>
      </div>

      {mine.length === 0 ? (
        <p className="text-sm text-gray-500">No open slots yet.</p>
      ) : (
        <ul className="space-y-2">
          {mine.map((slot) => (
            <li key={slot.id} className="flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-sm" data-testid={`my-slot-${slot.id}`}>
              <div className="min-w-0 flex-1">
                <b className="block truncate">{slot.venueName ? `${slot.venueName} · ` : ""}{formatSlotDays(slot.weekdays)}</b>
                <span className="block truncate text-xs text-gray-600">{slotSummary(slot)} · {formatRepeat(slot.repeatWeeks)} from {slot.startsOn}</span>
              </div>
              <Chip tone={slot.status === "published" ? "green" : "muted"}>{slot.status === "published" ? "Live" : "Draft"}</Chip>
              {slot.status === "draft" && (
                <button type="button" className="text-xs font-bold text-primary" onClick={() => change.mutate({ id: slot.id, status: "published" })}>Publish</button>
              )}
              <button type="button" className="text-xs font-bold text-gray-500" onClick={() => change.mutate({ id: slot.id, status: "withdrawn" })}>Withdraw</button>
            </li>
          ))}
        </ul>
      )}

      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="bottom" className="max-h-[92vh] overflow-y-auto rounded-t-3xl sm:mx-auto sm:max-w-lg" data-testid="open-slot-sheet">
          <SheetHeader className="text-left">
            <SheetTitle>Open a slot</SheetTitle>
            <SheetDescription>One sheet. Your venue details are already filled in. Add more later.</SheetDescription>
          </SheetHeader>

          <div className="mt-4 space-y-4">
            {venues.length > 1 && (
              <div className="space-y-1">
                <Label htmlFor="slot-venue">Venue</Label>
                <select id="slot-venue" className="h-11 w-full rounded-xl border bg-white px-3 text-sm dark:bg-gray-900" value={form.venueId} onChange={(event) => setForm({ ...form, venueId: event.target.value })}>
                  {venues.map((venue) => <option key={venue.id} value={venue.id}>{venue.name}</option>)}
                </select>
              </div>
            )}
            <div className="space-y-1">
              <Label htmlFor="slot-title">What are you opening</Label>
              <Input id="slot-title" placeholder="Day pass · coworking" value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} data-testid="input-slot-title" />
            </div>
            <div className="space-y-1.5">
              <p className="text-xs font-extrabold uppercase tracking-wider text-gray-500">Days</p>
              <div className="flex flex-wrap gap-1.5">
                {SLOT_WEEKDAYS.map((day) => (
                  <button key={day.id} type="button" className={pill(form.weekdays.includes(day.id))} aria-pressed={form.weekdays.includes(day.id)} onClick={() => toggle("weekdays", day.id)}>
                    {day.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label htmlFor="slot-from">From</Label>
                <Input id="slot-from" type="time" value={form.startTime} onChange={(event) => setForm({ ...form, startTime: event.target.value })} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="slot-to">To</Label>
                <Input id="slot-to" type="time" value={form.endTime} onChange={(event) => setForm({ ...form, endTime: event.target.value })} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="slot-spots">Spots</Label>
                <Input id="slot-spots" type="number" inputMode="numeric" min={1} value={form.spots} onChange={(event) => setForm({ ...form, spots: event.target.value })} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="slot-price">Price per person (€)</Label>
                <Input id="slot-price" type="number" inputMode="decimal" min={0} placeholder="0 = free" value={form.pricePerPerson} onChange={(event) => setForm({ ...form, pricePerPerson: event.target.value })} />
              </div>
            </div>
            <div className="space-y-1.5">
              <p className="text-xs font-extrabold uppercase tracking-wider text-gray-500">Open to</p>
              <div className="flex flex-wrap gap-1.5">
                {SLOT_OPEN_TO.map((entry) => (
                  <button key={entry.id} type="button" className={pill(form.openTo.includes(entry.id))} aria-pressed={form.openTo.includes(entry.id)} onClick={() => toggle("openTo", entry.id)}>
                    {entry.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label htmlFor="slot-start">First week from</Label>
                <Input id="slot-start" type="date" min={localToday()} value={form.startsOn} onChange={(event) => setForm({ ...form, startsOn: event.target.value })} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="slot-repeat">Repeat</Label>
                <select id="slot-repeat" className="h-10 w-full rounded-md border bg-white px-3 text-sm dark:bg-gray-900" value={form.repeatWeeks} onChange={(event) => setForm({ ...form, repeatWeeks: Number(event.target.value) })}>
                  {SLOT_REPEAT_OPTIONS.map((weeks) => <option key={weeks} value={weeks}>{formatRepeat(weeks)}</option>)}
                </select>
              </div>
            </div>

            <div className="space-y-1.5">
              <p className="text-xs font-extrabold uppercase tracking-wider text-gray-500">Preview</p>
              <div className="flex flex-col gap-2 rounded-[14px] border bg-white px-3.5 py-3 dark:bg-gray-900" data-testid="slot-preview">
                <div className="flex justify-between gap-2">
                  <b className="truncate text-[15px]">{venueName}</b>
                  {form.weekdays.length > 0 && <Chip tone="green">Open {formatSlotDays(form.weekdays)}</Chip>}
                </div>
                <p className="text-[13px] text-gray-600 dark:text-gray-400">{slotSummary(preview)}</p>
              </div>
            </div>

            {problem && <p className="text-sm font-bold text-red-600" role="alert">{problem}</p>}

            <div className="flex gap-2">
              <button type="button" className={primaryButton} disabled={save.isPending} onClick={() => save.mutate("published")} data-testid="button-publish-slot">Publish slot</button>
              <button type="button" className={secondaryButton} disabled={save.isPending} onClick={() => save.mutate("draft")} data-testid="button-save-slot-draft">Save draft</button>
            </div>
            {venues.some((venue) => venue.id === form.venueId && !venue.approved) && (
              <p className="text-xs text-gray-500">This venue isn't approved yet, so the slot shows once it is.</p>
            )}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
