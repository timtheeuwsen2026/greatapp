import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import CopyableLink from "@/components/CopyableLink";
import { cn } from "@/lib/utils";
import { isConceptDraft, sanitiseHandoff } from "@shared/conceptIdea";
import { mergeIdeaInviteEntries } from "@shared/ideaHandoff";
import {
  partnerDealLabel,
  partnerTermSummary,
  partnerTypeLabel,
  sanitisePartnerEntries,
  sanitisePartnerEntry,
  type EventPartnerEntry,
} from "@shared/eventPartners";

/**
 * The idea's partner invites and board replies, on the builder's Partners step
 * (Tim, 11 Dec, point 1: "Partner proposals and invitations from the idea
 * builder do not show on the partner page").
 *
 * The idea wrote its invites as Collab invites on its posting, and the
 * Partners step only read its own list. `useIdeaPartnerInvites` puts each
 * invite on that list as a partner (type and deal mapped from the idea, the
 * invite's own token kept), so publishing makes a real partner of it without
 * a second email. `IdeaPartnersPanel` shows every invite and board reply with
 * its status.
 */

export type IdeaPartnersResponse = {
  collabIdeaId: string | null;
  ideaTitle?: string;
  invites: Array<{
    id: string;
    need: string;
    needLabel: string;
    name: string;
    status: string;
    statusLabel: string;
    inviteUrl: string;
    token: string;
    entry: EventPartnerEntry | null;
  }>;
  replies: Array<{
    id: string;
    need: string;
    needLabel: string;
    name: string;
    message: string | null;
    status: string;
    statusLabel: string;
    entry: EventPartnerEntry | null;
  }>;
};

export function ideaPartnersQueryKey(draftId: string | undefined) {
  return [`/api/experience-drafts/${draftId}/idea-partners`];
}

/** The idea's partners for this draft. Off for a draft that did not start as an idea. */
export function useIdeaPartners(form: any, draftId: string | undefined, enabled = true) {
  const concept = form.watch("concept");
  const hasIdea = isConceptDraft({ concept }) && !!concept?.collabIdeaId;
  return useQuery<IdeaPartnersResponse>({
    queryKey: ideaPartnersQueryKey(draftId),
    enabled: enabled && !!draftId && hasIdea,
    staleTime: 30_000,
    retry: false,
  });
}

/**
 * Put the idea's invites on the partner list once the draft is loaded. Runs
 * again when the invites change (a partner said no, or claimed a link). An
 * invite the organiser removed from the list stays removed: its token is kept
 * on the concept as handled.
 */
export function useIdeaPartnerInvites(form: any, draftId: string | undefined, ready: boolean) {
  const { data } = useIdeaPartners(form, draftId, ready);
  useEffect(() => {
    if (!ready || !data?.invites?.length) return;
    const fromIdea = data.invites
      .map((invite) => sanitisePartnerEntry(invite.entry))
      .filter(Boolean) as EventPartnerEntry[];
    if (!fromIdea.length) return;
    const concept = form.getValues("concept");
    if (!isConceptDraft({ concept })) return;
    const handoff = sanitiseHandoff(concept?.handoff) ?? {};
    const merged = mergeIdeaInviteEntries(
      sanitisePartnerEntries(form.getValues("eventPartners")),
      fromIdea,
      handoff.inviteTokens ?? [],
    );
    if (!merged.changed) return;
    form.setValue("eventPartners", merged.entries, { shouldDirty: true });
    form.setValue("concept", { ...concept, handoff: { ...handoff, inviteTokens: merged.handledTokens } }, { shouldDirty: true });
  }, [data, ready, form]);
}

function statusTone(status: string): string {
  if (status === "declined" || status === "withdrawn") return "bg-gray-100 text-gray-600 hover:bg-gray-100";
  if (status === "accepted") return "bg-emerald-100 text-emerald-800 hover:bg-emerald-100";
  return "bg-amber-100 text-amber-800 hover:bg-amber-100";
}

