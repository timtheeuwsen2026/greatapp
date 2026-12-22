import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useLocation, useRoute } from "wouter";
import { ArrowRight, MapPin } from "lucide-react";
import Navigation from "@/components/navigation";
import { CoverImage } from "@/components/CoverImage";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient, readableError } from "@/lib/queryClient";
import { LISTING_KIND_WORD, type ListingKind } from "@shared/growth";

type Claim = {
  status: "open" | "taken" | "yours";
  kind: ListingKind;
  name: string;
  city: string;
  photoUrl: string | null;
  setUpBy: string | null;
  home: string;
};

/** /claim/<token>: the owner takes over the page that was made for them (point 123). */
export default function ClaimPage() {
  const [, params] = useRoute("/claim/:token");
  const token = params?.token ?? "";
  const { isAuthenticated, isLoading: authLoading, user, refreshUser } = useAuth();
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const [agreed, setAgreed] = useState(false);
  const [problem, setProblem] = useState("");

  const { data: claim, isLoading, error } = useQuery<Claim>({ queryKey: ["/api/claim", token], enabled: !!token && !authLoading, retry: false });

  const take = useMutation({
    mutationFn: async () => (await apiRequest("POST", `/api/claim/${token}`, { acceptTerms: agreed })).json() as Promise<{ home: string; name: string }>,
    onSuccess: async (result) => {
      // The account has a new role now: read it before opening its dashboard.
      await refreshUser().catch(() => null);
      queryClient.removeQueries({ queryKey: ["/api/claim", token] });
      toast({ title: `${result.name} is yours`, description: "You can edit it and set up your payouts here." });
      setLocation(result.home);
    },
    onError: (failure) => setProblem(readableError(failure)),
  });

  const box = (title: string, text: string, action: React.ReactNode, testId: string) => (
    <Card data-testid={testId}><CardContent className="space-y-3 py-10 text-center">
      <h1 className="text-2xl font-bold">{title}</h1>
      <p className="text-sm text-muted-foreground">{text}</p>
      <div className="pt-2">{action}</div>
    </CardContent></Card>
  );
  const word = claim ? LISTING_KIND_WORD[claim.kind].toLowerCase() : "";

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
      <Navigation />
      <main className="mx-auto max-w-lg px-4 py-12">
        {isLoading || authLoading ? (
          <div className="py-20 text-center text-sm text-muted-foreground">Loading…</div>
        ) : error || !claim ? (
          box("This link does not work", error ? readableError(error) : "Ask the person who sent it for a new one.", <Button asChild variant="outline"><Link href="/">Go to the homepage</Link></Button>, "claim-gone")
        ) : claim.status === "yours" ? (
          box(`${claim.name} is yours`, "You already took this page over.", <Button asChild><Link href={claim.home}>Open my dashboard</Link></Button>, "claim-yours")
        ) : claim.status === "taken" ? (
          box("This page already has an owner", `${claim.name} was taken over with this link. If that was you, log in with that account.`, <Button asChild variant="outline"><Link href="/">Go to the homepage</Link></Button>, "claim-taken")
        ) : (
          <Card className="overflow-hidden" data-testid="claim-open">
            <CoverImage src={claim.photoUrl || ""} alt={claim.name} className="h-48 w-full object-cover" fallback={null} />
            <CardContent className="space-y-5 p-6">
              <div>
                <p className="text-sm font-medium text-primary">{claim.setUpBy ? `${claim.setUpBy} from Great made this for you` : "Great made this for you"}</p>
                <h1 className="mt-1 text-2xl font-bold" data-testid="claim-name">{claim.name}</h1>
                <p className="mt-1 flex items-center gap-1.5 text-sm text-muted-foreground"><MapPin className="h-4 w-4" />{LISTING_KIND_WORD[claim.kind]} in {claim.city}</p>
              </div>
              <p className="text-sm text-gray-700 dark:text-gray-300">
                Take over this {word} page. From then on only you can edit it, answer its messages and receive its payouts.
              </p>
              {!isAuthenticated ? (
                <Button className="w-full" onClick={() => { window.location.href = `/login?returnTo=${encodeURIComponent(`/claim/${token}`)}`; }} data-testid="claim-login">
                  Log in or make an account <ArrowRight className="ml-2 h-4 w-4" />
                </Button>
              ) : (
                <div className="space-y-4">
                  <p className="text-sm text-muted-foreground">It is added to your account{(user as any)?.email ? ` ${(user as any).email}` : ""}.</p>
                  <div className="flex items-start gap-2">
                    <Checkbox id="claim-terms" checked={agreed} onCheckedChange={(next) => { setAgreed(next === true); setProblem(""); }} data-testid="claim-terms" />
                    <Label htmlFor="claim-terms" className="text-sm font-normal leading-5">
                      I run {claim.name}, and I agree to the <a className="underline" href="/terms" target="_blank" rel="noreferrer">terms</a>.
                    </Label>
                  </div>
                  {problem && <p className="text-sm font-medium text-destructive" role="alert" data-testid="claim-error">{problem}</p>}
                  <Button className="w-full" disabled={!agreed || take.isPending} onClick={() => { setProblem(""); take.mutate(); }} data-testid="claim-take">
                    {take.isPending ? "One moment…" : "Take over this page"}
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>
        )}
      </main>
    </div>
  );
}
