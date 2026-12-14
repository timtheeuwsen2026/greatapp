import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { ImagePlus, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { eventCategoryLabel } from "@shared/eventCategories";
import { describeDateOption, describeDateOptionsShort, type IdeaDateOption } from "@shared/ideaDates";
import { toneOf } from "./eventBits";
import { CoverImage } from "@/components/CoverImage";
import { STARTER_LABEL } from "@shared/starterIdeas";

/**
 * An idea as a card (Tim, 30 Nov; boards SW2 and L4): dashed, free, with
 * "I'm in". The same face in the swipe deck, on the idea page and as the
 * preview on the last page of the idea builder, so what the owner sees is
 * what people get.
 */

export type IdeaForCard = {
  id?: string;
  title: string;
  photoUrl?: string | null;
  activity?: string | null;
  category?: string | null;
  city?: string | null;
  place?: string | null;
  dateOptions?: IdeaDateOption[];
  chosenOptionId?: string | null;
  groupSizeMin?: number | null;
  groupSizeMax?: number | null;
  posterFirstName?: string | null;
  joinCount?: number;
  isStarter?: boolean;
  hasHost?: boolean;
  description?: string | null;
  /** Free text for an activity line the builder already wrote ("Sauna, climbing · 5 to 50 people"). */
  activityLine?: string | null;
};

export function ideaWhenText(idea: Pick<IdeaForCard, "dateOptions" | "chosenOptionId">): string {
  const options = idea.dateOptions ?? [];
  const chosen = options.find((option) => option.id === idea.chosenOptionId);
  if (chosen) return describeDateOption(chosen);
  return describeDateOptionsShort(options) ?? "Date to be agreed";
}

function groupText(min?: number | null, max?: number | null): string | null {
  if (min && max) return min === max ? `${min} people` : `${min} to ${max} people`;
  if (max) return `Up to ${max} people`;
  if (min) return `From ${min} people`;
  return null;
}

export function IdeaCardFace({
  idea,
  photoSlot,
  footer,
  compact = false,
}: {
  idea: IdeaForCard;
  /** Replaces the photo area (the builder's "+ Add photo"). */
  photoSlot?: React.ReactNode;
  footer?: React.ReactNode;
  compact?: boolean;
}) {
  const tone = toneOf(idea);
  const label = eventCategoryLabel({ activity: idea.activity, category: idea.category });
  // "Platja de la Mar Bella · Barcelona": the place's own name, then the city once.
  const placeName = idea.place ? idea.place.split(",")[0].trim() : null;
  const where = [placeName, idea.city].filter(Boolean).filter((part, index, all) => all.indexOf(part) === index).join(" · ");
  const spots = idea.groupSizeMax ? Math.max(0, idea.groupSizeMax - (idea.joinCount ?? 0)) : null;
  const builtLine = idea.activityLine ?? [label, groupText(idea.groupSizeMin, idea.groupSizeMax)].filter(Boolean).join(" · ");
  // The label is already above the title: only repeat it when the line adds something.
  const activityLine = builtLine && builtLine !== label && builtLine !== idea.title ? builtLine : null;
  return (
    <div className="flex h-full flex-col overflow-hidden rounded-3xl border-2 border-dashed border-primary/40 bg-white dark:bg-gray-900" data-testid="idea-card">
      {photoSlot ?? (
        <CoverImage
          src={idea.photoUrl}
          className={`${compact ? "h-36" : "h-48"} w-full object-cover`}
          draggable={false}
          fallback={<div className={`${compact ? "h-24" : "h-32"} w-full ${tone.soft}`} aria-hidden="true" data-testid="idea-card-photo-placeholder" />}
        />
      )}
      <div className="flex flex-1 flex-col p-5">
        <div className="flex items-center gap-2">
          <span className="rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-bold text-primary">Idea</span>
          {label && label !== idea.title && <span className={`text-xs font-semibold ${tone.text}`}>{label}</span>}
        </div>
        <h3 className="mt-2 text-2xl font-extrabold leading-tight text-gray-950 dark:text-white">{idea.title || "Your idea"}</h3>
        <p className="mt-1.5 text-sm text-gray-600 dark:text-gray-400">{[ideaWhenText(idea), where].filter(Boolean).join(" · ")}</p>
        {activityLine && <p className="mt-0.5 text-sm text-gray-600 dark:text-gray-400">{activityLine}</p>}
        {!compact && idea.description && (
          <p className="mt-2 line-clamp-2 text-sm text-gray-700 dark:text-gray-300">{idea.description}</p>
        )}
        <p className="mt-2 text-sm text-gray-700 dark:text-gray-300">
          {idea.isStarter ? (idea.hasHost ? `${STARTER_LABEL} · hosted` : `${STARTER_LABEL} · looking for a host`) : idea.posterFirstName ? `From ${idea.posterFirstName}` : null}
        </p>
        <div className="mt-auto flex items-center justify-between gap-3 pt-4">
          <span className="text-sm font-semibold text-gray-950 dark:text-white">
            Free <span className="font-normal text-gray-500">· {idea.joinCount ?? 0} in{spots !== null ? ` · ${spots} spots` : ""}</span>
          </span>
          {footer}
        </div>
      </div>
    </div>
  );
}

/** "+ Add photo", inside the card preview on the builder's last page (board L4). */
export function AddPhotoSlot({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-32 w-full flex-col items-center justify-center gap-1 bg-indigo-50 text-sm font-semibold text-primary dark:bg-indigo-950/40">
      <ImagePlus className="h-6 w-6" aria-hidden="true" />
      {children}
    </div>
  );
}

/**
 * "I'm in": with more than one date, the person ticks the ones that work
 * (that is the vote, board L1b), then it is saved. One date or none: saved at once.
 */
export function useIdeaJoin() {
  const { toast } = useToast();
  const [picking, setPicking] = useState<{ idea: IdeaForCard & { id: string; myPicks?: string[] }; picks: string[] } | null>(null);

  const save = useMutation({
    mutationFn: async ({ id, picks }: { id: string; picks: string[] }) =>
      (await apiRequest("POST", `/api/ideas/${id}/join`, { pickedOptionIds: picks })).json(),
    onSuccess: (_result, { id }) => {
      setPicking(null);
      queryClient.invalidateQueries({ predicate: (query) => String(query.queryKey[0] ?? "").startsWith("/api/ideas") });
      queryClient.invalidateQueries({ queryKey: [`/api/ideas/${id}`] });
      toast({ title: "You're in", description: "It's on your Plan. The owner sees which dates work for you." });
    },
    onError: (error: any) => toast({ title: "Not saved", description: error?.message || "Try again.", variant: "destructive" }),
  });

  const leave = useMutation({
    mutationFn: async (id: string) => (await apiRequest("DELETE", `/api/ideas/${id}/join`)).json(),
    onSuccess: () => {
      queryClient.invalidateQueries({ predicate: (query) => String(query.queryKey[0] ?? "").startsWith("/api/ideas") });
      toast({ title: "Removed", description: "It's no longer on your Plan." });
    },
  });

  const start = (idea: IdeaForCard & { id: string; myPicks?: string[] }, isAuthenticated: boolean) => {
    if (!isAuthenticated) {
      window.location.href = `/login?returnTo=${encodeURIComponent(`/ideas/${idea.id}`)}`;
      return;
    }
    const options = idea.dateOptions ?? [];
    if (options.length <= 1) {
      save.mutate({ id: idea.id, picks: options.map((option) => option.id) });
      return;
    }
    setPicking({ idea, picks: idea.myPicks?.length ? idea.myPicks : [] });
  };

  const dialog = (
    <Dialog open={!!picking} onOpenChange={(open) => !open && setPicking(null)}>
      <DialogContent className="max-w-md" data-testid="idea-pick-dates">
        <DialogHeader>
          <DialogTitle>Which dates work for you?</DialogTitle>
          <DialogDescription>Tick all that work. That is your vote; the owner picks the best date.</DialogDescription>
        </DialogHeader>
        <ul className="space-y-2">
          {(picking?.idea.dateOptions ?? []).map((option) => {
            const checked = !!picking?.picks.includes(option.id);
            return (
              <li key={option.id}>
                <label className={`flex cursor-pointer items-center gap-3 rounded-xl border px-4 py-3 ${checked ? "border-primary bg-primary/5" : ""}`}>
                  <input
                    type="checkbox"
                    className="h-4 w-4 accent-[hsl(var(--primary))]"
                    checked={checked}
                    onChange={() => setPicking((current) => current && ({
                      ...current,
                      picks: checked ? current.picks.filter((id) => id !== option.id) : [...current.picks, option.id],
                    }))}
                    data-testid={`idea-pick-${option.id}`}
                  />
                  <span className="font-medium">{describeDateOption(option)}</span>
                </label>
              </li>
            );
          })}
        </ul>
        <DialogFooter>
          <Button variant="outline" onClick={() => setPicking(null)}>Cancel</Button>
          <Button
            onClick={() => picking && save.mutate({ id: picking.idea.id, picks: picking.picks })}
            disabled={!picking?.picks.length || save.isPending}
            data-testid="idea-pick-save"
          >
            {save.isPending ? "Saving…" : "I'm in"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  return { start, leave: (id: string) => leave.mutate(id), dialog, pending: save.isPending };
}

export function PeopleIn({ people }: { people: Array<{ firstName: string; photoUrl: string | null }> }) {
  if (!people.length) return <p className="text-sm text-gray-500">Nobody yet. Be the first.</p>;
  return (
    <div className="flex items-center gap-3">
      <div className="flex -space-x-2">
        {people.slice(0, 6).map((person, index) => person.photoUrl ? (
          <img key={index} src={person.photoUrl} alt="" className="h-8 w-8 rounded-full border-2 border-white object-cover" />
        ) : (
          <span key={index} className="flex h-8 w-8 items-center justify-center rounded-full border-2 border-white bg-primary/10 text-xs font-bold text-primary">
            {person.firstName.charAt(0).toUpperCase()}
          </span>
        ))}
      </div>
      <p className="text-sm text-gray-700 dark:text-gray-300">
        <Users className="mr-1 inline h-4 w-4 text-gray-400" aria-hidden="true" />
        {people.length <= 3
          ? people.map((person) => person.firstName).join(", ").replace(/, ([^,]*)$/, " and $1")
          : `${people.slice(0, 2).map((person) => person.firstName).join(", ")} and ${people.length - 2} more`}
      </p>
    </div>
  );
}
