import { useMemo, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { useQuery } from "@tanstack/react-query";
import Navigation from "@/components/navigation";
import type { PublicVenueSummary } from "@/components/PublicVenueCard";
import { PartnerCard, smallButton } from "@/components/profiles/ProfileBits";
import {
  collabLabels,
  formatSlotDay,
  localToday,
  slotOccurrences,
  weekStrip,
  type OpenSlot,
} from "@shared/venueOpenSlots";
import { brandProfileWords, communityProfileWords, venueTypeLabel } from "@shared/partnerProfiles";
import { formatQuietSlots } from "@shared/partnerTaxonomy";

/**
 * Venues, communities and brands as cards (Tim, 2 Dec, board PF5). One card
 * for all three; the button is Book for a venue with an open slot, Join for a
 * community with an event coming up, Collab otherwise. Venues with open slots
 * come first. The old /venues link still opens the Venues tab.
 */

type Tab = "venues" | "communities" | "brands";
const TABS: Array<{ id: Tab; label: string }> = [
  { id: "venues", label: "Venues" },
  { id: "communities", label: "Communities" },
  { id: "brands", label: "Brands" },
];

function FilterChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`inline-flex h-[34px] items-center whitespace-nowrap rounded-full px-3 text-[13px] font-extrabold ${
        active ? "bg-primary text-white" : "border border-gray-300 bg-white text-gray-950 dark:bg-gray-900 dark:text-white"
      }`}
    >
      {children}
    </button>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <div className="rounded-2xl border bg-white p-8 text-center text-sm text-gray-600 dark:bg-gray-900">{children}</div>;
}