export function IdeaPartnersPanel({ form, draftId }: { form: any; draftId: string | undefined }) {
  const { data, isLoading, isError } = useIdeaPartners(form, draftId);
  const partners = sanitisePartnerEntries(form.watch("eventPartners"));
  if (!draftId || (!isLoading && !isError && !data?.invites?.length && !data?.replies?.length)) return null;
  if (isLoading) return null;
  if (isError) {
    return (
      <p className="rounded-lg border p-3 text-sm text-gray-600" data-testid="idea-partners-error">
        We couldn't load the partners from your idea. Your list below is saved. Try again later.
      </p>
    );
  }

  const onList = (token: string | null | undefined, id?: string) =>
    partners.some((partner) => (token && partner.inviteToken === token) || (id && partner.id === id));

  const addToList = (entry: EventPartnerEntry | null) => {
    const clean = sanitisePartnerEntry(entry);
    if (!clean) return;
    const current = sanitisePartnerEntries(form.getValues("eventPartners"));
    if (current.some((partner) => partner.id === clean.id || (clean.inviteToken && partner.inviteToken === clean.inviteToken))) return;
    form.setValue("eventPartners", [...current, clean], { shouldDirty: true });
  };

  return (
    <div className="rounded-xl border bg-white p-4 dark:bg-gray-900" data-testid="idea-partners-panel">
      <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">From your idea</p>
      <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
        The people you invited and the replies on the Collab board. Invited partners are on your list below. They
        were sent your invite already, so publishing does not send them another.
      </p>

      {(data?.invites?.length ?? 0) > 0 && (
        <ul className="mt-3 space-y-3" data-testid="idea-partners-invites">
          {data!.invites.map((invite) => {
            const listed = onList(invite.token, invite.entry?.id);
            return (
              <li key={invite.id} className="rounded-lg border p-3" data-testid={`idea-invite-${invite.id}`}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold text-gray-900 dark:text-white">
                      {invite.needLabel} · {invite.name}
                    </p>
                    {invite.entry ? (
                      <p className="text-xs text-gray-600 dark:text-gray-400">
                        As {partnerTypeLabel(invite.entry.partnerType)}: {partnerDealLabel(invite.entry.dealType)} ·{" "}
                        {partnerTermSummary(invite.entry)}
                      </p>
                    ) : (
                      <p className="text-xs text-gray-600 dark:text-gray-400">A venue is set on the Venue step.</p>
                    )}
                  </div>
                  <Badge className={cn("shrink-0 text-[10px]", statusTone(invite.status))} data-testid={`idea-invite-status-${invite.id}`}>
                    {invite.statusLabel}
                  </Badge>
                </div>
                <div className="mt-2">
                  <CopyableLink url={invite.inviteUrl} testId={`idea-invite-link-${invite.id}`} />
                </div>
                {invite.entry && invite.status !== "declined" && (
                  listed ? (
                    <p className="mt-2 text-xs text-gray-500" data-testid={`idea-invite-listed-${invite.id}`}>
                      On your partner list below. Change the deal there.
                    </p>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="mt-2"
                      onClick={() => addToList(invite.entry)}
                      data-testid={`button-idea-invite-add-${invite.id}`}
                    >
                      Put back on the partner list
                    </Button>
                  )
                )}
              </li>
            );
          })}
        </ul>
      )}

      {(data?.replies?.length ?? 0) > 0 && (
        <>
          <p className="mt-4 text-sm font-semibold text-gray-900 dark:text-white">Replies on the Collab board</p>
          <ul className="mt-2 space-y-3" data-testid="idea-partners-replies">
            {data!.replies.map((reply) => {
              const listed = reply.entry ? onList(null, reply.entry.id) || partners.some((partner) => partner.partnerUserId && partner.partnerUserId === reply.entry?.partnerUserId) : false;
              return (
                <li key={reply.id} className="rounded-lg border p-3" data-testid={`idea-reply-${reply.id}`}>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="text-sm font-semibold text-gray-900 dark:text-white">
                        {reply.needLabel} · {reply.name}
                      </p>
                      {reply.message && (
                        <p className="mt-0.5 text-xs text-gray-600 dark:text-gray-400">"{reply.message}"</p>
                      )}
                    </div>
                    <Badge className={cn("shrink-0 text-[10px]", statusTone(reply.status))} data-testid={`idea-reply-status-${reply.id}`}>
                      {reply.statusLabel}
                    </Badge>
                  </div>
                  {reply.entry && reply.status !== "withdrawn" && (
                    listed ? (
                      <p className="mt-2 text-xs text-gray-500">On your partner list below.</p>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="mt-2"
                        onClick={() => addToList(reply.entry)}
                        data-testid={`button-idea-reply-add-${reply.id}`}
                      >
                        Add as partner
                      </Button>
                    )
                  )}
                  {!reply.entry && (
                    <p className="mt-2 text-xs text-gray-500">A venue is set on the Venue step.</p>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}
