import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, readableError } from "@/lib/queryClient";

type UnfinishedSignup = {
  id: string;
  email: string;
  firstName: string | null;
  role: string | null;
  createdAt: string | null;
  emailConfirmed: boolean;
};

const ROLE_WORD: Record<string, string> = {
  participant: "Participant",
  creator: "Organiser",
  venue_provider: "Venue",
  service_provider: "Service provider",
  promoter: "Promoter",
};

const FIRST_ROWS = 5;

/**
 * People who signed up but never came in (Tim, 21 Dec: PRTNBAR). They have a
 * login but no account on Great yet, so no other list can show them.
 */
export function AdminUnfinishedSignups({ search }: { search: string }) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const wanted = search.trim();
  const { data, isError } = useQuery<{ available: boolean; items: UnfinishedSignup[] }>({
    queryKey: ["/api/admin/unfinished-signups", { search: wanted }],
    retry: false,
  });
  const resend = useMutation({
    mutationFn: async (email: string) => (await apiRequest("POST", "/api/admin/unfinished-signups/resend", { email })).json(),
    onSuccess: (result: { message?: string }) => toast({ title: "Link sent", description: result?.message }),
    onError: (error) => toast({ title: "Not sent", description: readableError(error), variant: "destructive" }),
  });

  if (isError) {
    return <p className="text-sm text-red-700" data-testid="unfinished-signups-error">Could not load unfinished sign-ups.</p>;
  }
  const items = data?.items ?? [];
  if (!items.length) return null;
  const shown = open ? items : items.slice(0, FIRST_ROWS);

  return (
    <Card data-testid="unfinished-signups">
      <CardContent className="space-y-3 p-5">
        <div>
          <h3 className="font-semibold">Started signing up, never finished ({items.length})</h3>
          <p className="text-sm text-muted-foreground">
            They have no account on Great yet, so they are in no other list. Shown for every city. Send a new link to let them in.
          </p>
        </div>
        <ul className="divide-y">
          {shown.map((person) => (
            <li key={person.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5" data-testid={`unfinished-signup-${person.id}`}>
              <div className="min-w-0">
                <p className="break-all text-sm font-medium">{person.firstName ? `${person.firstName} · ${person.email}` : person.email}</p>
                <p className="text-xs text-muted-foreground">
                  {[
                    person.role ? ROLE_WORD[person.role] ?? person.role.replace(/_/g, " ") : null,
                    person.createdAt ? new Date(person.createdAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : null,
                    person.emailConfirmed ? "Email confirmed, never logged in" : "Email not confirmed",
                  ].filter(Boolean).join(" · ")}
                </p>
              </div>
              <Button
                size="sm"
                variant="outline"
                disabled={resend.isPending}
                onClick={() => resend.mutate(person.email)}
                data-testid={`unfinished-signup-resend-${person.id}`}
              >
                Send new link
              </Button>
            </li>
          ))}
        </ul>
        {items.length > FIRST_ROWS && (
          <button type="button" className="text-sm font-semibold text-primary hover:underline" onClick={() => setOpen((value) => !value)}>
            {open ? "Show fewer" : `Show all ${items.length}`}
          </button>
        )}
      </CardContent>
    </Card>
  );
}
