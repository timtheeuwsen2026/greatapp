import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, RefreshCw, Sparkles, Trash2, Pencil, UserX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { useAdminCity } from "@/hooks/useAdminCity";
import { apiRequest, readableError } from "@/lib/queryClient";
import { LIVE_CITIES } from "@shared/cities";
import { CATEGORY_GROUPS } from "@shared/eventCategories";
import { describeDateOption, type IdeaDateOption } from "@shared/ideaDates";
import {
  STARTER_LABEL,
  STARTER_MOMENTS,
  STARTER_NUDGE_AT,
  STARTER_SEEDS,
  WEEKDAYS,
  todayIn,
  upcomingMoments,
  type StarterMeta,
  type Weekday,
} from "@shared/starterIdeas";

/**
 * Admin: starter ideas (Tim, point 9; board ST1).
 *
 * Ten ideas valid in every city, each with three upcoming moments that move
 * forward every week by themselves. Nothing is booked and nothing goes to a
 * venue. Each city has its own copy, so people in Barcelona and Amsterdam are
 * never counted together, and an idea can be switched off where it does not
 * fit (swim club in winter).
 */

type StarterIdea = {
  id: string;
  title: string;
  description: string | null;
  city: string | null;
  photoUrl: string | null;
  published: boolean;
  hostUserId: string | null;
  hostFirstName: string | null;
  dateOptions: IdeaDateOption[];
  votes: Array<{ optionId: string; count: number }>;
  joinCount: number;
  starter: StarterMeta;
};

type FormState = {
  id: string | null;
  title: string;
  description: string;
  photoUrl: string;
  city: string;
  group: string;
  activity: string;
  needs: string;
  day: string;
  time: string;
  moments: Array<{ id?: string; start: string; time: string }>;
  published: boolean;
};

const QUERY_KEY = "/api/admin/starter-ideas";

function groupLabel(id: string): string {
  return CATEGORY_GROUPS.find((group) => group.id === id)?.label ?? id;
}

function usualTime(meta: StarterMeta): string {
  const day = WEEKDAYS.find((entry) => entry.id === meta.day)?.label;
  return [day, meta.time].filter(Boolean).join(" ") || "—";
}

function momentsFrom(day: string, time: string, city: string) {
  if (day === "") return [];
  const zone = LIVE_CITIES.find((entry) => entry.name === city)?.timeZone ?? "Europe/Madrid";
  return upcomingMoments(Number(day) as Weekday, time || null, todayIn(zone)).map((option) => ({
    id: option.id,
    start: option.start,
    time: option.time ?? "",
  }));
}

function emptyForm(city: string): FormState {
  return {
    id: null,
    title: "",
    description: "",
    photoUrl: "",
    city,
    group: "move",
    activity: "",
    needs: "",
    day: "6",
    time: "10:00",
    moments: momentsFrom("6", "10:00", city),
    published: true,
  };
}

function formFrom(idea: StarterIdea): FormState {
  return {
    id: idea.id,
    title: idea.title,
    description: idea.description ?? "",
    photoUrl: idea.photoUrl ?? "",
    city: idea.city ?? LIVE_CITIES[0].name,
    group: idea.starter.group,
    activity: idea.starter.activity ?? "",
    needs: idea.starter.needs ?? "",
    day: idea.starter.day == null ? "" : String(idea.starter.day),
    time: idea.starter.time ?? "",
    moments: idea.dateOptions.map((option) => ({ id: option.id, start: option.start, time: option.time ?? "" })),
    published: idea.published,
  };
}

