import { useEffect, useMemo, useState } from "react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  formatSlotDay,
  formatSlotPrice,
  formatSlotTime,
  slotRequestMessage,
  type SlotDate,
} from "@shared/venueOpenSlots";
import { primaryButton } from "./ProfileBits";
import { useOpenDealRoom } from "./partnerActions";

/**
 * Book a spot on a venue's open slot. It sends the venue a booking request in
 * a deal room with the day, the time, the people and the price; the venue
 * confirms there. Nothing is charged here, and the sheet says so.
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
  const keyOf = (entry: SlotDate) => `${entry.slot.id}|${entry.day}`;
  const [selected, setSelected] = useState<string>(initialKey || (dates[0] ? keyOf(dates[0]) : ""));
  const [people, setPeople] = useState("1");
  const [note, setNote] = useState("");
  const { open: openRoom, pending } = useOpenDealRoom();

  useEffect(() => {
    if (open) setSelected(initialKey || (dates[0] ? keyOf(dates[0]) : ""));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialKey]);

  const choice = useMemo(() => dates.find((entry) => keyOf(entry) === selected) ?? dates[0], [dates, selected]);
  const max = Math.max(1, Number(choice?.slot.spots) || 1);
  const count = Math.min(max, Math.max(1, Math.floor(Number(people) || 1)));

  const send = async () => {
    if (!choice) return;
    const sent = await openRoom({
      subjectType: "open_event",
      subjectId: choice.slot.id,
      counterpartId: venue.createdBy,
      title: `${choice.slot.title} at ${venue.name}`,
      venueId: venue.id,
      message: slotRequestMessage(choice.slot, choice.day, count, note),
    });
    if (sent) onOpenChange(false);
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" className="max-h-[90vh] overflow-y-auto rounded-t-3xl sm:mx-auto sm:max-w-lg" data-testid="slot-book-sheet">
        <SheetHeader className="text-left">
          <SheetTitle>Book a spot</SheetTitle>
          <SheetDescription>
            {venue.name} gets your request and confirms it in a chat with you. Nothing is charged now.
          </SheetDescription>
        </SheetHeader>

        <div className="mt-4 space-y-4">
          <div className="space-y-2">
            <Label>Day</Label>
            <div className="flex flex-col gap-2">
              {dates.map((entry) => {
                const active = choice && keyOf(entry) === keyOf(choice);
                return (
                  <button
                    key={keyOf(entry)}
                    type="button"
                    onClick={() => setSelected(keyOf(entry))}
                    className={`flex items-center justify-between rounded-xl border px-3 py-2.5 text-left text-sm ${
                      active ? "border-primary bg-primary/10" : "bg-white dark:bg-gray-900"
                    }`}
                    aria-pressed={!!active}
                    data-testid={`slot-date-${keyOf(entry)}`}
                  >
                    <span>
                      <b className="block">{formatSlotDay(entry.day)} · {formatSlotTime(entry.slot)}</b>
                      <span className="text-xs text-gray-600 dark:text-gray-400">{entry.slot.title} · {entry.slot.spots} spots</span>
                    </span>
                    <b>{formatSlotPrice(entry.slot.pricePerPerson, entry.slot.currency)}</b>
                  </button>
                );
              })}
            </div>
          </div>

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
            <p className="text-xs text-gray-500">Up to {max} on this slot.</p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="slot-note">Anything the venue should know (optional)</Label>
            <Textarea id="slot-note" rows={2} value={note} onChange={(event) => setNote(event.target.value)} />
          </div>

          <button type="button" className={`${primaryButton} w-full`} onClick={send} disabled={!choice || pending} data-testid="button-send-slot-request">
            {pending ? "Sending…" : "Send booking request"}
          </button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
