import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient, readableError } from "@/lib/queryClient";
import { LIVE_CITIES } from "@shared/cities";

type Manager = { id: string; email: string; name: string | null; cities: string[]; hasAccount: boolean; pages: number; handedOver: number };

const KEY = ["/api/admin/growth-managers"];

function CityChecks({ id, value, onChange }: { id: string; value: string[]; onChange: (cities: string[]) => void }) {
  return (
    <div className="flex flex-wrap gap-4" role="group" aria-label="Cities">
      {LIVE_CITIES.map((city) => (
        <div key={city.slug} className="flex items-center gap-2">
          <Checkbox
            id={`${id}-${city.slug}`}
            checked={value.includes(city.name)}
            onCheckedChange={(next) => onChange(next === true ? [...value, city.name] : value.filter((name) => name !== city.name))}
            data-testid={`${id}-${city.slug}`}
          />
          <Label htmlFor={`${id}-${city.slug}`} className="font-normal">{city.name}</Label>
        </div>
      ))}
    </div>
  );
}

/** Admin: who may set up partners, and in which cities (Tim, 21 Dec, point 123). */
export function AdminGrowthManagers() {
  const { toast } = useToast();
  const [draft, setDraft] = useState({ name: "", email: "", cities: [] as string[] });
  const [editing, setEditing] = useState<{ id: string; name: string; cities: string[] } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const { data: managers, isLoading, isError } = useQuery<Manager[]>({ queryKey: KEY, retry: false });

  const run = useMutation({
    mutationFn: async (input: { method: "POST" | "PUT" | "DELETE"; id?: string; body?: unknown }) =>
      (await apiRequest(input.method, `/api/admin/growth-managers${input.id ? `/${input.id}` : ""}`, input.body)).json(),
    onSuccess: async (result, input) => {
      await queryClient.invalidateQueries({ queryKey: KEY });
      if (input.method === "POST") {
        toast(result?.mailed === false
          ? { title: "Added, but the email was not sent", description: `Tell ${draft.email} to log in and open greatexperiences.ai/growth.` }
          : { title: "Growth manager added", description: `${draft.email} gets an email with the link.` });
        setDraft({ name: "", email: "", cities: [] });
      } else toast({ title: input.method === "PUT" ? "Saved" : result?.message ?? "Removed" });
      setEditing(null);
      setRemoving(null);
    },
    onError: (error) => toast({ title: "Not saved", description: readableError(error), variant: "destructive" }),
  });

  return (
    <div className="space-y-6" data-testid="admin-growth-managers">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-xl font-semibold">Growth managers</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            They set up venues, communities and promoters in their cities and hand them over to the owners. They cannot see payouts, bookings or this dashboard.
          </p>
        </div>
        <Button asChild variant="outline"><Link href="/growth">See all partner pages</Link></Button>
      </div>

      <Card>
        <CardContent className="p-5">
          <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); run.mutate({ method: "POST", body: draft }); }}>
            <h3 className="font-semibold">Add someone</h3>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="growth-name">Name</Label>
                <Input id="growth-name" value={draft.name} maxLength={120} onChange={(event) => setDraft({ ...draft, name: event.target.value })} data-testid="input-growth-name" />
              </div>
              <div className="space-y-2">
                <Label htmlFor="growth-email">Email they log in with *</Label>
                <Input id="growth-email" type="email" required value={draft.email} onChange={(event) => setDraft({ ...draft, email: event.target.value })} data-testid="input-growth-email" />
              </div>
            </div>
            <CityChecks id="growth-city" value={draft.cities} onChange={(cities) => setDraft({ ...draft, cities })} />
            <Button type="submit" disabled={run.isPending || !draft.email.trim() || !draft.cities.length} data-testid="button-add-growth-manager">Add growth manager</Button>
          </form>
        </CardContent>
      </Card>

      {isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : isError ? (
        <p className="text-sm text-destructive" role="alert">Growth managers could not be loaded.</p>
      ) : !managers?.length ? (
        <p className="text-sm text-muted-foreground" data-testid="growth-managers-empty">Nobody yet.</p>
      ) : (
        <ul className="space-y-3">
          {managers.map((person) => (
            <li key={person.id} className="rounded-xl border bg-white p-4 dark:bg-gray-800" data-testid={`growth-manager-${person.id}`}>
              {editing?.id === person.id ? (
                <div className="space-y-4">
                  <Input aria-label="Name" value={editing.name} maxLength={120} onChange={(event) => setEditing({ ...editing, name: event.target.value })} />
                  <CityChecks id={`edit-${person.id}`} value={editing.cities} onChange={(cities) => setEditing({ ...editing, cities })} />
                  <div className="flex gap-2">
                    <Button size="sm" disabled={run.isPending || !editing.cities.length} onClick={() => run.mutate({ method: "PUT", id: person.id, body: { name: editing.name, cities: editing.cities } })}>Save</Button>
                    <Button size="sm" variant="outline" onClick={() => setEditing(null)}>Cancel</Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="break-all font-semibold">{person.name ? `${person.name} · ${person.email}` : person.email}</p>
                    <p className="text-sm text-muted-foreground">
                      {[person.cities.join(" and "), person.hasAccount ? `${person.pages} ${person.pages === 1 ? "page" : "pages"} set up, ${person.handedOver} handed over` : "No account yet: they sign up with this email"].join(" · ")}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <Button size="sm" variant="outline" onClick={() => { setRemoving(null); setEditing({ id: person.id, name: person.name ?? "", cities: person.cities }); }}>Change</Button>
                    {removing === person.id ? (
                      <Button size="sm" variant="destructive" disabled={run.isPending} onClick={() => run.mutate({ method: "DELETE", id: person.id })} data-testid={`button-confirm-remove-growth-${person.id}`}>Yes, remove</Button>
                    ) : (
                      <Button size="sm" variant="ghost" onClick={() => setRemoving(person.id)} data-testid={`button-remove-growth-${person.id}`}>Remove</Button>
                    )}
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
