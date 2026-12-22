import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { Building, ExternalLink, Megaphone, Pencil, Plus, Search, Send, Trash2, Users, type LucideIcon } from "lucide-react";
import Navigation from "@/components/navigation";
import { CoverImage } from "@/components/CoverImage";
import { HandOverDialog } from "@/components/growth/HandOverDialog";
import { PartnerPageDialog, type PartnerPageTarget } from "@/components/growth/PartnerPageDialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient, readableError } from "@/lib/queryClient";
import { inCity } from "@shared/cities";
import { LISTING_KIND_WORD, LISTING_KINDS, type ListingKind, type PartnerRow } from "@shared/growth";

const KIND_ICON: Record<ListingKind, LucideIcon> = { venue: Building, community: Users, promoter: Megaphone };
const KIND_PLURAL: Record<ListingKind, string> = { venue: "Venues", community: "Communities", promoter: "Promoters" };
const STATUS: Record<PartnerRow["status"], { label: string; className: string }> = {
  live: { label: "Live", className: "bg-green-100 text-green-800" },
  draft: { label: "Not finished", className: "bg-gray-100 text-gray-700" },
  review: { label: "Waiting for approval", className: "bg-yellow-100 text-yellow-800" },
  rejected: { label: "Rejected", className: "bg-red-100 text-red-800" },
};

/**
 * Partners of a city (Tim, 21 Dec, point 123): where a growth manager sets up
 * venues, communities and promoters, and hands them over to their owners.
 */
