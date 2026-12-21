import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest, readableError } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Textarea } from "@/components/ui/textarea";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

/**
 * One date of a slot in the venue's Schedule (Tim, 122.4): who is booked,
 * and "Cancel this date". Cancelling refunds everyone on that date in full,
 * whatever the refund policy, and tells them by email. A date whose class has
 * begun can't be cancelled any more.
 *
 * `inline`: inside the date's panel (SlotDateActions), which already says the
 * date, its time and how many are booked: only the button, the people and the
 * dialog, laid out in the panel's row of buttons.
 */

type DatePerson = { name: string; people: number; startTime: string; paid: boolean; amountLabel: string };

type SlotDateInfo = {
  slotId: string;
  day: string;
  when: string;
  status: "open" | "cancelled";
  cancelledAt: string | null;
  reason: string | null;
  past: boolean;
  /** Every time of the date has begun: it can't be cancelled any more. */
  started?: boolean;
  booked: number;
  people: DatePerson[];
  /** Cancelled earlier without a refund: cancelling the date refunds them too. */
  kept?: DatePerson[];
};

/** A date with bookings that taking a slot down or blocking a day would cancel. */
export type AffectedDate = {
  slotId: string;
  title: string;
  day: string;
  when: string;
  people: Array<DatePerson & { status: "booked" | "kept" }>;
};

/** The 409 the server answers when a change would leave bookings behind, or null. */
export function bookingsConflict(error: unknown): { message: string; affected: AffectedDate[] } | null {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  const match = /^409:\s*([\s\S]*)$/.exec(raw);
  if (!match) return null;
  try {
    const body = JSON.parse(match[1]);
    if (body?.code !== "slot_has_bookings" || !Array.isArray(body.affected)) return null;
    return { message: String(body.message || ""), affected: body.affected };
  } catch {
    return null;
  }
}

function peopleLabel(count: number): string {
  return count === 1 ? "1 person" : `${count} people`;
}

