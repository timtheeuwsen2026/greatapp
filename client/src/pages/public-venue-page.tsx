import { useEffect, useMemo, useState } from "react";
import { eventEndsAt } from "@shared/eventTime";
import { Link, useLocation, useParams } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Globe, Instagram, Mail, Phone, Plus } from "lucide-react";
import type { Experience, Venue } from "@shared/schema";
import { normalizeImageUrl } from "@/lib/utils";
import { useAuth } from "@/hooks/useAuth";
import { useAppMode } from "@/lib/appMode";
import { ReviewSummary } from "@/components/ReviewSummary";
import { EventRow } from "@/components/events/eventBits";
import { SlotPrice } from "@/components/events/SlotPrice";
import { slotPriceView } from "@shared/slotCards";
import {
  BookRow,
  ChipList,
  InfoCard,
  InfoRow,
  ProfileFrame,
  ProfileHeader,
  Section,
  WeekStrip,
  primaryButton,
  secondaryButton,
  smallButton,
} from "@/components/profiles/ProfileBits";
import { SlotBookSheet } from "@/components/profiles/SlotBookSheet";
import { useOpenDealRoom } from "@/components/profiles/partnerActions";
import {
  collabLabels,
  formatSlotDay,
  formatSlotTime,
  cityClock,
  cityToday,
  slotDaySummary,
  slotOccurrences,
  upcomingSlotDates,
  weekStrip,
  type ListedOpenSlot,
  type OpenSlot,
  type SlotDate,
} from "@shared/venueOpenSlots";
import { categoryLabels, groupSizeLabel, venueTypeLabel } from "@shared/partnerProfiles";
import { TRIP_LENGTH_PREFERENCES, VIBE_PREFERENCES, formatQuietSlots } from "@shared/partnerTaxonomy";

/**
 * A venue's public page (Tim, 2 Dec, board PF1): the same layout as an event
 * and as the community and brand pages — name and type on the left, a square
 * photo top right, then what you can book (open slots), when it is open, what
 * the venue is open to, what it is good for, and Book a spot / Collab at the
 * bottom. Every section comes from a field the venue filled in; an empty one
 * is left out.
 *
 * Participant mode (Tim, 11 Dec, point 2): someone who wants to train sees
 * the slots (time, price, spots, the minimum) and Book. "Open to collab", the
 * group details and Collab are for organisers: they show only "As organiser"
 * (the B2B mode). Signed out counts as a participant.
 */

function coverOf(venue: any): string | null {
  const fromJson = Array.isArray(venue?.coverImages) ? venue.coverImages.find((entry: any) => entry?.url)?.url : null;
  return venue?.coverImageUrl || fromJson || (venue?.galleryImages || [])[0] || venue?.logoUrl || null;
}