export default function GrowthPartnersPage() {
  const { isAuthenticated, isLoading: authLoading } = useAuth();
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const [kind, setKind] = useState<ListingKind>("venue");
  const [city, setCity] = useState("");
  const [search, setSearch] = useState("");
  const [waitingOnly, setWaitingOnly] = useState(false);
  const [editing, setEditing] = useState<PartnerPageTarget | null>(null);
  const [handing, setHanding] = useState<PartnerRow | null>(null);
  const [removing, setRemoving] = useState<PartnerRow | null>(null);

  useEffect(() => {
    if (!authLoading && !isAuthenticated) setLocation(`/login?returnTo=${encodeURIComponent("/growth")}`);
  }, [authLoading, isAuthenticated, setLocation]);

  const { data, isLoading, error } = useQuery<{ cities: string[]; items: PartnerRow[] }>({
    queryKey: ["/api/growth/partners"],
    enabled: isAuthenticated,
    retry: false,
    // Coming back from the venue form shows what was just changed there.
    refetchOnMount: "always",
  });
  const cities = useMemo(() => data?.cities ?? [], [data]);
  const inPlace = useMemo(() => (data?.items ?? []).filter((row) => !city || inCity(row.city, city)), [data, city]);
  const words = search.trim().toLowerCase();
  const rows = inPlace.filter((row) => row.kind === kind && (!waitingOnly || row.unclaimed) && (!words || row.name.toLowerCase().includes(words)));

  const remove = useMutation({
    mutationFn: async (row: PartnerRow) => (await apiRequest("DELETE", `/api/growth/listings/${row.listingId}`)).json() as Promise<{ message: string }>,
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: ["/api/growth/partners"] });
      toast({ title: result.message });
    },
    onError: (failure) => toast({ title: "Not removed", description: readableError(failure), variant: "destructive" }),
  });

  const edit = (row: PartnerRow) => (row.kind === "venue"
    ? setLocation(`/venues/new?edit=${row.venueId}&from=growth`)
    : setEditing({ kind: row.kind, listingId: row.listingId! }));

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
      <Navigation />
      <main className="mx-auto max-w-5xl px-4 py-10 sm:px-6">
        {error ? (
          <Card data-testid="growth-no-access">
            <CardContent className="py-12 text-center">
              <h1 className="text-xl font-semibold">{/^403/.test((error as Error).message) ? "This page is for growth managers" : "Partners could not be loaded"}</h1>
              <p className="mt-2 text-sm text-muted-foreground">{/^403/.test((error as Error).message) ? "Ask an admin to add you, with the email address you log in with." : "Reload the page to try again."}</p>
              <Button asChild variant="outline" className="mt-5"><Link href="/">Go to the homepage</Link></Button>
            </CardContent>
          </Card>
        ) : isLoading || authLoading || !data ? (
          <div className="py-20 text-center text-sm text-muted-foreground">Loading…</div>
        ) : (
          <>
            <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <h1 className="text-3xl font-bold" data-testid="growth-title">Partners in {city || cities.join(" and ")}</h1>
                <p className="mt-1 text-sm text-muted-foreground">Set up a page for a partner, then hand it over to its owner.</p>
              </div>
              <Button onClick={() => setEditing({ kind })} data-testid="button-add-partner"><Plus className="mr-2 h-4 w-4" />Add a {LISTING_KIND_WORD[kind].toLowerCase()}</Button>
            </div>

            <div className="mt-6 flex flex-wrap gap-2" role="tablist" aria-label="Kind of partner">
              {LISTING_KINDS.map((option) => (
                <button
                  key={option}
                  type="button"
                  role="tab"
                  aria-selected={kind === option}
                  onClick={() => setKind(option)}
                  className={`min-h-11 rounded-full px-4 text-sm font-medium ${kind === option ? "bg-primary text-white" : "border bg-white text-gray-700 dark:bg-gray-800 dark:text-gray-200"}`}
                  data-testid={`tab-growth-${option}`}
                >
                  {KIND_PLURAL[option]} ({inPlace.filter((row) => row.kind === option).length})
                </button>
              ))}
            </div>

            <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
                <Input className="pl-9" placeholder="Search by name" aria-label="Search by name" value={search} onChange={(event) => setSearch(event.target.value)} data-testid="input-growth-search" />
              </div>
              {cities.length > 1 && (
                <select className="rounded-md border bg-white px-3 py-2 text-sm dark:bg-gray-800" aria-label="City" value={city} onChange={(event) => setCity(event.target.value)} data-testid="select-growth-city">
                  <option value="">All my cities</option>
                  {cities.map((name) => <option key={name} value={name}>{name}</option>)}
                </select>
              )}
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" className="h-4 w-4" checked={waitingOnly} onChange={(event) => setWaitingOnly(event.target.checked)} data-testid="check-growth-waiting" />
                Only without an owner
              </label>
            </div>

            <ul className="mt-5 space-y-3" data-testid="growth-list">
              {rows.length === 0 && (
                <li className="rounded-xl border border-dashed bg-white px-4 py-10 text-center text-sm text-muted-foreground dark:bg-gray-800">
                  {words || waitingOnly ? "Nothing matches." : `No ${KIND_PLURAL[kind].toLowerCase()} here yet. Add the first one.`}
                </li>
              )}
              {rows.map((row) => {
                const Icon = KIND_ICON[row.kind];
                return (
                  <li key={row.key} className="flex flex-col gap-4 rounded-xl border bg-white p-4 dark:bg-gray-800 sm:flex-row sm:items-center" data-testid={`partner-${row.key}`}>
                    <div className="flex min-w-0 flex-1 items-center gap-4">
                      <CoverImage
                        src={row.photoUrl || ""}
                        alt=""
                        className="h-14 w-14 shrink-0 rounded-lg object-cover"
                        fallback={<div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg bg-gray-100 dark:bg-gray-700"><Icon className="h-6 w-6 text-gray-400" /></div>}
                      />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2 font-semibold">
                          <span className="break-words">{row.name}</span>
                          <Badge className={STATUS[row.status].className}>{STATUS[row.status].label}</Badge>
                        </div>
                        <p className="text-sm text-muted-foreground">
                          {[row.city, row.unclaimed ? (row.invitedAt ? "Link sent, no owner yet" : "No owner yet") : row.ownerName ? `Owner: ${row.ownerName}` : "Has an owner", row.setUpBy ? `Set up by ${row.setUpBy}` : null].filter(Boolean).join(" · ")}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {row.publicPath && (
                        <Button asChild size="sm" variant="ghost"><Link href={row.publicPath}><ExternalLink className="mr-1.5 h-4 w-4" />View</Link></Button>
                      )}
                      {row.unclaimed && (
                        <>
                          <Button size="sm" variant="outline" onClick={() => edit(row)} data-testid={`button-edit-${row.key}`}><Pencil className="mr-1.5 h-4 w-4" />Edit</Button>
                          <Button size="sm" onClick={() => setHanding(row)} data-testid={`button-hand-over-${row.key}`}><Send className="mr-1.5 h-4 w-4" />Hand over</Button>
                          <Button size="sm" variant="ghost" aria-label={`Remove ${row.name}`} onClick={() => setRemoving(row)} data-testid={`button-remove-${row.key}`}><Trash2 className="h-4 w-4" /></Button>
                        </>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </main>

      <PartnerPageDialog target={editing} cities={cities} onClose={() => setEditing(null)} />
      <HandOverDialog row={handing} onClose={() => setHanding(null)} />
      <AlertDialog open={!!removing} onOpenChange={(open) => { if (!open) setRemoving(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {removing?.name}?</AlertDialogTitle>
            <AlertDialogDescription>The page goes off the site and its link stops working. This cannot be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (removing) remove.mutate(removing); setRemoving(null); }} data-testid="button-confirm-remove">Remove</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