export default function AdminStarterIdeas() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const adminCity = useAdminCity();
  const defaultCity = adminCity.param ?? LIVE_CITIES[0].name;
  const [form, setForm] = useState<FormState | null>(null);
  const [seedCity, setSeedCity] = useState<string>(adminCity.param ?? "all");

  const { data: ideas = [], isLoading, isError } = useQuery<StarterIdea[]>({
    queryKey: [QUERY_KEY, adminCity.query],
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: [QUERY_KEY] });
    queryClient.invalidateQueries({ queryKey: ["/api/ideas/open"] });
    queryClient.invalidateQueries({ queryKey: ["/api/starter-ideas"] });
  };
  const failed = (title: string) => (error: unknown) =>
    toast({ title, description: readableError(error, "Please try again."), variant: "destructive" });

  const save = useMutation({
    mutationFn: async (state: FormState) => {
      const body = {
        title: state.title,
        description: state.description,
        photoUrl: state.photoUrl,
        city: state.city,
        group: state.group,
        activity: state.activity || null,
        needs: state.needs,
        day: state.day === "" ? null : Number(state.day),
        time: state.time || null,
        dateOptions: state.moments
          .filter((moment) => moment.start)
          .map((moment) => ({ id: moment.id, start: moment.start, time: moment.time || null })),
        published: state.published,
      };
      const res = state.id
        ? await apiRequest("PATCH", `${QUERY_KEY}/${state.id}`, body)
        : await apiRequest("POST", QUERY_KEY, body);
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Starter idea saved" });
      setForm(null);
      refresh();
    },
    onError: failed("Could not save the starter idea"),
  });

  const toggle = useMutation({
    mutationFn: async ({ id, published }: { id: string; published: boolean }) =>
      (await apiRequest("PATCH", `${QUERY_KEY}/${id}`, { published })).json(),
    onSuccess: refresh,
    onError: failed("Could not switch it"),
  });

  const remove = useMutation({
    mutationFn: async (id: string) => (await apiRequest("DELETE", `${QUERY_KEY}/${id}`)).json(),
    onSuccess: (result: any) => {
      toast({ title: result?.deleted ? "Starter idea deleted" : "Switched off instead", description: result?.deleted ? undefined : "Something still points at it, so it was switched off." });
      refresh();
    },
    onError: failed("Could not delete it"),
  });

  const release = useMutation({
    mutationFn: async (id: string) => (await apiRequest("DELETE", `/api/ideas/${id}/host`)).json(),
    onSuccess: () => {
      toast({ title: "Host released", description: "Anyone can take it as host again." });
      refresh();
    },
    onError: failed("Could not release the host"),
  });

  const seed = useMutation({
    mutationFn: async (city: string) => (await apiRequest("POST", `${QUERY_KEY}/seed`, { city })).json(),
    onSuccess: (result: any) => {
      toast({
        title: result?.created ? `${result.created} starter ideas added` : "Nothing to add",
        description: result?.created ? "Each with three upcoming moments." : "The ten ideas are already there.",
      });
      refresh();
    },
    onError: failed("Could not add the starter ideas"),
  });

  const roll = useMutation({
    mutationFn: async () => (await apiRequest("POST", `${QUERY_KEY}/roll`)).json(),
    onSuccess: (result: any) => {
      toast({ title: result?.changed ? `Moments moved forward on ${result.changed} ideas` : "All moments are already upcoming" });
      refresh();
    },
    onError: failed("Could not move the moments"),
  });

  const patch = (next: Partial<FormState>) => setForm((current) => (current ? { ...current, ...next } : current));
  const activities = CATEGORY_GROUPS.flatMap((group) => group.activities);

  return (
    <div className="space-y-6" data-testid="admin-starter-ideas">
      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Sparkles className="h-5 w-5 text-indigo-600" /> Starter ideas
            </CardTitle>
            <CardDescription className="mt-1 max-w-2xl">
              Ideas shown on Events wherever someone logs in, each with {STARTER_MOMENTS} upcoming moments. Nothing is
              booked and nothing goes to a venue. People say I'm in on the moments that suit them, and invite friends
              with the normal share link. Showing: {adminCity.param ?? "all cities"}.
            </CardDescription>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setForm(emptyForm(defaultCity))} data-testid="button-add-starter">
              <Plus className="mr-1 h-4 w-4" /> Add a starter idea
            </Button>
            <Button variant="outline" onClick={() => roll.mutate()} disabled={roll.isPending}>
              <RefreshCw className="mr-1 h-4 w-4" /> Move moments forward
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-col gap-2 rounded-lg border border-dashed p-3 sm:flex-row sm:items-center">
            <span className="text-sm text-gray-700">Fill with the {STARTER_SEEDS.length} starter ideas in</span>
            <select
              className="h-9 rounded-md border px-2 text-sm"
              value={seedCity}
              onChange={(event) => setSeedCity(event.target.value)}
              data-testid="select-seed-city"
            >
              <option value="all">All open cities</option>
              {LIVE_CITIES.map((city) => (
                <option key={city.slug} value={city.name}>{city.name}</option>
              ))}
            </select>
            <Button size="sm" onClick={() => seed.mutate(seedCity)} disabled={seed.isPending} data-testid="button-seed-starters">
              {seed.isPending ? "Adding…" : "Fill"}
            </Button>
            <span className="text-xs text-gray-500">Ideas already there are skipped.</span>
          </div>

          {isLoading ? (
            <p className="text-sm text-gray-500">Loading starter ideas…</p>
          ) : isError ? (
            <p className="text-sm text-red-700">Could not load the starter ideas.</p>
          ) : ideas.length === 0 ? (
            <p className="text-sm text-gray-500">No starter ideas here yet. Fill with the ten, or add one.</p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {ideas.map((idea, index) => (
                <li key={idea.id} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-start" data-testid={`starter-row-${idea.id}`}>
                  <span className="w-6 text-sm text-gray-400">{index + 1}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-gray-900">{idea.title}</span>
                      <Badge variant="secondary">{groupLabel(idea.starter.group)}</Badge>
                      <span className="text-xs text-gray-500">{idea.city}</span>
                      {idea.hostUserId ? (
                        <Badge className="bg-emerald-100 text-emerald-800 hover:bg-emerald-100">Host: {idea.hostFirstName ?? "taken"}</Badge>
                      ) : (
                        <Badge variant="outline">No host yet</Badge>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs text-gray-600">
                      Needs: {idea.starter.needs || "—"} · Usual time: {usualTime(idea.starter)} · {idea.joinCount} in
                    </p>
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      {idea.dateOptions.map((option) => {
                        const count = idea.votes.find((vote) => vote.optionId === option.id)?.count ?? 0;
                        return (
                          <span
                            key={option.id}
                            className={`rounded-full border px-2 py-0.5 text-xs ${count >= STARTER_NUDGE_AT ? "border-emerald-400 bg-emerald-50" : ""}`}
                          >
                            {describeDateOption(option)} · {count} in
                          </span>
                        );
                      })}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Switch
                      checked={idea.published}
                      onCheckedChange={(published) => toggle.mutate({ id: idea.id, published })}
                      aria-label={idea.published ? "On" : "Off"}
                      data-testid={`switch-starter-${idea.id}`}
                    />
                    <Button size="icon" variant="ghost" onClick={() => setForm(formFrom(idea))} aria-label="Edit">
                      <Pencil className="h-4 w-4" />
                    </Button>
                    {idea.hostUserId && (
                      <Button size="icon" variant="ghost" onClick={() => release.mutate(idea.id)} aria-label="Release the host">
                        <UserX className="h-4 w-4" />
                      </Button>
                    )}
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label="Delete"
                      onClick={() => {
                        if (window.confirm(`Delete "${idea.title}" in ${idea.city}? People who said I'm in lose it.`)) remove.mutate(idea.id);
                      }}
                    >
                      <Trash2 className="h-4 w-4 text-red-600" />
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Settings for all starter ideas</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 text-sm sm:grid-cols-2">
          <p><strong>Moments shown: {STARTER_MOMENTS}.</strong> About 1, 2 and 3 weeks ahead, on the usual day and time. They move forward every week by themselves.</p>
          <p><strong>Photo: optional.</strong> Without one the card is dashed with the group colour.</p>
          <p><strong>Where: a public place near you.</strong> No address. The place is chosen later by whoever takes it.</p>
          <p><strong>Cities: one copy per city.</strong> Switch an idea off where it does not fit.</p>
          <p><strong>Nudge at {STARTER_NUDGE_AT} people in</strong> per moment. Anyone can take it as host; a venue or community can take it from the Collab board.</p>
          <p><strong>Label on the card: "{STARTER_LABEL}"</strong>, so nobody thinks a host has confirmed it.</p>
        </CardContent>
      </Card>

      <Dialog open={!!form} onOpenChange={(open) => { if (!open) setForm(null); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{form?.id ? "Edit starter idea" : "Add a starter idea"}</DialogTitle>
            <DialogDescription>Shown with the label "{STARTER_LABEL}" and no host until someone takes it.</DialogDescription>
          </DialogHeader>
          {form && (
            <form
              className="space-y-3"
              onSubmit={(event) => {
                event.preventDefault();
                save.mutate(form);
              }}
            >
              <div>
                <Label htmlFor="starter-title">Title</Label>
                <Input id="starter-title" value={form.title} onChange={(event) => patch({ title: event.target.value })} maxLength={120} required />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label htmlFor="starter-group">Group</Label>
                  <select id="starter-group" className="h-10 w-full rounded-md border px-2 text-sm" value={form.group} onChange={(event) => patch({ group: event.target.value })}>
                    {CATEGORY_GROUPS.map((group) => <option key={group.id} value={group.id}>{group.label}</option>)}
                  </select>
                </div>
                <div>
                  <Label htmlFor="starter-activity">Activity</Label>
                  <select id="starter-activity" className="h-10 w-full rounded-md border px-2 text-sm" value={form.activity} onChange={(event) => patch({ activity: event.target.value })}>
                    <option value="">None</option>
                    {activities.map((activity) => <option key={activity.id} value={activity.id}>{activity.label}</option>)}
                  </select>
                </div>
              </div>
              <div>
                <Label htmlFor="starter-description">Short description</Label>
                <Textarea id="starter-description" rows={2} value={form.description} onChange={(event) => patch({ description: event.target.value })} maxLength={600} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label htmlFor="starter-needs">Needs</Label>
                  <Input id="starter-needs" placeholder="A place for coffee, or Nothing" value={form.needs} onChange={(event) => patch({ needs: event.target.value })} maxLength={80} />
                </div>
                <div>
                  <Label htmlFor="starter-city">City</Label>
                  <select id="starter-city" className="h-10 w-full rounded-md border px-2 text-sm" value={form.city} onChange={(event) => patch({ city: event.target.value })}>
                    {LIVE_CITIES.map((city) => <option key={city.slug} value={city.name}>{city.name}</option>)}
                  </select>
                </div>
              </div>
              <div>
                <Label htmlFor="starter-photo">Photo URL (optional)</Label>
                <Input id="starter-photo" type="url" placeholder="https://…" value={form.photoUrl} onChange={(event) => patch({ photoUrl: event.target.value })} />
              </div>
              <div className="grid grid-cols-[1fr_1fr_auto] items-end gap-3">
                <div>
                  <Label htmlFor="starter-day">Usual day</Label>
                  <select id="starter-day" className="h-10 w-full rounded-md border px-2 text-sm" value={form.day} onChange={(event) => patch({ day: event.target.value })}>
                    <option value="">None (dates by hand)</option>
                    {WEEKDAYS.map((day) => <option key={day.id} value={day.id}>{day.label}</option>)}
                  </select>
                </div>
                <div>
                  <Label htmlFor="starter-time">Usual time</Label>
                  <Input id="starter-time" type="time" value={form.time} onChange={(event) => patch({ time: event.target.value })} />
                </div>
                <Button type="button" variant="outline" onClick={() => patch({ moments: momentsFrom(form.day, form.time, form.city) })} disabled={form.day === ""}>
                  Fill moments
                </Button>
              </div>
              <div className="space-y-2">
                <Label>The {STARTER_MOMENTS} moments</Label>
                {Array.from({ length: STARTER_MOMENTS }, (_, index) => form.moments[index] ?? { start: "", time: "" }).map((moment, index) => (
                  <div key={index} className="grid grid-cols-2 gap-2">
                    <Input
                      type="date"
                      aria-label={`Moment ${index + 1} date`}
                      value={moment.start}
                      onChange={(event) => {
                        const moments = Array.from({ length: STARTER_MOMENTS }, (_, i) => form.moments[i] ?? { start: "", time: "" });
                        // A new date is a new moment: its votes do not carry over.
                        moments[index] = { start: event.target.value, time: moment.time };
                        patch({ moments });
                      }}
                    />
                    <Input
                      type="time"
                      aria-label={`Moment ${index + 1} time`}
                      value={moment.time}
                      onChange={(event) => {
                        const moments = Array.from({ length: STARTER_MOMENTS }, (_, i) => form.moments[i] ?? { start: "", time: "" });
                        moments[index] = { ...moment, time: event.target.value };
                        patch({ moments });
                      }}
                    />
                  </div>
                ))}
                <p className="text-xs text-gray-500">With a usual day, passed moments are replaced every week by themselves.</p>
              </div>
              <div className="flex items-center justify-between rounded-md border p-3">
                <Label htmlFor="starter-published">On in {form.city}</Label>
                <Switch id="starter-published" checked={form.published} onCheckedChange={(published) => patch({ published })} />
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" onClick={() => setForm(null)}>Cancel</Button>
                <Button type="submit" disabled={save.isPending}>{save.isPending ? "Saving…" : "Save"}</Button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