function shortDate(value: string): string {
  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

export default function PublicVenuePage() {
  const { slug } = useParams();
  const [, setLocation] = useLocation();
  const { user, isAuthenticated, isLoading: authLoading } = useAuth();
  const roles: string[] | null = authLoading ? null : isAuthenticated ? ((user as any)?.roles ?? []) : [];
  const { mode } = useAppMode(roles);
  // Any business role in use (point 91: the mode is the role, e.g. "creator").
  const asOrganiser = mode !== "participant";
  const { open: openRoom, pending: collabPending } = useOpenDealRoom();
  const [bookKey, setBookKey] = useState<string | null>(null);
  const [bookOpen, setBookOpen] = useState(false);
  // Book on a slot card in Events (Tim, 7 Dec) lands here as
  // ?slot=<id>&date=<YYYY-MM-DD>: Book a spot opens on that slot and day.
  const [linked] = useState(() => {
    const params = new URLSearchParams(typeof window === "undefined" ? "" : window.location.search);
    const slot = params.get("slot");
    return slot ? { slot, date: params.get("date") || "" } : null;
  });
  const [linkedOpened, setLinkedOpened] = useState(false);

  const { data: venue, isLoading, error } = useQuery<Venue>({
    queryKey: [`/api/v/${slug}`],
  });

  const { data: slots = [] } = useQuery<OpenSlot[]>({
    queryKey: ["/api/venue-open-slots", { venueId: venue?.id }],
    enabled: !!venue?.id,
  });

  const { data: allExperiences = [] } = useQuery<Experience[]>({
    queryKey: [`/api/venues/${venue?.id}/experiences`],
    enabled: !!venue?.id,
  });

  const today = cityToday();
  // Only times that can still be booked: not begun, not past the cut-off (122.3).
  const bookDates = useMemo(() => upcomingSlotDates(slots, today, 6, cityClock()), [slots, today]);
  const strip = useMemo(() => weekStrip(slots, today), [slots, today]);

  // The sheet's days: the next ones, plus the day a link from Events asked for
  // when it is a real day of that slot further ahead.
  const sheetDates = useMemo<SlotDate[]>(() => {
    if (!linked) return bookDates;
    const slot = slots.find((entry) => entry.id === linked.slot && entry.status === "published");
    const day = linked.date;
    if (!slot || !day || day < today || slotOccurrences(slot, day, 1).length === 0) return bookDates;
    if (bookDates.some((entry) => entry.slot.id === slot.id && entry.day === day)) return bookDates;
    return [...bookDates, { slot, day }].sort((a, b) =>
      a.day === b.day ? a.slot.startTime.localeCompare(b.slot.startTime) : a.day.localeCompare(b.day));
  }, [bookDates, linked, slots, today]);

  // The asked-for day, else that slot's next day.
  const linkedKey = useMemo(() => {
    if (!linked) return null;
    const exact = sheetDates.find((entry) => entry.slot.id === linked.slot && entry.day === linked.date);
    const entry = exact ?? sheetDates.find((item) => item.slot.id === linked.slot);
    return entry ? `${entry.slot.id}|${entry.day}` : null;
  }, [linked, sheetDates]);

  useEffect(() => {
    if (!linkedKey || linkedOpened) return;
    setLinkedOpened(true);
    setBookKey(linkedKey);
    setBookOpen(true);
  }, [linkedKey, linkedOpened]);

  if (isLoading) {
    return (
      <ProfileFrame testId="loading-venue-page">
        <div className="animate-pulse space-y-4">
          <div className="flex justify-between gap-3">
            <div className="flex-1 space-y-2">
              <div className="h-3 w-24 rounded bg-gray-200" />
              <div className="h-7 w-2/3 rounded bg-gray-200" />
              <div className="h-4 w-1/2 rounded bg-gray-200" />
            </div>
            <div className="h-[104px] w-[104px] rounded-[18px] bg-gray-200" data-testid="skeleton-hero" />
          </div>
          <div className="h-24 rounded-xl bg-gray-200" />
        </div>
      </ProfileFrame>
    );
  }

  if (error || !venue) {
    return (
      <ProfileFrame testId="error-venue-page">
        <div className="rounded-2xl border bg-white p-8 text-center dark:bg-gray-900">
          <h2 className="mb-2 text-2xl font-bold" data-testid="text-error-title">Venue not found</h2>
          <p className="mb-4 text-gray-600">This venue doesn't exist or hasn't been approved yet.</p>
          <button type="button" className={`${primaryButton} w-full`} onClick={() => setLocation("/venues")}>
            See all venues
          </button>
        </div>
      </ProfileFrame>
    );
  }

  const v = venue as any;
  const isOwner = !!user?.id && user.id === v.createdBy;
  const isDaytime = v.venueType === "daytime";
  const type = venueTypeLabel(v);
  const place = v.friendlyAddress || v.city;
  const capacity = Number(v.capacity) || 0;

  const slotTitles = Array.from(new Set(slots.map((slot) => slot.title.trim()).filter(Boolean)));
  const collab = collabLabels(slots);
  const quietTimes = formatQuietSlots(v.quietSlots, 4);
  const openPeriods = (Array.isArray(v.openPeriods) ? v.openPeriods : [])
    .filter((period: any) => period?.endDate && period.endDate >= today)
    .slice(0, 3)
    .map((period: any) => `${shortDate(period.startDate)} to ${shortDate(period.endDate)}`);
  const openToCollab = asOrganiser && (collab.length > 0 || !!quietTimes || openPeriods.length > 0);

  const openTo = [
    ...collab,
    ...(v.openToPerks ? ["Perks or credits"] : []),
    ...(v.openToPromoters ? ["Promoters"] : []),
  ];
  const bestFor = groupSizeLabel(v.preferredGroupMin, v.preferredGroupMax);
  const tripLengths = (v.preferredTripLengths || [])
    .map((id: string) => TRIP_LENGTH_PREFERENCES.find((entry) => entry.id === id)?.label)
    .filter(Boolean)
    .join(", ");
  const showCollabCard = asOrganiser && (openTo.length > 0 || !!bestFor || !!quietTimes || openPeriods.length > 0 || !!tripLengths);

  const goodFor = Array.from(new Set([
    ...categoryLabels(v.preferredCreatorCategories),
    ...(v.preferredVibes || []).map((id: string) => VIBE_PREFERENCES.find((entry) => entry.id === id)?.label).filter(Boolean),
    ...(v.vibes || []),
  ])) as string[];

  const amenities = Array.from(new Set([...(v.amenities || []), ...(v.customAmenities || [])])) as string[];
  const services = (Array.isArray(v.services) ? v.services : []).map((service: any) => service?.title).filter(Boolean) as string[];
  const rooms = !isDaytime && Array.isArray(v.venueRoomTypes) ? v.venueRoomTypes : [];
  const gallery = ((v.galleryImages || []) as string[]).filter((image) => image && image !== coverOf(v)).slice(0, 8);

  const upcomingEvents = allExperiences
    .filter((exp: any) => !exp.hiddenFromPublic && !exp.archivedAt)
    // An event that already ended today is not one of the next ones here.
    .filter((exp) => {
      const ends = eventEndsAt(exp as any);
      return ends ? ends.getTime() > Date.now() : new Date(exp.startDate) >= new Date(`${today}T00:00:00`);
    })
    .sort((a, b) => new Date(a.startDate).getTime() - new Date(b.startDate).getTime())
    .slice(0, 5);

  const startCollab = () =>
    openRoom({
      subjectType: "open_event",
      subjectId: v.id,
      counterpartId: v.createdBy,
      title: `Collab with ${v.name}`,
      venueId: v.id,
    });

  const book = (key?: string) => {
    setBookKey(key ?? null);
    setBookOpen(true);
  };

  const actions = (
    <>
      {bookDates.length > 0 && (
        <button type="button" className={primaryButton} onClick={() => book()} data-testid="button-book-venue">
          Book a spot
        </button>
      )}
      {!isOwner && asOrganiser && (
        <button
          type="button"
          className={bookDates.length > 0 ? secondaryButton : primaryButton}
          onClick={startCollab}
          disabled={collabPending}
          data-testid="button-collab-venue"
        >
          Collab
        </button>
      )}
      {isOwner && (
        <Link href="/venue-dashboard?tab=schedule" className={bookDates.length > 0 ? secondaryButton : primaryButton} data-testid="link-open-slot">
          <Plus className="mr-1.5 h-4 w-4" /> Open a slot
        </Link>
      )}
    </>
  );

  return (
    <ProfileFrame actions={actions} testId="public-venue-page">
      <ProfileHeader
        kicker={["VENUE", type.toUpperCase()].filter(Boolean).join(" · ")}
        name={v.name}
        nameTestId="text-venue-name"
        subline={[place, capacity ? `up to ${capacity} people` : ""].filter(Boolean).join(" · ")}
        photo={coverOf(v)}
        chips={
          <ChipList
            items={[
              ...(openToCollab ? [{ label: "Open to collab", tone: "green" as const }] : []),
              ...slotTitles.slice(0, 3),
            ]}
          />
        }
      />
      {v.tagline && <p className="-mt-2 text-sm italic text-gray-600 dark:text-gray-300">{v.tagline}</p>}

      {bookDates.length > 0 && (
        <Section label="Book a spot" id="book" testId="section-book">
          <div className="flex flex-col gap-2">
            {bookDates.map((entry) => {
              const key = `${entry.slot.id}|${entry.day}`;
              return (
                <BookRow
                  key={key}
                  testId={`book-row-${key}`}
                  title={`${formatSlotDay(entry.day)} · ${formatSlotTime(entry.slot)}`}
                  sub={[entry.slot.title, slotDaySummary(entry.slot as ListedOpenSlot, entry.day)].filter(Boolean).join(" · ")}
                  // The great price, the walk-in price crossed out where both are set (point 122).
                  price={<SlotPrice price={slotPriceView(entry.slot)} stacked className="text-right" testId={`book-row-price-${key}`} />}
                  action={
                    <button type="button" className={smallButton} onClick={() => book(key)}>
                      Book
                    </button>
                  }
                />
              );
            })}
          </div>
        </Section>
      )}

      {slots.length > 0 && strip.some((day) => day.spots > 0) && (
        <Section label="Open this week">
          <WeekStrip days={strip} />
        </Section>
      )}

      {showCollabCard && (
        <Section label="Open to collab" testId="section-collab">
          <InfoCard>
            <ChipList items={openTo} />
            {bestFor && <InfoRow label="Best for" value={bestFor} />}
            {quietTimes && <InfoRow label="Usual times" value={quietTimes} />}
            {openPeriods.length > 0 && <InfoRow label="Open dates" value={openPeriods.join(", ")} />}
            {tripLengths && <InfoRow label="Trip length" value={tripLengths} />}
          </InfoCard>
        </Section>
      )}

      {goodFor.length > 0 && (
        <Section label="Good for">
          <ChipList items={goodFor} />
        </Section>
      )}

      <Section label="What can happen there">
        <InfoCard>
          {v.description && (
            <p className="whitespace-pre-wrap text-sm leading-relaxed text-gray-700 dark:text-gray-300" data-testid="text-venue-description">
              {v.description}
            </p>
          )}
          {capacity > 0 && <InfoRow label="Capacity" value={`Up to ${capacity} people`} />}
          {isDaytime && v.standingCapacity && <InfoRow label="Standing" value={v.standingCapacity} />}
          {isDaytime && v.seatedCapacity && <InfoRow label="Seated" value={v.seatedCapacity} />}
          {v.location && <InfoRow label="Where" value={v.location} />}
          {rooms.map((room: any, index: number) => (
            <InfoRow key={`${room.name}-${index}`} label={room.name || room.type || "Room"} value={`${room.quantity || 1} × sleeps ${room.capacity}`} />
          ))}
          {v.cancellationPolicy && <InfoRow label="Cancellation" value={v.cancellationPolicy} />}
        </InfoCard>
        {amenities.length > 0 && <ChipList items={amenities} tone="muted" />}
        {services.length > 0 && <ChipList items={services} tone="muted" />}
      </Section>

      {gallery.length > 0 && (
        <Section label="Photos">
          <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1">
            {gallery.map((image, index) => (
              <img
                key={image}
                src={normalizeImageUrl(image) || ""}
                alt={`${v.name} photo ${index + 1}`}
                className="h-28 w-28 shrink-0 rounded-xl object-cover"
                loading="lazy"
                data-testid={`img-gallery-${index}`}
              />
            ))}
          </div>
        </Section>
      )}

      {upcomingEvents.length > 0 && (
        <Section label="Next events here">
          <ul className="flex flex-col gap-2">
            {upcomingEvents.map((event) => <EventRow key={event.id} event={event} />)}
          </ul>
        </Section>
      )}

      <section>
        <ReviewSummary
          endpoint={`/api/venues/${v.id}/reviews`}
          title="Reviews"
          emptyText="No one has reviewed an event at this venue yet."
        />
      </section>

      {v.houseRules && (
        <Section label="House rules">
          <InfoCard>
            <p className="whitespace-pre-wrap text-sm text-gray-700 dark:text-gray-300">{v.houseRules}</p>
          </InfoCard>
        </Section>
      )}

      {(v.website || v.instagram || v.contactEmail || v.contactPhone) && (
        <Section label="Contact">
          <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
            {v.website && (
              <a href={v.website} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 hover:text-primary">
                <Globe className="h-4 w-4" /> Website
              </a>
            )}
            {v.instagram && (
              <a
                href={`https://instagram.com/${String(v.instagram).replace("@", "")}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 hover:text-primary"
              >
                <Instagram className="h-4 w-4" /> {v.instagram}
              </a>
            )}
            {v.contactEmail && (
              <a href={`mailto:${v.contactEmail}`} className="inline-flex items-center gap-1.5 hover:text-primary">
                <Mail className="h-4 w-4" /> Email
              </a>
            )}
            {v.contactPhone && (
              <a href={`tel:${v.contactPhone}`} className="inline-flex items-center gap-1.5 hover:text-primary">
                <Phone className="h-4 w-4" /> {v.contactPhone}
              </a>
            )}
          </div>
          {v.termsAndConditionsUrl && (
            <a href={v.termsAndConditionsUrl} target="_blank" rel="noopener noreferrer" className="text-xs text-gray-500 underline">
              Terms and conditions
            </a>
          )}
        </Section>
      )}

      {sheetDates.length > 0 && (
        <SlotBookSheet
          open={bookOpen}
          onOpenChange={setBookOpen}
          venue={{ id: v.id, name: v.name, createdBy: v.createdBy }}
          dates={sheetDates}
          initialKey={bookKey}
          asOrganiser={asOrganiser}
        />
      )}
    </ProfileFrame>
  );
}