export function SlotDateCancel({ slotId, slotTitle, day, inline = false }: { slotId: string; slotTitle: string; day: string; inline?: boolean }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [reason, setReason] = useState("");
  const dateKey = [`/api/venue-open-slots/${slotId}/dates/${day}`];
  const { data } = useQuery<SlotDateInfo>({ queryKey: dateKey, enabled: !!slotId && /^\d{4}-\d{2}-\d{2}$/.test(day), retry: false });

  const cancelDate = useMutation({
    mutationFn: async () => (await apiRequest("POST", `/api/venue-open-slots/${slotId}/dates/${day}/cancel`, { reason: reason.trim() || null })).json(),
    onSuccess: (result: any) => {
      setConfirmOpen(false);
      setReason("");
      toast({ title: "Date cancelled", description: result?.message || "Everyone booked is refunded in full." });
    },
    onError: (error) => {
      setConfirmOpen(false);
      toast({ title: "Could not cancel that date", description: readableError(error), variant: "destructive" });
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: dateKey });
      queryClient.invalidateQueries({ queryKey: ["/api/venue-open-slots/mine"] });
      queryClient.invalidateQueries({ queryKey: ["/api/venue-open-slots"] });
    },
  });

  // Only a real answer for this date (another query may share the cache shape).
  if (!data || typeof data !== "object" || !data.when) return null;
  const people = Array.isArray(data.people) ? data.people : [];
  const kept = Array.isArray(data.kept) ? data.kept : [];
  const booked = Number(data.booked) || 0;

  if (data.status === "cancelled") {
    return (
      <div className={`rounded-xl bg-[#FDECEC] px-3 py-2 text-xs text-[#9B1C1C]${inline ? " basis-full" : ""}`} data-testid="slot-date-cancelled">
        <b>{data.when}</b> is cancelled. Everyone who was booked is refunded in full.
        {data.reason ? ` Reason: ${data.reason}` : ""}
      </div>
    );
  }
  if (data.past) return null;

  const button = data.started ? null : (
    <button
      type="button"
      onClick={() => setConfirmOpen(true)}
      className="rounded-full border border-red-200 bg-white px-3 py-1 font-extrabold text-red-600 hover:bg-red-50"
      data-testid="slot-date-cancel"
    >
      Cancel this date
    </button>
  );
  const list = (people.length > 0 || kept.length > 0) && (
    <ul className={`space-y-0.5 text-gray-600${inline ? " basis-full" : ""}`} data-testid="slot-date-people">
      {people.map((person, index) => (
        <li key={`${person.name}-${index}`}>
          {person.startTime} · {person.name}{person.people > 1 ? ` (${person.people})` : ""}{person.paid ? ` · paid ${person.amountLabel}` : ""}
        </li>
      ))}
      {kept.map((person, index) => (
        <li key={`kept-${person.name}-${index}`} className="text-gray-500" data-testid="slot-date-kept">
          {person.startTime} · {person.name}{person.people > 1 ? ` (${person.people})` : ""} · cancelled without a refund, {person.amountLabel} kept
        </li>
      ))}
    </ul>
  );
  const keptLine = kept.length > 0
    ? ` ${kept.length === 1 ? "1 person who cancelled" : `${kept.length} people who cancelled`} earlier without a refund ${kept.length === 1 ? "gets" : "get"} their money back too.`
    : "";
  const dialog = (
    <AlertDialog open={confirmOpen} onOpenChange={(next) => { if (!cancelDate.isPending) setConfirmOpen(next); }}>
      <AlertDialogContent className="w-[calc(100%-2rem)] rounded-lg" data-testid="dialog-cancel-slot-date">
        <AlertDialogHeader className="text-left">
          <AlertDialogTitle>Cancel {slotTitle} on {data.when}?</AlertDialogTitle>
          <AlertDialogDescription data-testid="text-cancel-slot-date">
            {booked > 0
              ? `${peopleLabel(booked)} ${booked === 1 ? "is booked and gets" : "are booked. All of them get"} a full refund, whatever the refund policy, and we tell ${booked === 1 ? "them" : "everyone"} by email.${keptLine} Nothing is paid out to you for this date.`
              : kept.length > 0
                ? `Nobody is booked any more.${keptLine} Nothing is paid out to you for this date.`
                : "Nobody has booked this date yet. It will no longer show in Events."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <Textarea
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          maxLength={500}
          placeholder="Reason for the participants (optional), e.g. The coach is ill"
          className="min-h-[64px] text-sm"
          data-testid="slot-date-cancel-reason"
        />
        <AlertDialogFooter>
          <AlertDialogCancel disabled={cancelDate.isPending}>Keep this date</AlertDialogCancel>
          <AlertDialogAction
            onClick={(event) => {
              event.preventDefault();
              cancelDate.mutate();
            }}
            disabled={cancelDate.isPending}
            className="bg-red-600 hover:bg-red-700"
            data-testid="slot-date-cancel-confirm"
          >
            {cancelDate.isPending ? "Cancelling…" : booked > 0 ? "Cancel and refund everyone" : "Cancel this date"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  // In the date's panel: the panel already says the date and who is booked.
  if (inline) {
    return (
      <>
        {button}
        {list}
        {dialog}
      </>
    );
  }

  return (
    <div className="space-y-2 rounded-xl border border-gray-200 px-3 py-2 text-xs" data-testid="slot-date-cancel-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>
          <b>This date:</b> {data.when} · {booked > 0 ? `${peopleLabel(booked)} booked` : "nobody booked yet"}
        </span>
        {button}
      </div>
      {list}
      {dialog}
    </div>
  );
}

/**
 * Before a slot is taken down or a day is blocked with people booked: the
 * dates and the people, and the venue confirms that they are all cancelled
 * and refunded in full.
 */
export function BookedPeopleDialog({
  open,
  title,
  message,
  affected,
  confirmLabel,
  pending,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  message: string;
  affected: AffectedDate[];
  confirmLabel: string;
  pending: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const total = affected.reduce(
    (sum, date) => sum + date.people.filter((person) => person.status === "booked").reduce((count, person) => count + person.people, 0),
    0,
  );
  return (
    <AlertDialog open={open} onOpenChange={(next) => { if (!next && !pending) onClose(); }}>
      <AlertDialogContent className="w-[calc(100%-2rem)] rounded-lg" data-testid="dialog-booked-people">
        <AlertDialogHeader className="text-left">
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>
            {message} {total > 0 ? `${peopleLabel(total)} in all, told by email.` : ""}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="max-h-64 space-y-2 overflow-y-auto text-sm" data-testid="booked-people-list">
          {affected.map((date) => (
            <div key={`${date.slotId}|${date.day}`}>
              <p className="font-semibold">{date.title} · {date.when}</p>
              <ul className="ml-3 text-xs text-gray-600">
                {date.people.map((person, index) => (
                  <li key={`${person.name}-${index}`}>
                    {person.startTime} · {person.name}{person.people > 1 ? ` (${person.people})` : ""}
                    {person.status === "kept" ? " · cancelled earlier without a refund, gets it back now" : person.paid ? ` · paid ${person.amountLabel}, refunded in full` : ""}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Keep the bookings</AlertDialogCancel>
          <AlertDialogAction
            onClick={(event) => {
              event.preventDefault();
              onConfirm();
            }}
            disabled={pending}
            className="bg-red-600 hover:bg-red-700"
            data-testid="booked-people-confirm"
          >
            {pending ? "Cancelling…" : confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
