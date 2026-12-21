import { useEffect } from "react";
import { Link, useLocation, useParams, useSearch } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Check, ChevronLeft, ChevronRight, Mail, QrCode, UserX } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { apiRequest, readableError } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { VenueShell } from "@/components/dashboard/VenueShell";
import { slotGuestListPath, type SlotAttendance, type SlotGuestCounts, type SlotGuestStatus } from "@shared/slotBookingNotes";

type Guest = {
  id: string;
  bookingId: string | null;
  name: string;
  email: string | null;
  people: number;
  ticketName: string | null;
  addons: string;
  amount: number;
  status: SlotGuestStatus;
  statusLabel: string;
  attendance: SlotAttendance | null;
  test: boolean;
  bookedAt: string | null;
};

type GuestTime = {
  startTime: string;
  endTime: string;
  experienceId: string | null;
  checkInPath: string | null;
  counts: SlotGuestCounts;
  guests: Guest[];
  /** From when its guests can be checked in (an hour before the start), and marked no-show (the start). */
  checkInFrom?: string;
  noShowFrom?: string;
};

/** Has this moment come? A time without one is open. */
const reached = (at: string | undefined, now: number) => !at || Date.parse(at) <= now;

type GuestList = {
  slot: { id: string; title: string; startTime: string; endTime: string; spots: number; refundPolicy: string; refundHours: number | null; houseRules: string | null };
  venue: { id: string; name: string; city: string | null };
  day: string;
  dayLabel: string;
  cancelled: boolean;
  times: GuestTime[];
  counts: SlotGuestCounts;
  dates: Array<{ day: string; label: string; booked: number }>;
};

const STATUS_CLASS: Record<SlotGuestStatus, string> = {
  booked: "bg-emerald-100 text-emerald-800",
  cancelled_kept: "bg-amber-100 text-amber-900",
  cancelled_refunded: "bg-gray-100 text-gray-600",
  cancelled: "bg-gray-100 text-gray-600",
};

const euro = (value: number) => `€${(Number(value) || 0).toFixed(2)}`;

/**
 * The guest list of one slot date (Tim, 122.7), opened from Schedule: who
 * booked each time, with full name and email (venues copy these into their own
 * system by hand for now), people, add-ons, what they paid and where the
 * booking stands. Each guest is checked in or marked no-show with one tap,
 * tapped again to undo; the QR scanner for the time is one tap away. A
 * no-show changes nothing about money: it is paid out and never refunded.
 */
export default function VenueSlotGuests() {
  return (
    <VenueShell>
      <VenueSlotGuestsContent />
    </VenueShell>
  );
}

