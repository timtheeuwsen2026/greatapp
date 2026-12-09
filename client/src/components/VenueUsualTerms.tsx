import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { apiRequest, readableError } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Switch } from "@/components/ui/switch";
import {
  USUAL_TERM_TYPES,
  defaultUsualTerm,
  usualTermLine,
  type UsualTerm,
  type UsualTermType,
} from "@shared/venueUsualTerms";

type TermsResponse = { terms: UsualTerm[]; askMeFirst: boolean; lines: string[] };

const numberOrNull = (value: string) => (value === "" ? null : Number(value));

/**
 * Your usual terms (Tim, point 78; board Slot 6, "How do you like to work
 * together"). Every collab starts from these and the venue can change them per
 * collab in the deal room. Match cards show them with amounts.
 */
export function VenueUsualTerms({ venueId }: { venueId: string }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const key = [`/api/venues/${venueId}/usual-terms`];
  const { data, isLoading } = useQuery<TermsResponse>({ queryKey: key, enabled: !!venueId });
  const [terms, setTerms] = useState<UsualTerm[]>([]);
  const [askMeFirst, setAskMeFirst] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (!data) return;
    setTerms(Array.isArray(data.terms) ? data.terms : []);
    setAskMeFirst(!!data.askMeFirst);
    setDirty(false);
  }, [data]);

  const find = (type: UsualTermType) => terms.find((term) => term.type === type);
  const toggle = (type: UsualTermType) => {
    setDirty(true);
    setTerms((current) => (current.some((term) => term.type === type)
      ? current.filter((term) => term.type !== type)
      : [...current, defaultUsualTerm(type)]));
  };
  const update = (type: UsualTermType, patch: Partial<UsualTerm>) => {
    setDirty(true);
    setTerms((current) => current.map((term) => (term.type === type ? { ...term, ...patch } : term)));
  };

  const save = useMutation({
    mutationFn: async () => (await apiRequest("PUT", `/api/venues/${venueId}/usual-terms`, { terms, askMeFirst })).json(),
    onSuccess: (result: TermsResponse) => {
      queryClient.setQueryData(key, result);
      toast({ title: "Usual terms saved", description: "Every collab starts from these. You can change them per collab." });
    },
    onError: (error) => toast({ title: "Could not save your terms", description: readableError(error), variant: "destructive" }),
  });

  const field = "h-9 rounded-md border border-input bg-background px-2 text-sm";

  return (
    <div className="space-y-3 rounded-2xl border bg-white p-4 dark:bg-gray-900" data-testid="usual-terms">
      <div>
        <h3 className="text-base font-extrabold">Your usual terms</h3>
        <p className="text-sm text-gray-600 dark:text-gray-400">
          How do you like to work together? Every collab starts from these and you can change them there. Partners see
          them on your card in Match.
        </p>
      </div>

      {isLoading ? (
        <div className="h-24 animate-pulse rounded-xl bg-gray-100" />
      ) : (
        <div className="grid gap-2 md:grid-cols-2">
          {USUAL_TERM_TYPES.map((type) => {
            const term = find(type.id);
            const on = !!term;
            return (
              <div
                key={type.id}
                className={`rounded-xl border p-3 ${on ? "border-primary/50 bg-primary/5" : "border-gray-200"}`}
                data-testid={`usual-term-${type.id}`}
              >
                <button type="button" onClick={() => toggle(type.id)} className="flex w-full items-start gap-2 text-left" aria-pressed={on}>
                  <span className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${on ? "border-primary bg-primary text-white" : "border-gray-300"}`}>
                    {on && <Check className="h-3.5 w-3.5" />}
                  </span>
                  <span>
                    <span className="block text-sm font-extrabold">{type.label}</span>
                    <span className="block text-xs text-gray-500">{type.hint}</span>
                  </span>
                </button>

                {term && type.id === "space_fee" && (
                  <div className="mt-2 flex flex-wrap items-center gap-2 pl-7">
                    <span className="text-sm text-gray-500">€</span>
                    <input type="number" min={0} className={`${field} w-24`} value={term.amount ?? ""} onChange={(event) => update(type.id, { amount: numberOrNull(event.target.value) })} aria-label="Price" />
                    {(["hour", "person"] as const).map((unit) => (
                      <button
                        key={unit}
                        type="button"
                        onClick={() => update(type.id, { unit })}
                        className={`h-8 rounded-full px-3 text-xs font-extrabold ${term.unit === unit ? "bg-primary text-white" : "border border-gray-300"}`}
                      >
                        per {unit}
                      </button>
                    ))}
                  </div>
                )}
                {term && type.id === "milestone_barter" && (
                  <div className="mt-2 flex flex-wrap items-center gap-2 pl-7 text-sm">
                    <span className="text-gray-500">Reward after</span>
                    <input type="number" min={1} className={`${field} w-20`} value={term.target ?? ""} onChange={(event) => update(type.id, { target: numberOrNull(event.target.value) })} aria-label="People" />
                    <span className="text-gray-500">people:</span>
                    <input className={`${field} w-32`} value={term.reward ?? ""} onChange={(event) => update(type.id, { reward: event.target.value })} aria-label="Reward" />
                  </div>
                )}
                {term && (type.id === "commission_per_ticket" || type.id === "member_discount") && (
                  <div className="mt-2 flex items-center gap-2 pl-7 text-sm">
                    <input type="number" min={0} max={100} className={`${field} w-20`} value={term.percentage ?? ""} onChange={(event) => update(type.id, { percentage: numberOrNull(event.target.value) })} aria-label="Percentage" />
                    <span className="text-gray-500">%</span>
                  </div>
                )}
                {term && (type.id === "custom" || type.id === "brand_barter" || type.id === "content_license") && (
                  <div className="mt-2 pl-7">
                    <input
                      className={`${field} w-full`}
                      value={term.note ?? ""}
                      placeholder={type.id === "custom" ? "Say it in words" : "Optional: what exactly"}
                      onChange={(event) => update(type.id, { note: event.target.value })}
                      aria-label="In words"
                    />
                  </div>
                )}
                {term && <p className="mt-2 pl-7 text-xs font-semibold text-primary">{usualTermLine(term)}</p>}
              </div>
            );
          })}
        </div>
      )}

      <label className="flex items-center justify-between gap-3 rounded-xl border p-3">
        <span>
          <span className="block text-sm font-extrabold">Ask me first</span>
          <span className="block text-xs text-gray-500">You approve every collab request. A match is only a request until you accept it.</span>
        </span>
        <Switch
          checked={askMeFirst}
          onCheckedChange={(value) => {
            setAskMeFirst(value);
            setDirty(true);
          }}
          data-testid="usual-terms-ask-first"
        />
      </label>

      <button
        type="button"
        disabled={!dirty || save.isPending}
        onClick={() => save.mutate()}
        className="h-10 rounded-2xl bg-primary px-5 text-sm font-extrabold text-white disabled:opacity-50"
        data-testid="usual-terms-save"
      >
        {save.isPending ? "Saving…" : "Save usual terms"}
      </button>
    </div>
  );
}
