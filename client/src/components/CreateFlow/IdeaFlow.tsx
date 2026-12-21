import { useEffect, useMemo, useState } from "react";
import { useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { MapPin, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TimeField } from "@/components/ui/time-field";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { cn } from "@/lib/utils";
import ActivityPicker from "@/components/ActivityPicker";
import { categoryLabel, isActivity } from "@shared/eventCategories";
import { DATE_OPTIONS_MAX } from "@shared/ideaDates";
import { endTimeFor } from "@shared/defaultEndTime";
import { titleOutsideRule, titleRuleHint } from "@shared/eventTextRules";
import { AddPhotoSlot, IdeaCardFace } from "@/components/events/IdeaCard";
import { useAuth } from "@/hooks/useAuth";
import { useCity } from "@/hooks/useCity";
import { ALL_CITIES } from "@shared/cities";
import { readIdeaAboutFromSearch, readIdeaTitleFromSearch, readPlaceFromSearch } from "@/lib/placeHandoff";
import { isAdminUser } from "@/lib/authUtils";
import { canHostEvents } from "@shared/partnerAccess";
import PlaceFinder from "@/components/PlaceFinder";
import DayPickerField from "@/components/CreateFlow/DayPickerField";
import { CollabDirectInvite } from "@/components/PostCollabIdeaModal";
import { SharedPhotoUpload } from "@/components/SharedPhotoUpload";
import { CoverImage } from "@/components/CoverImage";
import { COLLAB_DEAL_PREFERENCES, REVENUE_SPLIT_CAVEAT } from "@shared/collabIdeaOptions";
import { safeImageUrl } from "@shared/imageUrl";
import {
  EMPTY_IDEA,
  IDEA_INTERESTS,
  IDEA_INTERESTS_MAX,
  IDEA_INTEREST_OTHER_MAX,
  IDEA_LINE_MAX,
  IDEA_NEEDS,
  IDEA_NOTE_MAX,
  IDEA_TITLE_MAX,
  PEOPLE_EARN_OPTIONS,
  SLOT_TEXT_MAX,
  buildCollabIdeaPayload,
  buildIdeaDraftFields,
  describeEventDate,
  describeIdeaFor,
  describePeopleEarn,
  describeServicePay,
  DEFAULT_AMOUNT_PER_PERSON,
  SERVICE_PAY_OPTIONS,
  emptySlot,
  hasErrors,
  ideaInputFromDraft,
  localToday,
  needsToPost,
  buildConcept,
  validateIdeaAudience,
  validateIdeaBasics,
  validateIdeaNeeds,
  validateIdeaSlot,
  type ConceptDateMode,
  type IdeaErrors,
  type IdeaInput,
  type IdeaNeedId,
  type IdeaSlot,
  type SlotErrors,
  type VenueDealId,
} from "@shared/conceptIdea";

/**
 * "Create experience", the idea phase.
 *
 * What is answered here is saved as the event's draft after every screen, so
 * the builder opens already holding it and nothing is asked twice.
 *
 * The screens are a list, not hard-wired: what, who, what you still need, one
 * screen per need, then a review. The needs decide which screens follow
 * (Create flow point 26), and the progress bar counts whatever the list holds.
 * The open slots are part of the event; "Send and keep building" writes the
 * Collab board posting and the direct invites from them.
 */

type StepId = "basics" | "audience" | "needs" | `need:${IdeaNeedId}` | "review";

function stepsFor(needs: IdeaNeedId[] | null): StepId[] {
  return ["basics", "audience", "needs", ...(needs ?? []).map((need) => `need:${need}` as StepId), "review"];
}

const EYEBROW: Record<string, string> = {
  basics: "Create experience",
  audience: "Activity",
  needs: "Partners",
  review: "Review",
};

const NEED_SCREEN: Record<IdeaNeedId, { heading: string; sub: string }> = {
  venue: { heading: "Find a venue", sub: "Say what kind of place and what could work for them." },
  community: { heading: "Bring people", sub: "A community, a run club or your own followers." },
  sponsor: { heading: "Find a sponsor", sub: "What would help, and what they get back." },
  service_provider: { heading: "Find a service provider", sub: "A photographer, a DJ, a coach." },
  promoter: { heading: "Find people who promote it", sub: "Affiliates share your link and earn on every ticket they sell." },
};

// When? (Tim, 30 Nov; board L1b): no "No idea yet" any more, and no Repeat
// here (Repeat lives in the event builder, page 6).
const DATE_MODES: Array<{ id: ConceptDateMode; label: string }> = [
  { id: "exact", label: "Exact date" },
  { id: "options", label: "Several options" },
  { id: "period", label: "Period" },
];


type GreatVenue = { id: string; name: string; city?: string | null; location?: string | null; latitude?: string | number | null; longitude?: string | number | null };

function Chip({
  selected, onClick, children, testId, hint,
}: { selected: boolean; onClick: () => void; children: React.ReactNode; testId: string; hint?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      data-testid={testId}
      className={cn(
        "rounded-full border px-4 py-2 text-left text-sm font-medium transition-colors",
        selected
          ? "border-primary bg-indigo-50 text-primary"
          : "border-gray-300 bg-white text-gray-800 hover:border-indigo-300",
      )}
    >
      {children}
      {hint && <span className="block text-xs font-normal text-gray-500">{hint}</span>}
    </button>
  );
}

/** A big tappable card for the multi-select on screen 3. */
function OptionCard({
  selected, onClick, label, hint, testId,
}: { selected: boolean; onClick: () => void; label: string; hint?: string; testId: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      data-testid={testId}
      className={cn(
        "w-full rounded-2xl border-2 px-5 py-4 text-left transition-colors",
        selected ? "border-primary bg-indigo-50" : "border-gray-200 bg-white hover:border-indigo-300",
      )}
    >
      <span className="block text-base font-semibold text-gray-950">{label}</span>
      {hint && <span className="mt-0.5 block text-sm text-gray-500">{hint}</span>}
    </button>
  );
}

function FieldError({ message, testId }: { message?: string; testId: string }) {
  if (!message) return null;
  return (
    <p role="alert" className="mt-1.5 text-sm text-red-600" data-testid={testId}>
      {message}
    </p>
  );
}


export default function IdeaFlow({ draftId: initialDraftId = null }: { draftId?: string | null } = {}) {
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const { user } = useAuth();
  // The idea's city when its place has none (typed as written): the city
  // this person uses the site in.
  const { city: siteCity } = useCity();
  const homeCity = siteCity === ALL_CITIES ? null : siteCity;
  // Anyone can post an idea; making it a (paid) event is for hosts (Tim, 30 Nov, point 5).
  const canMakeEvent = canHostEvents({ role: (user as any)?.role, isAdmin: isAdminUser(user) });
  const [stepId, setStepId] = useState<StepId>("basics");
  // "Add to my event" from Places near you (ST4) hands over a place in the address.
  const [input, setInput] = useState<IdeaInput>(() => {
    if (initialDraftId || typeof window === "undefined") return EMPTY_IDEA;
    const handed = readPlaceFromSearch(window.location.search);
    // "Start an idea with this" on Swipe hands over the words as the title.
    const title = readIdeaTitleFromSearch(window.location.search, IDEA_TITLE_MAX);
    // "Use this idea" on a Match starter card hands over its line as well.
    const oneLiner = readIdeaAboutFromSearch(window.location.search, IDEA_LINE_MAX);
    const start = title ? { ...EMPTY_IDEA, title, ...(oneLiner ? { oneLiner } : {}) } : EMPTY_IDEA;
    return handed
      ? { ...start, place: handed.place, placeCity: handed.placeCity, placeLat: handed.placeLat, placeLng: handed.placeLng, linkedVenueId: handed.venueId ?? null }
      : start;
  });
  const [errors, setErrors] = useState<IdeaErrors>({});
  const [slotErrors, setSlotErrors] = useState<SlotErrors>({});
  const [draftId, setDraftId] = useState<string | null>(initialDraftId);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(!initialDraftId);
  const today = useMemo(() => localToday(), []);

  // Reopened from a saved draft: pick up its answers, and start where they
  // stopped rather than on screen 1.
  useEffect(() => {
    if (!initialDraftId) return;
    let cancelled = false;
    (async () => {
      try {
        const response = await apiRequest("GET", `/api/experience-drafts/${initialDraftId}`);
        const body = await response.json();
        const restored = ideaInputFromDraft(body?.draft ?? body);
        if (cancelled) return;
        if (!restored) {
          // Not an idea: a draft started in the builder belongs there. Saving
          // idea answers over it would wipe what the builder holds.
          navigate(`/event-builder/${initialDraftId}`, { replace: true });
          return;
        }
        setInput(restored);
        setStepId(restored.needs === null ? (restored.interests.length ? "needs" : "audience") : "review");
      } catch (error) {
        console.error("Could not reopen the idea:", error);
        if (!cancelled) {
          // Never write blank answers over a draft that could not be read.
          setDraftId(null);
          setSaveError("We couldn't open that idea. You can start a new one here.");
        }
      } finally {
        if (!cancelled) setLoaded(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [initialDraftId]);

  const steps = stepsFor(input.needs);
  const stepIndex = Math.max(0, steps.indexOf(stepId));
  const currentNeed = stepId.startsWith("need:") ? (stepId.slice(5) as IdeaNeedId) : null;
  const eyebrow = currentNeed ? "Partners" : EYEBROW[stepId];

  const patch = (changes: Partial<IdeaInput>) => {
    setInput((current) => ({ ...current, ...changes }));
    // Whatever stopped the last save is old news once they change something.
    setSaveError(null);
    // Editing a field clears its own complaint, not the others'.
    setErrors((current) => {
      const next = { ...current };
      for (const key of Object.keys(changes)) delete (next as Record<string, unknown>)[key];
      // The rows of Several options and Period share one message.
      if ("optionRows" in changes || "periodRows" in changes) delete next.dateOptions;
      return next;
    });
  };

  // The end time follows the start (start + 2 hours) until it is edited by hand
  // (Tim, 15 Dec). Worked out from the answers as they are, so two quick taps
  // never read a stale start.
  const setStartTime = (value: string) => {
    setInput((current) => ({
      ...current,
      startTime: value,
      endTime: endTimeFor({
        start: value,
        end: current.endTime,
        previousStart: current.startTime,
        sameDay: !current.exactEnd || current.exactEnd === current.exactStart,
      }),
    }));
    setSaveError(null);
    setErrors((current) => {
      const { startTime: _start, endTime: _end, ...rest } = current;
      return rest;
    });
  };

  const patchSlot = (need: IdeaNeedId, changes: Partial<IdeaSlot>) => {
    setInput((current) => ({
      ...current,
      slots: { ...current.slots, [need]: { ...(current.slots[need] ?? emptySlot(need)), ...changes } },
    }));
    setSaveError(null);
    setSlotErrors((current) => {
      const next = { ...current };
      for (const key of Object.keys(changes)) delete (next as Record<string, unknown>)[key];
      if ("board" in changes || "direct" in changes || "ownCommunity" in changes) delete next.find;
      if ("inviteSource" in changes || "inviteUserId" in changes) delete next.invite;
      return next;
    });
  };

  // When? rows (board L1b). The first period row is also the idea's period.
  const periodRows = input.periodRows?.length
    ? input.periodRows.map((row, index) => index === 0 ? { start: row.start || input.periodStart, end: row.end || input.periodEnd } : row)
    : [{ start: input.periodStart, end: input.periodEnd }];
  const setOptionRow = (index: number, changes: Partial<IdeaInput["optionRows"][number]>) =>
    patch({ optionRows: input.optionRows.map((row, at) => (at === index ? { ...row, ...changes } : row)) });
  const removeOptionRow = (index: number) => patch({ optionRows: input.optionRows.filter((_, at) => at !== index) });
  const setPeriodRow = (index: number, changes: Partial<IdeaInput["periodRows"][number]>) => {
    const rows = periodRows.map((row, at) => (at === index ? { ...row, ...changes } : row));
    patch({ periodRows: rows, periodStart: rows[0].start, periodEnd: rows[0].end });
  };
  const removePeriodRow = (index: number) => patch({ periodRows: periodRows.filter((_, at) => at !== index) });

  const toggleNeed = (need: IdeaNeedId) => {
    const current = input.needs ?? [];
    const next = current.includes(need) ? current.filter((id) => id !== need) : [...current, need];
    const order = IDEA_NEEDS.map((entry) => entry.id).filter((id) => next.includes(id));
    patch({ needs: order });
  };

  // Picks from the 8 interests of 66.46 in an idea saved before (not activities, not "Something else").
  const legacyInterests = input.interests.filter((id) => id !== "other" && !isActivity(id));
  const legacyInterestLabel = (id: string) =>
    IDEA_INTERESTS.find((entry) => entry.id === id)?.label ?? categoryLabel(id) ?? id;

  const toggleInterest = (id: IdeaInput["interests"][number]) => {
    const current = input.interests;
    if (current.includes(id)) {
      patch({ interests: current.filter((entry) => entry !== id) });
    } else if (current.length < IDEA_INTERESTS_MAX) {
      patch({ interests: [...current, id] });
    } else {
      setErrors((existing) => ({ ...existing, interests: `Pick up to ${IDEA_INTERESTS_MAX}. Remove one first.` }));
    }
  };

  // Great venues, so a place can be linked rather than only typed. A failed or
  // slow lookup leaves the place field exactly as a plain text box.
  const { data: venues } = useQuery<GreatVenue[]>({
    queryKey: ["/api/venues?approved=true", "create-flow"],
    queryFn: async () => {
      const response = await apiRequest("GET", "/api/venues?approved=true");
      const body = await response.json();
      return Array.isArray(body) ? body : [];
    },
    staleTime: 5 * 60_000,
    retry: false,
  });

  // Venues on Great in the place's city first (board BuildWhere): the place
  // stays the creator's own pin until a venue is linked.
  const placeText = input.place.trim().toLowerCase();
  const placeCityText = (input.placeCity ?? "").trim().toLowerCase();
  const venueMatches = useMemo(() => {
    if (input.linkedVenueId || placeText.length < 2) return [];
    return (venues ?? [])
      .filter((venue) => {
        const name = `${venue.name} ${venue.city ?? ""}`.toLowerCase();
        return placeText.includes(String(venue.name ?? "").toLowerCase())
          || name.includes(placeText)
          || (!!placeCityText && String(venue.city ?? "").toLowerCase() === placeCityText);
      })
      .slice(0, 4);
  }, [venues, placeText, placeCityText, input.linkedVenueId]);
  const linkedVenue = input.linkedVenueId
    ? (venues ?? []).find((venue) => venue.id === input.linkedVenueId)
    : undefined;

  const saveDraft = async (answers: IdeaInput = input): Promise<string> => {
    const payload = buildIdeaDraftFields(answers);
    const response = draftId
      ? await apiRequest("PUT", `/api/experience-drafts/${draftId}`, payload)
      : await apiRequest("POST", "/api/experience-drafts", payload);
    const saved = await response.json();
    const id = saved?.id ?? saved?.draft?.id;
    if (!id) throw new Error("The draft came back without an id");
    return id;
  };

  /**
   * The Collab board posting and the direct invites, written from the slots.
   * An invite that already exists is never sent again; a posting that already
   * exists is updated, not duplicated. Returns the answers with what came back.
   */
  const sendSlots = async (id: string, answers: IdeaInput, options: { openToPeople?: boolean } = {}) => {
    const payload = buildCollabIdeaPayload(answers, id, { ...options, homeCity });
    let collabIdeaId = answers.collabIdeaId;
    let invited = 0;
    let failedInvites = 0;

    if (!payload) {
      // Nothing left to look for: take the old posting off the board.
      if (collabIdeaId) {
        await apiRequest("DELETE", `/api/collab/ideas/${collabIdeaId}`).catch(() => undefined);
      }
      return { answers: { ...answers, collabIdeaId: null }, posted: false, listed: false, invited, failedInvites };
    }

    if (collabIdeaId) {
      try {
        await apiRequest("PUT", `/api/collab/ideas/${collabIdeaId}`, payload);
      } catch (error) {
        // Deleted from the board meanwhile: post it again.
        console.warn("Could not update the posting, posting it again:", error);
        collabIdeaId = null;
      }
    }
    if (!collabIdeaId) {
      const response = await apiRequest("POST", "/api/collab/ideas", payload);
      const body = await response.json();
      collabIdeaId = body?.idea?.id ?? null;
      if (!collabIdeaId) throw new Error("The posting came back without an id");
    }

    const slots = { ...answers.slots };
    for (const need of needsToPost(answers)) {
      const slot = slots[need];
      if (!slot?.direct || slot.inviteUrl) continue;
      try {
        const response = await apiRequest("POST", `/api/collab/ideas/${collabIdeaId}/invites`, {
          partnerType: need,
          email: slot.inviteSource === "platform" ? null : slot.inviteEmail,
          partnerUserId: slot.inviteSource === "platform" ? slot.inviteUserId : null,
          partnerName: slot.inviteSource === "platform" ? slot.inviteName : null,
        });
        const body = await response.json();
        slots[need] = { ...slot, inviteUrl: body?.inviteUrl ?? null };
        invited += 1;
      } catch (error) {
        console.error(`Could not create the ${need} invite:`, error);
        failedInvites += 1;
      }
    }

    return {
      answers: { ...answers, collabIdeaId, slots, sentAt: new Date().toISOString() },
      posted: true,
      listed: payload.listed,
      invited,
      failedInvites,
    };
  };

  const goTo = (next: StepId) => {
    setStepId(next);
    window.scrollTo?.({ top: 0 });
  };

  const validateStep = (): boolean => {
    if (stepId === "basics" || stepId === "audience" || stepId === "needs") {
      const found = stepId === "basics"
        ? validateIdeaBasics(input, today)
        : stepId === "audience" ? validateIdeaAudience(input) : validateIdeaNeeds(input);
      setErrors(found);
      return !hasErrors(found);
    }
    if (currentNeed) {
      const found = validateIdeaSlot(currentNeed, input.slots[currentNeed]);
      setSlotErrors(found);
      return !hasErrors(found as IdeaErrors);
    }
    return true;
  };

  const failSave = (error: unknown) => {
    console.error("Could not save the idea:", error);
    const message = "We couldn't save your idea. Check your connection and try again.";
    setSaveError(message);
    toast({ title: "Not saved", description: message, variant: "destructive" });
  };

  const onContinue = async () => {
    if (saving || !validateStep()) return;

    // Screen 3 decides the screens after it: give every picked need its slot.
    let answers = input;
    if (stepId === "needs") {
      const slots: IdeaInput["slots"] = {};
      for (const need of answers.needs ?? []) slots[need] = answers.slots[need] ?? emptySlot(need);
      answers = { ...answers, slots };
      setInput(answers);
    }

    setSaving(true);
    setSaveError(null);
    try {
      const id = await saveDraft(answers);
      setDraftId(id);

      if (stepId !== "review") {
        const list = stepsFor(answers.needs);
        goTo(list[list.indexOf(stepId) + 1] ?? "review");
        return;
      }

      // Review: write the posting and the invites, keep what came back on the
      // draft, then hand over to the builder holding all of it.
      const sent = await sendSlots(id, answers);
      setInput(sent.answers);
      await saveDraft(sent.answers);
      if (sent.posted) {
        const parts = [
          sent.listed ? "Posted to Match." : null,
          sent.invited > 0 ? `${sent.invited} ${sent.invited === 1 ? "invite" : "invites"} created. Copy the links in the builder.` : null,
          sent.failedInvites > 0 ? `${sent.failedInvites} ${sent.failedInvites === 1 ? "invite" : "invites"} could not be created. Try sending again.` : null,
        ].filter(Boolean);
        toast({ title: "Sent", description: parts.join(" ") || "Your idea is saved." });
      }
      // Replacing the entry, not adding one: Back from the builder would
      // otherwise land on a flow whose Continue starts a second draft.
      navigate(`/event-builder/${id}`, { replace: true });
    } catch (error) {
      failSave(error);
    } finally {
      setSaving(false);
    }
  };

  /**
   * "Post idea" (Tim, 29 Nov): the idea goes on Events under "Ideas looking for
   * people", and on the Collab board for every partner still needed. The
   * organiser lands on Plan, where it is listed with who's in.
   */
  const onPostIdea = async () => {
    if (saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const id = await saveDraft();
      setDraftId(id);
      const sent = await sendSlots(id, input, { openToPeople: true });
      setInput(sent.answers);
      await saveDraft(sent.answers);
      const parts = [
        "People can now say I'm in on Events.",
        sent.listed ? "Partners see it on Match." : null,
        sent.invited > 0 ? `${sent.invited} ${sent.invited === 1 ? "invite" : "invites"} created.` : null,
        sent.failedInvites > 0 ? `${sent.failedInvites} ${sent.failedInvites === 1 ? "invite" : "invites"} could not be created. Open the idea and send again.` : null,
      ].filter(Boolean);
      toast({ title: "Your idea is live", description: parts.join(" ") });
      // Straight to the idea (board U7): the link to share, who is in, the dates.
      navigate(sent.answers.collabIdeaId ? `/ideas/${sent.answers.collabIdeaId}` : "/plan", { replace: true });
    } catch (error) {
      failSave(error);
    } finally {
      setSaving(false);
    }
  };

  const onSaveAsDraft = async () => {
    if (saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const id = await saveDraft();
      setDraftId(id);
      toast({ title: "Saved as draft", description: "Nothing was sent. Pick it up again under Create experience." });
      // Any account can start an idea; the Create experience page lists unfinished ones for every role.
      navigate("/create-experience", { replace: true });
    } catch (error) {
      failSave(error);
    } finally {
      setSaving(false);
    }
  };

  const onBack = () => {
    if (saving) return;
    setSaveError(null);
    setErrors({});
    setSlotErrors({});
    goTo(steps[Math.max(0, stepIndex - 1)]);
  };

  const slot = currentNeed ? (input.slots[currentNeed] ?? emptySlot(currentNeed)) : null;
  const concept = buildConcept(input);
  const firstPickedActivity = input.interests.find((id) => isActivity(id)) ?? null;
  // The last page (Tim, 29 Nov): Post idea first, building the full event second.
  const continueLabel = stepId === "review" ? "Make it an event" : "Continue";

  if (!loaded) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-gray-500" data-testid="idea-loading">
        Opening your idea…
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50">
      {/* A form, so Enter does what it does on every other form. */}
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void (stepId === "review" ? onPostIdea() : onContinue());
        }}
        className="mx-auto flex min-h-screen w-full max-w-xl flex-col px-5 pb-6 pt-5 sm:px-8"
      >
        <div
          className="flex gap-2"
          role="progressbar"
          aria-label="Progress"
          aria-valuemin={1}
          aria-valuemax={steps.length}
          aria-valuenow={stepIndex + 1}
          data-testid="idea-progress"
        >
          {steps.map((entry, index) => (
            <div
              key={entry}
              data-testid={`idea-progress-segment-${index + 1}`}
              data-filled={index <= stepIndex}
              className={cn("h-1.5 flex-1 rounded-full", index <= stepIndex ? "bg-primary" : "bg-gray-200")}
            />
          ))}
        </div>

        <div className="mt-8 flex items-center justify-between">
          <p className="text-sm font-semibold text-primary" data-testid="idea-eyebrow">{eyebrow}</p>
          {stepIndex === 0 && (
            <button
              type="button"
              onClick={() => (window.history.length > 1 ? window.history.back() : navigate("/"))}
              className="flex items-center gap-1 text-sm text-gray-500 hover:text-gray-800"
              data-testid="idea-close"
            >
              <X className="h-4 w-4" /> Close
            </button>
          )}
        </div>

        <div className="mt-2 flex-1">
          {stepId === "basics" && (
            <section aria-labelledby="idea-basics-heading" className="space-y-7">
              <h1 id="idea-basics-heading" className="text-4xl font-extrabold leading-tight tracking-tight text-gray-950">
                What are you thinking of?
              </h1>

              <div>
                <Label htmlFor="idea-title" className="text-base font-semibold">Title</Label>
                <Input
                  id="idea-title"
                  value={input.title}
                  maxLength={IDEA_TITLE_MAX + 20}
                  onChange={(event) => patch({ title: event.target.value })}
                  className="mt-2 h-12 rounded-xl text-base"
                  aria-invalid={!!errors.title || undefined}
                  aria-describedby="idea-title-rule"
                  data-testid="idea-title"
                />
                {/* The one title rule (Tim, 11 Dec, point 1), said where the
                    title is typed rather than when the event is published. */}
                {!errors.title && (
                  <p
                    id="idea-title-rule"
                    className={cn("mt-1.5 text-sm", titleOutsideRule(input.title) ? "text-amber-700" : "text-gray-500")}
                    data-testid="idea-title-rule"
                  >
                    {titleRuleHint(input.title)}
                  </p>
                )}
                <FieldError message={errors.title} testId="idea-error-title" />
              </div>

              <div>
                <Label htmlFor="idea-one-liner" className="text-base font-semibold">
                  One line on what people do <span className="font-normal text-gray-500">(optional)</span>
                </Label>
                <Textarea
                  id="idea-one-liner"
                  value={input.oneLiner}
                  maxLength={IDEA_LINE_MAX + 20}
                  placeholder="Short run in costume, then coffee and music"
                  onChange={(event) => patch({ oneLiner: event.target.value })}
                  className="mt-2 min-h-[96px] rounded-xl text-base"
                  data-testid="idea-one-liner"
                />
                <p className="mt-1.5 text-sm text-gray-500">Shown on your event's card. We also use it to start the full description.</p>
                <FieldError message={errors.oneLiner} testId="idea-error-one-liner" />
              </div>

              <div>
                <p className="text-base font-semibold">When?</p>
                <div className="mt-2 grid grid-cols-3 rounded-xl bg-gray-200/70 p-1" role="group" aria-label="When">
                  {DATE_MODES.map((mode) => (
                    <button
                      key={mode.id}
                      type="button"
                      aria-pressed={input.dateMode === mode.id}
                      onClick={() =>
                        patch({
                          dateMode: mode.id,
                          // A period needs a day preference to read back as "weekends"; start on Any.
                          ...(mode.id === "period" && !input.dayPreference ? { dayPreference: "any" as const } : {}),
                        })
                      }
                      className={cn(
                        "rounded-lg py-2.5 text-sm font-medium transition-colors",
                        input.dateMode === mode.id ? "bg-white text-primary shadow-sm" : "text-gray-600 hover:text-gray-900",
                      )}
                      data-testid={`idea-mode-${mode.id}`}
                    >
                      {mode.label}
                    </button>
                  ))}
                </div>

                {input.dateMode === "exact" && (
                  <div className="mt-3 space-y-3">
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <DayPickerField
                          value={input.exactStart}
                          min={today}
                          placeholder="Start date"
                          invalid={!!errors.exactStart}
                          onChange={(day) => patch({ exactStart: day })}
                          data-testid="idea-exact-start"
                        />
                        <FieldError message={errors.exactStart} testId="idea-error-exact-start" />
                      </div>
                      <div>
                        <DayPickerField
                          value={input.exactEnd}
                          min={input.exactStart || today}
                          placeholder="End (optional)"
                          clearable
                          invalid={!!errors.exactEnd}
                          onChange={(day) => patch({ exactEnd: day })}
                          data-testid="idea-exact-end"
                        />
                        <FieldError message={errors.exactEnd} testId="idea-error-exact-end" />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <Label htmlFor="idea-start-time" className="text-sm text-gray-600">
                          Start time (optional)
                        </Label>
                        <TimeField
                          id="idea-start-time"
                          value={input.startTime}
                          onChange={(event) => setStartTime(event.target.value)}
                          className="mt-1 h-12 rounded-xl text-base"
                          maskClassName="mt-1 rounded-[0.7rem]"
                          data-testid="idea-start-time"
                        />
                        <FieldError message={errors.startTime} testId="idea-error-start-time" />
                      </div>
                      <div>
                        <Label htmlFor="idea-end-time" className="text-sm text-gray-600">
                          End time (optional)
                        </Label>
                        <TimeField
                          id="idea-end-time"
                          value={input.endTime}
                          onChange={(event) => patch({ endTime: event.target.value })}
                          className="mt-1 h-12 rounded-xl text-base"
                          maskClassName="mt-1 rounded-[0.7rem]"
                          data-testid="idea-end-time"
                        />
                        <FieldError message={errors.endTime} testId="idea-error-end-time" />
                      </div>
                    </div>
                    <p className="text-sm text-gray-500" data-testid="idea-kind-hint">
                      {input.exactEnd && input.exactEnd > input.exactStart
                        ? "With an end date this becomes a multi-day event."
                        : "One date makes it a day event. Add an end date for a multi-day event."}
                    </p>
                  </div>
                )}

                {input.dateMode === "options" && (
                  <div className="mt-3 space-y-3" data-testid="idea-options">
                    {input.optionRows.map((row, index) => (
                      <div key={index} className="flex items-center gap-2" data-testid={`idea-option-${index + 1}`}>
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-indigo-50 text-sm font-bold text-primary">{index + 1}</span>
                        <div className="min-w-0 flex-1">
                          <DayPickerField
                            value={row.start}
                            min={today}
                            placeholder="Day"
                            invalid={!!errors.dateOptions && !row.start}
                            onChange={(day) => setOptionRow(index, { start: day })}
                            data-testid={`idea-option-${index + 1}-day`}
                          />
                        </div>
                        <Input
                          type="time"
                          aria-label={`Option ${index + 1} time`}
                          value={row.time}
                          onChange={(event) => setOptionRow(index, { time: event.target.value })}
                          className="h-12 w-[7.75rem] shrink-0 rounded-xl px-2 text-base"
                          data-testid={`idea-option-${index + 1}-time`}
                        />
                        {input.optionRows.length > 2 && (
                          <button type="button" onClick={() => removeOptionRow(index)} className="rounded p-1 text-gray-400 hover:text-gray-700" aria-label={`Remove option ${index + 1}`}>
                            <X className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    ))}
                    {input.optionRows.length < DATE_OPTIONS_MAX && (
                      <button type="button" onClick={() => patch({ optionRows: [...input.optionRows, { start: "", time: "" }] })} className="text-sm font-semibold text-primary hover:underline" data-testid="idea-option-add">
                        + Add another option
                      </button>
                    )}
                    <FieldError message={errors.dateOptions} testId="idea-error-date-options" />
                    <div className="rounded-xl bg-indigo-50 px-4 py-3 text-sm text-gray-700">
                      <p className="font-semibold text-gray-900">People pick the dates that work for them</p>
                      <p className="mt-0.5">When someone says I'm in, they tick the dates they can do. That is the vote. When enough people are in, you pick the best date.</p>
                    </div>
                  </div>
                )}

                {input.dateMode === "period" && (
                  <div className="mt-3 space-y-3" data-testid="idea-periods">
                    {periodRows.map((row, index) => (
                      <div key={index} className="flex items-start gap-2" data-testid={`idea-period-${index + 1}`}>
                        {periodRows.length > 1 && (
                          <span className="mt-2.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-indigo-50 text-sm font-bold text-primary">{index + 1}</span>
                        )}
                        <div className="grid min-w-0 flex-1 grid-cols-2 gap-3">
                          <div>
                            <DayPickerField
                              value={row.start}
                              min={today}
                              placeholder="From"
                              invalid={index === 0 ? !!errors.periodStart : !!errors.dateOptions && !row.start}
                              onChange={(day) => setPeriodRow(index, { start: day })}
                              data-testid={index === 0 ? "idea-period-start" : `idea-period-${index + 1}-start`}
                            />
                            {index === 0 && <FieldError message={errors.periodStart} testId="idea-error-period-start" />}
                          </div>
                          <div>
                            <DayPickerField
                              value={row.end}
                              min={row.start || today}
                              placeholder="To"
                              invalid={index === 0 ? !!errors.periodEnd : !!errors.dateOptions && !row.end}
                              onChange={(day) => setPeriodRow(index, { end: day })}
                              data-testid={index === 0 ? "idea-period-end" : `idea-period-${index + 1}-end`}
                            />
                            {index === 0 && <FieldError message={errors.periodEnd} testId="idea-error-period-end" />}
                          </div>
                        </div>
                        {index > 0 && (
                          <button type="button" onClick={() => removePeriodRow(index)} className="mt-3 rounded p-1 text-gray-400 hover:text-gray-700" aria-label={`Remove period ${index + 1}`}>
                            <X className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    ))}
                    {periodRows.length < DATE_OPTIONS_MAX && (
                      <button type="button" onClick={() => patch({ periodRows: [...periodRows, { start: "", end: "" }] })} className="text-sm font-semibold text-primary hover:underline" data-testid="idea-period-add">
                        + Add another period
                      </button>
                    )}
                    <FieldError message={errors.dateOptions} testId="idea-error-date-options" />
                    <p className="text-sm text-gray-500">
                      {periodRows.length > 1
                        ? "People tick the periods they can do when they say I'm in. You pick the best one."
                        : "For a retreat or a trip. Add more periods to let people vote."}
                    </p>
                  </div>
                )}
              </div>

              <div>
                <Label htmlFor="idea-place" className="text-base font-semibold">Where?</Label>
                {/* Any place on the map (Tim, 27 Nov, point 1; board U5b): search
                    or drop a pin. The city comes from the place. The same
                    finder as the event builder: Google when the site has a
                    key, OpenStreetMap otherwise (Tim, 15 Dec). */}
                <div className="mt-2" id="idea-place">
                  <PlaceFinder
                    value={input.place ? { label: input.place, city: input.placeCity, lat: input.placeLat, lng: input.placeLng } : null}
                    cityHint={input.placeCity}
                    placeholder="Search a place, a park, an address"
                    // A new place means it is no longer the venue that was picked.
                    onChange={(place) => patch({
                      place: place?.label ?? "",
                      placeCity: place?.city ?? null,
                      placeLat: place?.lat ?? null,
                      placeLng: place?.lng ?? null,
                      linkedVenueId: null,
                    })}
                    testIdPrefix="idea-place"
                  />
                </div>
                <FieldError message={errors.place} testId="idea-error-place" />

                {linkedVenue || input.linkedVenueId ? (
                  <div
                    className="mt-3 flex items-center justify-between rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3"
                    data-testid="idea-linked-venue"
                  >
                    <span className="text-sm text-gray-800">
                      <span className="font-semibold">Venue on Great: </span>
                      {linkedVenue?.name ?? input.place}
                    </span>
                    <button
                      type="button"
                      onClick={() => patch({ linkedVenueId: null })}
                      className="text-sm font-medium text-primary hover:underline"
                      data-testid="idea-unlink-venue"
                    >
                      Remove
                    </button>
                  </div>
                ) : (
                  venueMatches.length > 0 && (
                    <div className="mt-3" data-testid="idea-venue-matches">
                      <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-gray-500">On Great</p>
                      <ul className="divide-y overflow-hidden rounded-xl border bg-white">
                        {venueMatches.map((venue) => (
                          <li key={venue.id}>
                            <button
                              type="button"
                              className="flex w-full items-center gap-2 px-4 py-3 text-left text-sm hover:bg-indigo-50"
                              onClick={() =>
                                patch({
                                  place: [venue.name, venue.city].filter(Boolean).join(", "),
                                  placeCity: venue.city ?? null,
                                  placeLat: Number.isFinite(Number(venue.latitude)) && venue.latitude != null ? Number(venue.latitude) : null,
                                  placeLng: Number.isFinite(Number(venue.longitude)) && venue.longitude != null ? Number(venue.longitude) : null,
                                  linkedVenueId: venue.id,
                                })
                              }
                              data-testid={`idea-venue-${venue.id}`}
                            >
                              <MapPin className="h-4 w-4 shrink-0 text-gray-400" />
                              <span className="font-medium text-gray-900">{venue.name}</span>
                              {venue.city && <span className="text-gray-500">{venue.city}</span>}
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )
                )}

                <p className="mt-2 text-sm text-gray-500">
                  Not sure yet? Leave it open. You can add a venue later.
                </p>
              </div>
            </section>
          )}

          {stepId === "audience" && (
            <section aria-labelledby="idea-audience-heading" className="space-y-7">
              <div>
                <h1 id="idea-audience-heading" className="text-4xl font-extrabold leading-tight tracking-tight text-gray-950">
                  What do you want to do?
                </h1>
                <p className="mt-3 text-lg text-gray-600">Pick the activity and how many people.</p>
              </div>

              <div>
                <p className="text-base font-semibold">What kind of activity? <span className="font-normal text-gray-500">(pick 1 to {IDEA_INTERESTS_MAX})</span></p>
                <p className="mt-1 text-sm text-gray-500">Pick a group, then the activity. The first one is the label on your event.</p>
                {/* The same 7 groups and ~60 activities as the builder, cards,
                    Events filter and search (Tim, 27 Nov, board A1). */}
                {/* Picks from the old list of 8 (an idea saved before) stay
                    visible and removable; they still count towards the 3. */}
                {legacyInterests.length > 0 && (
                  <div className="mt-3 flex flex-wrap items-center gap-2" data-testid="idea-legacy-interests">
                    <span className="text-xs text-gray-500">From before:</span>
                    {legacyInterests.map((id) => (
                      <Chip
                        key={id}
                        selected
                        onClick={() => patch({ interests: input.interests.filter((entry) => entry !== id) })}
                        testId={`idea-legacy-interest-${id}`}
                      >
                        {legacyInterestLabel(id)} ×
                      </Chip>
                    ))}
                  </div>
                )}
                <div className="mt-3">
                  <ActivityPicker
                    value={input.interests.filter((id) => isActivity(id))}
                    max={IDEA_INTERESTS_MAX - (input.interests.length - input.interests.filter((id) => isActivity(id)).length)}
                    onChange={(next) => {
                      setErrors((existing) => ({ ...existing, interests: undefined }));
                      patch({ interests: [...next, ...input.interests.filter((id) => !isActivity(id))] });
                    }}
                    testIdPrefix="idea-interest"
                  />
                </div>
                <div className="mt-3">
                  <Chip
                    selected={input.interests.includes("other")}
                    onClick={() => toggleInterest("other")}
                    testId="idea-interest-other-toggle"
                  >
                    Something else
                  </Chip>
                </div>
                <FieldError message={errors.interests} testId="idea-error-interests" />
                {input.interests.includes("other") && (
                  <div className="mt-3">
                    <Label htmlFor="idea-interest-other" className="text-sm text-gray-600">What is it?</Label>
                    <Input
                      id="idea-interest-other"
                      value={input.interestOther}
                      maxLength={IDEA_INTEREST_OTHER_MAX + 10}
                      placeholder="Board games"
                      onChange={(event) => patch({ interestOther: event.target.value })}
                      className="mt-1 h-12 rounded-xl text-base"
                      data-testid="idea-interest-other"
                    />
                    <FieldError message={errors.interestOther} testId="idea-error-interest-other" />
                  </div>
                )}
              </div>

              <div>
                <p className="text-base font-semibold">How many people?</p>
                {/* Minimum and Maximum, with their labels (Tim, 29 Nov: the boxes were empty). */}
                <div className="mt-2 grid grid-cols-2 gap-3">
                  <div>
                    <Label htmlFor="idea-group-min" className="text-sm text-gray-600">Minimum</Label>
                    <Input
                      id="idea-group-min"
                      inputMode="numeric"
                      placeholder="e.g. 6"
                      value={String(input.groupSizeMin ?? "")}
                      onChange={(event) => patch({ groupSizeMin: event.target.value })}
                      className="mt-1 h-12 rounded-xl text-base"
                      aria-invalid={!!errors.groupSizeMin || undefined}
                      data-testid="idea-group-min"
                    />
                  </div>
                  <div>
                    <Label htmlFor="idea-group-max" className="text-sm text-gray-600">Maximum</Label>
                    <Input
                      id="idea-group-max"
                      inputMode="numeric"
                      placeholder="e.g. 20"
                      value={String(input.groupSizeMax ?? "")}
                      onChange={(event) => patch({ groupSizeMax: event.target.value })}
                      className="mt-1 h-12 rounded-xl text-base"
                      aria-invalid={!!errors.groupSizeMax || undefined}
                      data-testid="idea-group-max"
                    />
                  </div>
                </div>
                <FieldError message={errors.groupSizeMin} testId="idea-error-group-min" />
                <FieldError message={errors.groupSizeMax} testId="idea-error-group-max" />
                <p className="mt-2 text-sm text-gray-500">A rough range is fine. You can change it later.</p>
              </div>
            </section>
          )}

          {stepId === "needs" && (
            <section aria-labelledby="idea-needs-heading" className="space-y-6">
              <div>
                <h1 id="idea-needs-heading" className="text-4xl font-extrabold leading-tight tracking-tight text-gray-950">
                  What do you still need?
                </h1>
                <p className="mt-3 text-lg text-gray-600">Pick all that apply. We ask a few questions for each.</p>
              </div>
              <div className="space-y-3" role="group" aria-label="What do you still need">
                {IDEA_NEEDS.map((need) => (
                  <OptionCard
                    key={need.id}
                    selected={!!input.needs?.includes(need.id)}
                    onClick={() => toggleNeed(need.id)}
                    label={need.label}
                    hint={need.hint}
                    testId={`idea-need-${need.id}`}
                  />
                ))}
                <OptionCard
                  selected={input.needs !== null && input.needs.length === 0}
                  onClick={() => patch({ needs: [] })}
                  label="Nothing, I have it covered"
                  testId="idea-need-nothing"
                />
              </div>
              <FieldError message={errors.needs} testId="idea-error-needs" />
            </section>
          )}

          {currentNeed && slot && (
            <section aria-labelledby="idea-need-heading" className="space-y-7" data-testid={`idea-slot-${currentNeed}`}>
              <div>
                <h1 id="idea-need-heading" className="text-4xl font-extrabold leading-tight tracking-tight text-gray-950">
                  {NEED_SCREEN[currentNeed].heading}
                </h1>
                <p className="mt-3 text-lg text-gray-600">{NEED_SCREEN[currentNeed].sub}</p>
              </div>

              {currentNeed === "venue" && (
                <>
                  <div>
                    <Label htmlFor="idea-kind-of-space" className="text-base font-semibold">
                      Kind of space <span className="font-normal text-gray-500">(optional)</span>
                    </Label>
                    <Input
                      id="idea-kind-of-space"
                      value={slot.kindOfSpace ?? ""}
                      maxLength={SLOT_TEXT_MAX}
                      placeholder="Beach bar, rooftop, studio"
                      onChange={(event) => patchSlot("venue", { kindOfSpace: event.target.value })}
                      className="mt-2 h-12 rounded-xl text-base"
                      data-testid="idea-kind-of-space"
                    />
                  </div>
                  <div>
                    <p className="text-base font-semibold">What could work for them?</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {COLLAB_DEAL_PREFERENCES.map((deal) => {
                        const selected = slot.dealPreferences.includes(deal.id as VenueDealId);
                        return (
                          <Chip
                            key={deal.id}
                            selected={selected}
                            onClick={() =>
                              patchSlot("venue", {
                                dealPreferences: selected
                                  ? slot.dealPreferences.filter((id) => id !== deal.id)
                                  : [...slot.dealPreferences, deal.id as VenueDealId],
                              })
                            }
                            testId={`idea-venue-deal-${deal.id}`}
                          >
                            {deal.label}
                          </Chip>
                        );
                      })}
                    </div>
                    {slot.dealPreferences.includes("revenue_split") && (
                      <p className="mt-2 text-sm text-gray-500">{REVENUE_SPLIT_CAVEAT}</p>
                    )}
                  </div>
                </>
              )}

              {currentNeed === "community" && (
                <>
                  <div>
                    <p className="text-base font-semibold">How do they earn?</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {PEOPLE_EARN_OPTIONS.map((option) => (
                        <Chip
                          key={option.id}
                          selected={slot.earn === option.id}
                          onClick={() => patchSlot("community", {
                            earn: option.id,
                            // Start the amount where Tim set the standard: about €2 a person.
                            ...(option.id === "per_person" && slot.amountPerPerson == null ? { amountPerPerson: DEFAULT_AMOUNT_PER_PERSON } : {}),
                          })}
                          hint={option.hint}
                          testId={`idea-earn-${option.id}`}
                        >
                          {option.label}
                        </Chip>
                      ))}
                    </div>
                    {slot.earn === "per_person" && (
                      <div className="mt-3">
                        <Label htmlFor="idea-amount-per-person" className="text-sm text-gray-600">
                          Amount per person who checks in
                        </Label>
                        <div className="mt-1 flex items-center gap-2">
                          <span className="text-base text-gray-700">€</span>
                          <Input
                            id="idea-amount-per-person"
                            inputMode="decimal"
                            value={slot.amountPerPerson ?? ""}
                            onChange={(event) =>
                              patchSlot("community", { amountPerPerson: event.target.value as unknown as number })
                            }
                            className="h-12 w-32 rounded-xl text-base"
                            data-testid="idea-amount-per-person"
                          />
                        </div>
                        <FieldError message={slotErrors.amountPerPerson} testId="idea-error-amount-per-person" />
                        <p className="mt-1.5 text-sm text-gray-500">Paid for each person who comes through their link and checks in.</p>
                      </div>
                    )}
                    {slot.earn === "commission_per_ticket" && (
                      <div className="mt-3">
                        <Label htmlFor="idea-commission-pct" className="text-sm text-gray-600">
                          Percentage of each ticket sold through their link
                        </Label>
                        <div className="mt-1 flex items-center gap-2">
                          <Input
                            id="idea-commission-pct"
                            inputMode="decimal"
                            value={slot.commissionPct ?? ""}
                            onChange={(event) => patchSlot("community", { commissionPct: event.target.value as unknown as number })}
                            className="h-12 w-28 rounded-xl text-base"
                            data-testid="idea-commission-pct"
                          />
                          <span className="text-base text-gray-700">%</span>
                        </div>
                        <FieldError message={slotErrors.commissionPct} testId="idea-error-commission-pct" />
                        <p className="mt-1.5 text-sm text-gray-500">It comes out of your share, after discounts. It applies once tickets have a price.</p>
                      </div>
                    )}
                  </div>
                  <label className="flex items-start gap-3 rounded-2xl border bg-white px-4 py-3" data-testid="idea-own-community">
                    <input
                      type="checkbox"
                      className="mt-1 h-4 w-4"
                      checked={slot.ownCommunity}
                      onChange={(event) => patchSlot("community", { ownCommunity: event.target.checked })}
                      data-testid="idea-own-community-toggle"
                    />
                    <span>
                      <span className="block text-base font-semibold">I bring my own community</span>
                      <span className="block text-sm text-gray-500">Your own followers or group. Nobody else needs to be invited.</span>
                    </span>
                  </label>
                </>
              )}

              {currentNeed === "promoter" && (
                <div>
                  <Label htmlFor="idea-promoter-pct" className="text-base font-semibold">
                    What they earn per ticket
                  </Label>
                  <div className="mt-2 flex items-center gap-2">
                    <Input
                      id="idea-promoter-pct"
                      inputMode="decimal"
                      value={slot.commissionPct ?? ""}
                      onChange={(event) => patchSlot("promoter", { commissionPct: event.target.value as unknown as number })}
                      className="h-12 w-28 rounded-xl text-base"
                      data-testid="idea-promoter-pct"
                    />
                    <span className="text-base text-gray-700">%</span>
                  </div>
                  <FieldError message={slotErrors.commissionPct} testId="idea-error-promoter-pct" />
                  <p className="mt-1.5 text-sm text-gray-500">Of each ticket sold through their link. It comes out of your share.</p>
                </div>
              )}

              {currentNeed === "sponsor" && (
                <>
                  <div>
                    <Label htmlFor="idea-sponsor-need" className="text-base font-semibold">
                      What would help? <span className="font-normal text-gray-500">(optional)</span>
                    </Label>
                    <Input
                      id="idea-sponsor-need"
                      value={slot.need ?? ""}
                      maxLength={SLOT_TEXT_MAX}
                      placeholder="Drinks for 60 people, power on site"
                      onChange={(event) => patchSlot("sponsor", { need: event.target.value })}
                      className="mt-2 h-12 rounded-xl text-base"
                      data-testid="idea-sponsor-need"
                    />
                  </div>
                  <div>
                    <Label htmlFor="idea-sponsor-give-back" className="text-base font-semibold">
                      What you give back <span className="font-normal text-gray-500">(optional)</span>
                    </Label>
                    <Input
                      id="idea-sponsor-give-back"
                      value={slot.giveBack ?? ""}
                      maxLength={SLOT_TEXT_MAX}
                      placeholder="Logo on the flyer and a story on the day"
                      onChange={(event) => patchSlot("sponsor", { giveBack: event.target.value })}
                      className="mt-2 h-12 rounded-xl text-base"
                      data-testid="idea-sponsor-give-back"
                    />
                  </div>
                </>
              )}

              {currentNeed === "service_provider" && (
                <div>
                  <Label htmlFor="idea-service" className="text-base font-semibold">
                    What service? <span className="font-normal text-gray-500">(optional)</span>
                  </Label>
                  <Input
                    id="idea-service"
                    value={slot.service ?? ""}
                    maxLength={SLOT_TEXT_MAX}
                    placeholder="Photographer for the morning"
                    onChange={(event) => patchSlot("service_provider", { service: event.target.value })}
                    className="mt-2 h-12 rounded-xl text-base"
                    data-testid="idea-service"
                  />
                </div>
              )}

              {currentNeed === "service_provider" && (
                <div>
                  <p className="text-base font-semibold">How are they paid?</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {SERVICE_PAY_OPTIONS.map((option) => (
                      <Chip
                        key={option.id}
                        selected={slot.servicePay === option.id}
                        onClick={() => patchSlot("service_provider", { servicePay: slot.servicePay === option.id ? null : option.id })}
                        hint={option.hint}
                        testId={`idea-service-pay-${option.id}`}
                      >
                        {option.label}
                      </Chip>
                    ))}
                  </div>
                  {slot.servicePay === "fee" && (
                    <div className="mt-3">
                      <Label htmlFor="idea-service-fee" className="text-sm text-gray-600">
                        Fee <span className="text-gray-500">(optional, you can agree it later)</span>
                      </Label>
                      <div className="mt-1 flex items-center gap-2">
                        <span className="text-base text-gray-700">€</span>
                        <Input
                          id="idea-service-fee"
                          inputMode="decimal"
                          value={slot.feeAmount ?? ""}
                          onChange={(event) => patchSlot("service_provider", { feeAmount: event.target.value as unknown as number })}
                          className="h-12 w-32 rounded-xl text-base"
                          data-testid="idea-service-fee"
                        />
                      </div>
                      <FieldError message={slotErrors.feeAmount} testId="idea-error-service-fee" />
                    </div>
                  )}
                </div>
              )}

              <div>
                <p className="text-base font-semibold">How do you want to find them?</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Chip
                    selected={slot.board}
                    onClick={() => patchSlot(currentNeed, { board: !slot.board })}
                    testId="idea-find-board"
                  >
                    Post to board
                  </Chip>
                  <Chip
                    selected={slot.direct}
                    onClick={() => patchSlot(currentNeed, { direct: !slot.direct })}
                    testId="idea-find-direct"
                  >
                    Invite directly
                  </Chip>
                </div>
                <p className="mt-2 text-sm text-gray-500">
                  {slot.board
                    ? "The board shows your idea to partners who match it."
                    : "Choose both if you have someone in mind but want options."}
                </p>
                <FieldError message={slotErrors.find} testId="idea-error-find" />
              </div>

              {slot.direct && (
                slot.inviteUrl ? (
                  <p className="rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-900" data-testid="idea-invite-sent">
                    Invite already created. You'll find the link in the builder.
                  </p>
                ) : (
                  <div>
                    <CollabDirectInvite
                      typeId={currentNeed}
                      isEditing={false}
                      source={slot.inviteSource}
                      onSourceChange={(source) => patchSlot(currentNeed, { inviteSource: source })}
                      pick={slot.inviteUserId ? { id: slot.inviteUserId, name: slot.inviteName ?? "" } : null}
                      onPick={(pick) => patchSlot(currentNeed, { inviteUserId: pick?.id ?? null, inviteName: pick?.name ?? null })}
                      email={slot.inviteEmail ?? ""}
                      onEmailChange={(value) => patchSlot(currentNeed, { inviteEmail: value })}
                    />
                    <FieldError message={slotErrors.invite} testId="idea-error-invite" />
                    <FieldError message={slotErrors.inviteEmail} testId="idea-error-invite-email" />
                  </div>
                )
              )}
            </section>
          )}

          {stepId === "review" && (
            <section aria-labelledby="idea-review-heading" className="space-y-6">
              <div>
                <h1 id="idea-review-heading" className="text-4xl font-extrabold leading-tight tracking-tight text-gray-950">
                  Check your idea
                </h1>
                <p className="mt-3 text-lg text-gray-600">
                  Check your card and the details, then post.
                </p>
              </div>

              {/* Your card, exactly as it shows in the swipe cards (Tim, 30 Nov;
                  board L4), with "+ Add photo" inside it. */}
              <div data-testid="idea-review-card">
                <p className="text-base font-semibold">Your card <span className="font-normal text-gray-500">(preview, you can still change everything)</span></p>
                <div className="mt-2">
                  <IdeaCardFace
                    compact
                    idea={{
                      title: input.title.trim(),
                      photoUrl: input.photoUrl || null,
                      activity: firstPickedActivity,
                      category: null,
                      place: input.place.trim() ? input.place.split(",")[0].trim() : null,
                      city: input.placeCity,
                      dateOptions: buildCollabIdeaPayload(input, null, { openToPeople: true })?.dateOptions ?? [],
                      groupSizeMin: concept.groupSizeMin,
                      groupSizeMax: concept.groupSizeMax,
                      activityLine: describeIdeaFor(concept),
                      joinCount: 0,
                    }}
                    photoSlot={input.photoUrl ? (
                      // The full width of the card, as on Match; the remove
                      // button sits inside it, so the card's rounded edge
                      // does not cut it off on a phone.
                      <div className="relative" data-testid="idea-review-photo">
                        <CoverImage
                          src={input.photoUrl}
                          className="h-36 w-full object-cover"
                          fallback={<div className="h-36 w-full bg-gray-100 dark:bg-gray-800" data-testid="photo-preview-placeholder" aria-hidden="true" />}
                        />
                        <Button
                          type="button"
                          variant="destructive"
                          size="sm"
                          className="absolute right-3 top-3 h-7 w-7 rounded-full p-1"
                          aria-label="Remove photo"
                          onClick={() => patch({ photoUrl: "" })}
                          data-testid="button-remove-image"
                        >
                          <X className="h-4 w-4" />
                        </Button>
                      </div>
                    ) : (
                      <SharedPhotoUpload
                        // Only a full http(s) picture address. A site-relative
                        // path used to be made absolute here, and a page is
                        // not a picture (Tim, 14 Dec).
                        onUploadComplete={(url) => {
                          const photo = safeImageUrl(url);
                          if (photo) patch({ photoUrl: photo });
                        }}
                        maxFileSize={10 * 1024 * 1024}
                        multiple={false}
                        className="rounded-none border-0"
                      >
                        <AddPhotoSlot>+ Add photo</AddPhotoSlot>
                      </SharedPhotoUpload>
                    )}
                    footer={<span className="rounded-full border-2 border-primary px-3 py-1 text-sm font-bold text-primary" aria-hidden="true">I'm in</span>}
                  />
                </div>
                <p className="mt-1.5 text-xs text-gray-500">The photo is optional. It shows on your card and on Match.</p>
              </div>

              <div className="divide-y rounded-2xl border bg-white" data-testid="idea-review-summary">
                <ReviewRow label="Idea" onEdit={() => goTo("basics")} testId="idea-review-idea">
                  <span className="font-semibold">{input.title.trim()}</span>
                  <span className="block text-gray-600">
                    {describeEventDate({
                      startDate: input.dateMode === "exact" && input.exactStart ? `${input.exactStart}T12:00:00Z` : null,
                      endDate: input.dateMode === "exact" && input.exactEnd ? `${input.exactEnd}T12:00:00Z` : null,
                      concept,
                    })}
                    {input.place.trim() ? ` · ${input.place.trim()}` : ""}
                  </span>
                </ReviewRow>
                <ReviewRow label="Activity" onEdit={() => goTo("audience")} testId="idea-review-for">
                  {describeIdeaFor(concept) ?? "Not said"}
                </ReviewRow>
                <ReviewRow label="Looking for" onEdit={() => goTo("needs")} testId="idea-review-needs">
                  {(input.needs ?? []).length === 0
                    ? "Nothing, you have it covered"
                    : (input.needs ?? []).map((need) => (
                      <span key={need} className="block" data-testid={`idea-review-need-${need}`}>
                        <span className="font-semibold">{IDEA_NEEDS.find((entry) => entry.id === need)?.label}: </span>
                        {describeSlot(need, input.slots[need])}
                      </span>
                    ))}
                </ReviewRow>
              </div>

              <div>
                <Label htmlFor="idea-note" className="text-base font-semibold">
                  Anything else? <span className="font-normal text-gray-500">(optional)</span>
                </Label>
                <Textarea
                  id="idea-note"
                  value={input.note}
                  maxLength={IDEA_NOTE_MAX}
                  placeholder="Anything partners should know"
                  onChange={(event) => patch({ note: event.target.value })}
                  className="mt-2 min-h-[88px] rounded-xl text-base"
                  data-testid="idea-note"
                />
              </div>

            </section>
          )}
        </div>

        {saveError && (
          <p role="alert" className="mt-4 text-sm text-red-600" data-testid="idea-save-error">{saveError}</p>
        )}

        {stepId === "review" && (
          <Button
            type="submit"
            disabled={saving}
            className="mt-6 h-14 w-full rounded-2xl text-base font-semibold"
            data-testid="idea-post"
          >
            {saving ? "Saving…" : "Post idea"}
          </Button>
        )}

        <div className={cn("flex gap-3", stepId === "review" ? "mt-3" : "mt-6")}>
          {stepIndex > 0 && (
            <Button
              type="button"
              variant="outline"
              onClick={onBack}
              disabled={saving}
              className="h-14 flex-1 rounded-2xl text-base font-semibold"
              data-testid="idea-back"
            >
              Back
            </Button>
          )}
          {(stepId !== "review" || canMakeEvent) && <Button
            type={stepId === "review" ? "button" : "submit"}
            variant={stepId === "review" ? "outline" : "default"}
            onClick={stepId === "review" ? () => void onContinue() : undefined}
            disabled={saving}
            className={cn("h-14 rounded-2xl text-base font-semibold", stepIndex > 0 ? "flex-[2]" : "w-full")}
            data-testid="idea-continue"
          >
            {saving ? "Saving…" : continueLabel}
          </Button>}
        </div>
        {stepId === "review" && (
          <button
            type="button"
            onClick={() => void onSaveAsDraft()}
            disabled={saving}
            className="mt-3 text-center text-sm font-medium text-gray-600 hover:text-gray-900"
            data-testid="idea-save-draft"
          >
            Save as draft
          </button>
        )}
      </form>
    </div>
  );
}

function ReviewRow({
  label, onEdit, children, testId,
}: { label: string; onEdit: () => void; children: React.ReactNode; testId: string }) {
  return (
    <div className="flex items-start justify-between gap-4 px-4 py-3" data-testid={testId}>
      <div className="min-w-0 text-sm text-gray-900">
        <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">{label}</p>
        <div className="mt-1">{children}</div>
      </div>
      <button type="button" onClick={onEdit} className="shrink-0 text-sm font-medium text-primary hover:underline">
        Edit
      </button>
    </div>
  );
}

/** "On the board · invite to Coffee Lab · €2.00 per person who checks in" */
function describeSlot(need: IdeaNeedId, slot: IdeaSlot | undefined): string {
  if (!slot) return "Not filled in";
  const find = [
    slot.board ? "on the board" : null,
    slot.direct
      ? slot.inviteSource === "platform" && slot.inviteName
        ? `invite to ${slot.inviteName}`
        : slot.inviteSource === "email" && slot.inviteEmail
          ? `invite to ${slot.inviteEmail}`
          : "invite by link"
      : null,
    need === "community" && slot.ownCommunity ? "your own community" : null,
  ].filter(Boolean);
  const details = [
    need === "venue" ? slot.kindOfSpace : null,
    need === "venue" && slot.dealPreferences.length
      ? slot.dealPreferences.map((id) => COLLAB_DEAL_PREFERENCES.find((deal) => deal.id === id)?.label ?? id).join(", ")
      : null,
    need === "community" || need === "promoter" ? describePeopleEarn(slot) : null,
    need === "sponsor" ? slot.need : null,
    need === "sponsor" && slot.giveBack ? `you give back: ${slot.giveBack}` : null,
    need === "service_provider" ? slot.service : null,
    need === "service_provider" ? describeServicePay(slot) : null,
  ].filter(Boolean);
  const text = [...find, ...details].join(" · ");
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "Not filled in";
}