function VenueSlotGuestsContent() {
  const { slotId } = useParams<{ slotId: string }>();
  const search = useSearch();
  const params = new URLSearchParams(search);
  const day = params.get("day") || "";
  const focusTime = params.get("time") || "";
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const queryKey = [`/api/venue-open-slots/${slotId}/guests`, { day }];
  const { data, isLoading, error } = useQuery<GuestList>({ queryKey, enabled: !!slotId && !!day, refetchInterval: 30_000 });

  const mark = useMutation({
    mutationFn: async ({ bookingId, status }: { bookingId: string; status: SlotAttendance }) =>
      (await apiRequest("PATCH", `/api/bookings/${bookingId}/attendance`, { status })).json(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey }),
    onError: (err: unknown) => toast({ title: "Could not save that", description: readableError(err), variant: "destructive" }),
  });

  // Opened for one time: bring it into view.
  useEffect(() => {
    if (!data || !focusTime) return;
    document.getElementById(`guests-${focusTime.replace(":", "")}`)?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [data, focusTime]);

  const back = (
    <Button variant="ghost" size="sm" onClick={() => navigate("/venue-dashboard?tab=schedule")} data-testid="guests-back">
      <ArrowLeft className="mr-1 h-4 w-4" /> Schedule
    </Button>
  );

  if (!day) {
    return <div className="py-16 text-center text-gray-500">Pick a date in Schedule to see its guests.</div>;
  }
  if (isLoading) {
    return <div className="py-16 text-center text-gray-500">Loading the guest list…</div>;
  }
  if (error || !data) {
    return (
      <div className="mx-auto max-w-xl px-4 py-16 text-center">
        <p className="text-gray-700">This guest list is not available to your account.</p>
        <div className="mt-4">{back}</div>
      </div>
    );
  }

  const index = data.dates.findIndex((entry) => entry.day === data.day);
  const previous = index > 0 ? data.dates[index - 1] : index === -1 ? [...data.dates].reverse().find((entry) => entry.day < data.day) : undefined;
  const next = index >= 0 ? data.dates[index + 1] : data.dates.find((entry) => entry.day > data.day);
  const go = (to: string) => navigate(slotGuestListPath(data.slot.id, to));

  return (
    <div className="max-w-4xl space-y-5" data-testid="venue-slot-guests">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {back}
        <div className="flex items-center gap-1">
          <Button variant="outline" size="sm" disabled={!previous} onClick={() => previous && go(previous.day)} aria-label="Earlier date" data-testid="guests-previous-date">
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <span className="min-w-[7rem] text-center text-sm font-semibold">{data.dayLabel}</span>
          <Button variant="outline" size="sm" disabled={!next} onClick={() => next && go(next.day)} aria-label="Later date" data-testid="guests-next-date">
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <div>
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Guests: {data.slot.title}</h1>
        <div className="mt-1 text-sm text-gray-600">
          {data.dayLabel} · {data.venue.name}
          {data.cancelled && <Badge className="ml-2 bg-red-100 text-red-800" data-testid="guests-date-cancelled">Date cancelled</Badge>}
        </div>
      </div>

      <div className="grid grid-cols-3 gap-3" data-testid="guests-counts">
        {[
          { label: "Booked", value: data.counts.booked, tone: "text-gray-900 dark:text-white" },
          { label: "Checked in", value: data.counts.checkedIn, tone: "text-emerald-700" },
          { label: "No-show", value: data.counts.noShow, tone: "text-red-700" },
        ].map((tile) => (
          <Card key={tile.label}>
            <CardContent className="p-3 text-center">
              <p className={`text-2xl font-bold ${tile.tone}`}>{tile.value}</p>
              <p className="text-xs text-gray-500">{tile.label}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      {data.times.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-gray-500" data-testid="guests-empty">
            Nobody has booked this date yet. New bookings appear here by themselves, and you get an email for each one.
          </CardContent>
        </Card>
      ) : (
        data.times.map((time) => {
          const now = Date.now();
          const checkInOpen = reached(time.checkInFrom, now);
          const noShowOpen = reached(time.noShowFrom, now);
          return (
            <section key={time.startTime} id={`guests-${time.startTime.replace(":", "")}`} className="space-y-2" data-testid={`guests-time-${time.startTime}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-bold">
                  {time.startTime} to {time.endTime}
                  <span className="ml-2 text-sm font-normal text-gray-500">
                    {time.counts.booked} booked · {time.counts.checkedIn} checked in · {time.counts.noShow} no-show
                  </span>
                </h2>
                {time.checkInPath && (
                  <Link href={`${time.checkInPath}?back=${encodeURIComponent(slotGuestListPath(data.slot.id, data.day, time.startTime))}`}>
                    <Button variant="outline" size="sm" data-testid={`guests-scan-${time.startTime}`}>
                      <QrCode className="mr-1 h-4 w-4" /> Scan tickets
                    </Button>
                  </Link>
                )}
              </div>
              {!noShowOpen && time.guests.some((guest) => guest.status === "booked" && guest.bookingId) && (
                <p className="text-xs text-gray-500" data-testid={`guests-not-yet-${time.startTime}`}>
                  Check-in opens 1 hour before {time.startTime}; a no-show can be marked once it has started.
                </p>
              )}
              <div className="divide-y rounded-lg border bg-white dark:bg-gray-900">
                {time.guests.map((guest) => {
                  const live = guest.status === "booked";
                  return (
                    <div key={guest.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-3" data-testid={`guest-row-${guest.id}`}>
                      <div className={`min-w-0 flex-1 basis-56 ${live ? "" : "text-gray-400"}`}>
                        <div className="font-semibold">
                          {guest.name}
                          {guest.people > 1 && <span className="ml-1 text-sm font-normal text-gray-500">× {guest.people}</span>}
                          {guest.test && <Badge variant="outline" className="ml-2 text-[10px]">Test, not paid out</Badge>}
                        </div>
                        {guest.email && (
                          <a href={`mailto:${guest.email}`} className="flex items-center gap-1 truncate text-sm text-[#4326E6] hover:underline" data-testid={`guest-email-${guest.id}`}>
                            <Mail className="h-3.5 w-3.5 shrink-0" /> {guest.email}
                          </a>
                        )}
                        <p className="text-xs text-gray-500">
                          {[guest.addons ? `Add-ons: ${guest.addons}` : "", guest.bookingId ? `Paid ${euro(guest.amount)}` : "Free spot"].filter(Boolean).join(" · ")}
                        </p>
                      </div>
                      <Badge className={STATUS_CLASS[guest.status]} data-testid={`guest-status-${guest.id}`}>{guest.statusLabel}</Badge>
                      {live && guest.bookingId && guest.attendance ? (
                        <div className="flex gap-1">
                          <Button
                            size="sm"
                            variant={guest.attendance === "attended" ? "default" : "outline"}
                            className={guest.attendance === "attended" ? "bg-emerald-600 hover:bg-emerald-700" : ""}
                            disabled={mark.isPending || (guest.attendance !== "attended" && !checkInOpen)}
                            onClick={() => mark.mutate({ bookingId: guest.bookingId!, status: guest.attendance === "attended" ? "unknown" : "attended" })}
                            aria-pressed={guest.attendance === "attended"}
                            data-testid={`guest-checked-in-${guest.id}`}
                          >
                            <Check className="mr-1 h-4 w-4" /> Checked in
                          </Button>
                          <Button
                            size="sm"
                            variant={guest.attendance === "no_show" ? "destructive" : "outline"}
                            disabled={mark.isPending || (guest.attendance !== "no_show" && !noShowOpen)}
                            onClick={() => mark.mutate({ bookingId: guest.bookingId!, status: guest.attendance === "no_show" ? "unknown" : "no_show" })}
                            aria-pressed={guest.attendance === "no_show"}
                            data-testid={`guest-no-show-${guest.id}`}
                          >
                            <UserX className="mr-1 h-4 w-4" /> No-show
                          </Button>
                        </div>
                      ) : live ? (
                        <span className="text-xs text-gray-400">No check-in for free spots</span>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })
      )}

      {data.slot.houseRules && (
        <Card>
          <CardContent className="p-4 text-sm">
            <p className="font-semibold">Your house rules, as guests see them</p>
            <p className="mt-1 whitespace-pre-line text-gray-600" data-testid="guests-house-rules">{data.slot.houseRules}</p>
          </CardContent>
        </Card>
      )}
      <p className="text-xs text-gray-500">
        Tap Checked in or No-show; tap it again to undo. A no-show is paid out like any other booking and never refunded. Updates every 30 seconds.
      </p>
    </div>
  );
}
