import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient, readableError } from "@/lib/queryClient";

type Kind = "community" | "affiliate";

type AdminProfile = {
  kind: Kind;
  userId: string;
  displayName: string | null;
  city: string | null;
  completed: boolean | null;
  createdAt: string | null;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  testAccount: boolean | null;
  promoterCode: string | null;
  events: number;
};

const KINDS: Array<{ id: Kind; label: string }> = [
  { id: "community", label: "Communities" },
  { id: "affiliate", label: "Affiliates" },
];

/**
 * Communities and affiliates (Tim, 10 Dec): every community and affiliate
 * profile, with Remove. Removing takes the profile off the site; the account,
 * its events, bookings and earnings stay.
 */
export default function AdminProfiles() {
  const { toast } = useToast();
  const [kind, setKind] = useState<Kind>("community");
  const [search, setSearch] = useState("");
  const words = search.trim();
  const queryKey = `/api/admin/profiles?kind=${kind}${words ? `&search=${encodeURIComponent(words)}` : ""}`;
  const { data: profiles = [], isLoading, error } = useQuery<AdminProfile[]>({ queryKey: [queryKey] });

  const remove = useMutation({
    mutationFn: async (profile: AdminProfile) =>
      (await apiRequest("DELETE", `/api/admin/profiles/${profile.kind}/${profile.userId}`)).json(),
    onSuccess: (result: any) => {
      queryClient.invalidateQueries({ predicate: (query) => String(query.queryKey[0] ?? "").startsWith("/api/admin/profiles") });
      queryClient.invalidateQueries({ queryKey: ["/api/profiles/communities"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/promoters"] });
      toast({ title: "Removed", description: result?.message });
    },
    onError: (err) => toast({ title: "Not removed", description: readableError(err), variant: "destructive" }),
  });

  const nameOf = (profile: AdminProfile) =>
    profile.displayName || [profile.firstName, profile.lastName].filter(Boolean).join(" ") || "No name";

  return (
    <Card data-testid="admin-profiles">
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Users className="h-5 w-5" /> Communities and affiliates</CardTitle>
        <CardDescription>
          Remove takes the community or affiliate profile off the site. The account, its events, bookings and earnings stay.
        </CardDescription>
        <div className="flex flex-wrap items-center gap-2 pt-2">
          {KINDS.map((entry) => (
            <Button
              key={entry.id}
              size="sm"
              variant={kind === entry.id ? "default" : "outline"}
              className="rounded-full"
              onClick={() => setKind(entry.id)}
              data-testid={`profiles-kind-${entry.id}`}
            >
              {entry.label}
            </Button>
          ))}
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search name or email"
            className="h-9 max-w-xs"
            data-testid="profiles-search"
          />
        </div>
      </CardHeader>
      <CardContent className="space-y-2">
        {isLoading ? (
          <p className="text-sm text-gray-500">Loading…</p>
        ) : error ? (
          <p className="text-sm text-red-600">The list could not load.</p>
        ) : profiles.length === 0 ? (
          <p className="rounded-xl border border-dashed p-6 text-center text-sm text-gray-500" data-testid="profiles-empty">Nothing here.</p>
        ) : (
          profiles.map((profile) => (
            <div key={`${profile.kind}-${profile.userId}`} className="flex flex-wrap items-center gap-3 rounded-xl border bg-white p-3 dark:bg-gray-900" data-testid={`profile-${profile.kind}-${profile.userId}`}>
              <div className="min-w-0 flex-1">
                <p className="font-semibold [overflow-wrap:anywhere]">
                  {nameOf(profile)}
                  {profile.testAccount && <Badge className="ml-2 bg-gray-100 text-gray-700">Test account</Badge>}
                  {profile.completed === false && <Badge className="ml-2 bg-amber-100 text-amber-900">Not finished</Badge>}
                </p>
                <p className="text-xs text-gray-500 [overflow-wrap:anywhere]">
                  {[profile.email, profile.city, `${profile.events} ${profile.events === 1 ? "event" : "events"}`, profile.kind === "affiliate" && profile.promoterCode ? `code ${profile.promoterCode}` : null]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
              <Button
                size="sm"
                variant="destructive"
                disabled={remove.isPending}
                onClick={() => {
                  const what = profile.kind === "community" ? "community" : "affiliate";
                  if (confirm(`Remove the ${what} "${nameOf(profile)}"? The account, its events and bookings stay.`)) remove.mutate(profile);
                }}
                data-testid={`profile-remove-${profile.kind}-${profile.userId}`}
              >
                Remove
              </Button>
            </div>
          ))
        )}
      </CardContent>
    </Card>
  );
}
