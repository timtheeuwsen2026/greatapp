import { useParams, useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Globe, Instagram } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { EventRow, eventHref } from "@/components/events/eventBits";
import {
  ChipList,
  InfoCard,
  InfoRow,
  ProfileFrame,
  ProfileHeader,
  Section,
  primaryButton,
  secondaryButton,
} from "@/components/profiles/ProfileBits";
import { useOpenDealRoom } from "@/components/profiles/partnerActions";
import { brandProfileWords, communityProfileWords } from "@shared/partnerProfiles";

/**
 * Community (board PF2) and brand (board PF3) profiles, in the same layout as
 * a venue and an event. Built only from what they filled in when they joined;
 * an empty field leaves its section out.
 */

function NotFound({ what }: { what: string }) {
  const [, navigate] = useLocation();
  return (
    <ProfileFrame testId="partner-profile-missing">
      <div className="rounded-2xl border bg-white p-8 text-center dark:bg-gray-900">
        <h2 className="mb-2 text-2xl font-bold">{what} not found</h2>
        <p className="mb-4 text-gray-600">This page doesn't exist or isn't shown to the public.</p>
        <button type="button" className={`${primaryButton} w-full`} onClick={() => navigate("/venues")}>
          See all partners
        </button>
      </div>
    </ProfileFrame>
  );
}

function Loading() {
  return (
    <ProfileFrame testId="partner-profile-loading">
      <div className="flex animate-pulse justify-between gap-3">
        <div className="flex-1 space-y-2">
          <div className="h-3 w-24 rounded bg-gray-200" />
          <div className="h-7 w-2/3 rounded bg-gray-200" />
        </div>
        <div className="h-[104px] w-[104px] rounded-[18px] bg-gray-200" />
      </div>
    </ProfileFrame>
  );
}

export function CommunityProfilePage() {
  const { userId } = useParams<{ userId: string }>();
  const [, navigate] = useLocation();
  const { user } = useAuth();
  const { open: openRoom, pending } = useOpenDealRoom();
  const { data, isLoading, error } = useQuery<any>({ queryKey: [`/api/profiles/communities/${userId}`], enabled: !!userId });

  if (isLoading) return <Loading />;
  if (error || !data) return <NotFound what="Community" />;

  const words = communityProfileWords(data, data.upcomingCount || 0);
  const events: any[] = data.events || [];
  const isMe = user?.id === data.userId;

  const actions = (
    <>
      {events[0] && (
        <button type="button" className={primaryButton} onClick={() => navigate(eventHref(events[0]))} data-testid="button-join-community">
          Join next event
        </button>
      )}
      {!isMe && (
        <button
          type="button"
          className={events[0] ? secondaryButton : primaryButton}
          disabled={pending}
          onClick={() => openRoom({ subjectType: "open_event", subjectId: `community:${data.userId}`, counterpartId: data.userId, title: `Collab with ${data.displayName}` })}
          data-testid="button-collab-community"
        >
          Collab
        </button>
      )}
    </>
  );

  return (
    <ProfileFrame actions={actions} testId="community-profile-page">
      <ProfileHeader
        kicker={words.kicker}
        name={data.displayName}
        subline={words.subline}
        photo={data.profilePhoto}
        chips={<ChipList items={words.chips} />}
      />
      {(data.tagline || data.bio) && (
        <p className="-mt-1 whitespace-pre-wrap text-sm leading-relaxed text-gray-700 dark:text-gray-300">{data.tagline || data.bio}</p>
      )}

      {events.length > 0 && (
        <Section label="Next events">
          <ul className="flex flex-col gap-2">
            {events.map((event) => <EventRow key={event.id} event={event} />)}
          </ul>
        </Section>
      )}

      {(words.lookingFor.length > 0 || words.openTo.length > 0) && (
        <Section label="Looking for">
          <InfoCard>
            <ChipList items={words.lookingFor} />
            {words.openTo.length > 0 && <InfoRow label="Open to" value={words.openTo.join(", ")} />}
          </InfoCard>
        </Section>
      )}

      {words.interests.length > 0 && (
        <Section label="Interests">
          <ChipList items={words.interests} />
        </Section>
      )}

      {(data.socialLinks?.website || data.socialLinks?.instagram) && (
        <Section label="Find them">
          <div className="flex flex-wrap gap-4 text-sm">
            {data.socialLinks.website && (
              <a href={data.socialLinks.website} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 hover:text-primary">
                <Globe className="h-4 w-4" /> Website
              </a>
            )}
            {data.socialLinks.instagram && (
              <a
                href={`https://instagram.com/${String(data.socialLinks.instagram).replace(/^@/, "").replace(/^https?:\/\/(www\.)?instagram\.com\//, "")}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 hover:text-primary"
              >
                <Instagram className="h-4 w-4" /> Instagram
              </a>
            )}
          </div>
        </Section>
      )}
    </ProfileFrame>
  );
}

export function BrandProfilePage() {
  const { userId } = useParams<{ userId: string }>();
  const { user } = useAuth();
  const { open: openRoom, pending } = useOpenDealRoom();
  const { data, isLoading, error } = useQuery<any>({ queryKey: [`/api/profiles/brands/${userId}`], enabled: !!userId });

  if (isLoading) return <Loading />;
  if (error || !data) return <NotFound what="Brand" />;

  const words = brandProfileWords(data.sponsor, data.promoter);
  const seenAt: any[] = data.seenAt || [];
  const isMe = user?.id === data.userId;

  const actions = !isMe && words.openToCollab ? (
    <button
      type="button"
      className={primaryButton}
      disabled={pending}
      onClick={() => openRoom({ subjectType: "promotion_deal", subjectId: `brand:${data.userId}`, counterpartId: data.userId, title: `Collab with ${data.displayName}` })}
      data-testid="button-collab-brand"
    >
      Collab
    </button>
  ) : undefined;

  return (
    <ProfileFrame actions={actions} testId="brand-profile-page">
      <ProfileHeader
        kicker={words.kicker}
        name={data.displayName}
        subline={words.subline}
        photo={data.photo}
        chips={<ChipList items={words.chips} />}
      />
      {data.promoter?.bio && (
        <p className="-mt-1 whitespace-pre-wrap text-sm leading-relaxed text-gray-700 dark:text-gray-300">{data.promoter.bio}</p>
      )}

      {words.offers.length > 0 && (
        <Section label="What we offer">
          <InfoCard>
            {words.offers.map((row) => <InfoRow key={row.label} label={row.label} value={row.value || "Ask us"} />)}
          </InfoCard>
        </Section>
      )}

      {(words.lookingFor.length > 0 || words.lookingForRows.length > 0) && (
        <Section label="Looking for">
          <InfoCard>
            <ChipList items={words.lookingFor} />
            {words.lookingForRows.map((row) => <InfoRow key={row.label} label={row.label} value={row.value} />)}
          </InfoCard>
        </Section>
      )}

      {seenAt.length > 0 && (
        <Section label="Seen at">
          <ChipList items={seenAt.map((event) => event.title)} tone="muted" />
        </Section>
      )}

      {words.interests.length > 0 && (
        <Section label="Interests">
          <ChipList items={words.interests} />
        </Section>
      )}
    </ProfileFrame>
  );
}