function VenuesTab() {
  const today = localToday();
  const [thisWeek, setThisWeek] = useState(false);
  const [openCollab, setOpenCollab] = useState(false);
  const [type, setType] = useState<string | null>(null);
  const { data: venues = [], isLoading } = useQuery<PublicVenueSummary[]>({ queryKey: ["/api/venues"] });
  const { data: slots = [] } = useQuery<OpenSlot[]>({ queryKey: ["/api/venue-open-slots"] });

  const rows = useMemo(() => {
    const byVenue = new Map<string, OpenSlot[]>();
    for (const slot of slots) byVenue.set(slot.venueId, [...(byVenue.get(slot.venueId) ?? []), slot]);
    return venues
      .map((venue: any) => {
        const own = byVenue.get(venue.id) ?? [];
        const week = weekStrip(own, today).filter((day) => day.spots > 0);
        const collab = collabLabels(own).length > 0 || !!formatQuietSlots(venue.quietSlots);
        return { venue, own, week, collab, type: venueTypeLabel(venue) };
      })
      .sort((a, b) => (b.own.length > 0 ? 1 : 0) - (a.own.length > 0 ? 1 : 0) || a.venue.name.localeCompare(b.venue.name));
  }, [venues, slots, today]);

  const types = Array.from(new Set(rows.map((row) => row.type).filter(Boolean))).slice(0, 4);
  const shown = rows.filter((row) =>
    (!thisWeek || row.week.length > 0) && (!openCollab || row.collab) && (!type || row.type === type));

  if (isLoading) return <Empty>Loading venues…</Empty>;

  return (
    <div className="space-y-3">
      <div className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1">
        <FilterChip active={thisWeek} onClick={() => setThisWeek(!thisWeek)}>This week</FilterChip>
        {types.map((entry) => (
          <FilterChip key={entry} active={type === entry} onClick={() => setType(type === entry ? null : entry)}>{entry}</FilterChip>
        ))}
        <FilterChip active={openCollab} onClick={() => setOpenCollab(!openCollab)}>Open to collab</FilterChip>
      </div>
      {shown.length === 0 ? (
        <Empty>
          {venues.length === 0 ? "No venues yet." : "No venue matches these filters."}{" "}
          <Link href="/venue-profile-setup" className="font-bold text-primary">List your venue</Link>
        </Empty>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {shown.map(({ venue, own, week, collab, type: venueType }) => {
            const next = own.flatMap((slot) => slotOccurrences(slot, today, 60).map((day) => ({ slot, day }))).sort((a, b) => a.day.localeCompare(b.day))[0];
            const href = `/v/${venue.slug}`;
            return (
              <PartnerCard
                key={venue.id}
                testId={`venue-card-${venue.id}`}
                href={href}
                photo={venue.coverImageUrl || (venue as any).logoUrl}
                name={venue.name}
                aside={venue.city || undefined}
                sub={[venueType, venue.capacity ? `up to ${venue.capacity}` : ""].filter(Boolean).join(" · ")}
                chips={[
                  ...(collab ? [{ label: "Open to collab", tone: "green" as const }] : []),
                  ...week.slice(0, 3).map((day) => `${day.label} ${day.spots}`),
                ]}
                highlight={next ? `${next.slot.spots} spots ${formatSlotDay(next.day).split(" ")[0]}` : undefined}
                action={<Link href={href} className={smallButton}>{next ? "Book" : "See"}</Link>}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}

function CommunitiesTab() {
  const { data = [], isLoading } = useQuery<any[]>({ queryKey: ["/api/profiles/communities"] });
  if (isLoading) return <Empty>Loading communities…</Empty>;
  if (!data.length) return <Empty>No communities yet.</Empty>;
  return (
    <div className="grid gap-3 md:grid-cols-2">
      {data.map((row) => {
        const words = communityProfileWords(row, row.upcomingCount || 0);
        const href = `/communities/${row.userId}`;
        return (
          <PartnerCard
            key={row.userId}
            testId={`community-card-${row.userId}`}
            href={href}
            photo={row.profilePhoto}
            name={row.displayName}
            sub={words.subline}
            chips={words.chips}
            highlight={row.nextEvent ? `Next: ${row.nextEvent.title}` : undefined}
            action={
              <Link href={row.nextEvent ? `/e/${row.nextEvent.slug || row.nextEvent.id}` : href} className={smallButton}>
                {row.nextEvent ? "Join" : "Collab"}
              </Link>
            }
          />
        );
      })}
    </div>
  );
}

function BrandsTab() {
  const { data = [], isLoading } = useQuery<any[]>({ queryKey: ["/api/profiles/brands"] });
  if (isLoading) return <Empty>Loading brands…</Empty>;
  if (!data.length) return <Empty>No brands yet.</Empty>;
  return (
    <div className="grid gap-3 md:grid-cols-2">
      {data.map((row) => {
        const words = brandProfileWords(row.sponsor, row.promoter);
        const href = `/brands/${row.userId}`;
        return (
          <PartnerCard
            key={row.userId}
            testId={`brand-card-${row.userId}`}
            href={href}
            photo={row.photo}
            name={row.displayName}
            sub={words.subline || words.lookingFor.slice(0, 2).join(", ")}
            chips={words.chips.slice(0, 3)}
            action={<Link href={href} className={smallButton}>Collab</Link>}
          />
        );
      })}
    </div>
  );
}

export default function Venues() {
  const search = useSearch();
  const [, navigate] = useLocation();
  const requested = new URLSearchParams(search).get("tab");
  const tab: Tab = requested === "communities" || requested === "brands" ? requested : "venues";
  const title = TABS.find((entry) => entry.id === tab)!.label;

  return (
    <div className="min-h-screen bg-[#F8F7FC] dark:bg-gray-950">
      <Navigation />
      <main className="mx-auto max-w-4xl space-y-4 px-4 py-6 sm:py-10">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-2xl font-extrabold text-gray-950 dark:text-white sm:text-3xl">{title}</h1>
          {tab === "venues" && (
            <Link href="/venue-profile-setup" className="text-sm font-bold text-primary">List your venue</Link>
          )}
        </div>
        <div className="flex rounded-xl bg-[#E9E6F6] p-[3px] dark:bg-gray-800" role="tablist">
          {TABS.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={tab === entry.id}
              onClick={() => navigate(entry.id === "venues" ? "/venues" : `/venues?tab=${entry.id}`, { replace: true })}
              className={`flex-1 rounded-[10px] px-1 py-2.5 text-[13px] ${
                tab === entry.id ? "bg-white font-extrabold text-primary shadow-sm dark:bg-gray-900" : "font-bold text-gray-600 dark:text-gray-300"
              }`}
              data-testid={`directory-tab-${entry.id}`}
            >
              {entry.label}
            </button>
          ))}
        </div>
        {tab === "venues" && <VenuesTab />}
        {tab === "communities" && <CommunitiesTab />}
        {tab === "brands" && <BrandsTab />}
      </main>
    </div>
  );
}

