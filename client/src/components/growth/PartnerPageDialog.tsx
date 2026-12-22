import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { PhotoPreview, SharedPhotoUpload } from "@/components/SharedPhotoUpload";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient, readableError } from "@/lib/queryClient";
import { LISTING_KIND_WORD, listingInputSchema, type ListingKind } from "@shared/growth";
import { OTHER_ID, PARTNER_CATEGORIES, PROMOTER_TYPES } from "@shared/partnerTaxonomy";

export type PartnerPageTarget = { kind: ListingKind; listingId?: string };

type Fields = {
  name: string; city: string; contactEmail: string; venueType: "daytime" | "multi_day"; bio: string; photoUrl: string; link: string;
  category: string; categoryOther: string; promoterType: string; promoterTypeOther: string;
};

const EMPTY: Fields = {
  name: "", city: "", contactEmail: "", venueType: "daytime", bio: "", photoUrl: "", link: "",
  category: "", categoryOther: "", promoterType: "", promoterTypeOther: "",
};

const selectClass = "w-full rounded-md border bg-white px-3 py-2 text-sm dark:bg-gray-800";

/** Add a venue, community or promoter, or edit one nobody has taken over yet. */
export function PartnerPageDialog({ target, cities, onClose }: { target: PartnerPageTarget | null; cities: string[]; onClose: () => void }) {
  const { toast } = useToast();
  const [, setLocation] = useLocation();
  const [fields, setFields] = useState<Fields>(EMPTY);
  const [problem, setProblem] = useState<{ message: string; field: string | null } | null>(null);
  const kind = target?.kind ?? "venue";
  const listingId = target?.listingId;
  const word = LISTING_KIND_WORD[kind].toLowerCase();

  const { data: saved, isLoading, isError } = useQuery<Partial<Record<keyof Fields, string | null>>>({
    queryKey: ["/api/growth/listings", listingId],
    enabled: !!listingId,
    staleTime: 0,
  });

  useEffect(() => {
    if (!target) return;
    setProblem(null);
    if (!listingId) setFields({ ...EMPTY, city: cities.length === 1 ? cities[0] : "" });
  }, [target, listingId, cities]);

  useEffect(() => {
    if (!listingId || !saved) return;
    const text = (key: keyof Fields) => saved[key] ?? "";
    setFields({
      ...EMPTY, name: text("name"), city: text("city"), contactEmail: text("contactEmail"), bio: text("bio"), photoUrl: text("photoUrl"), link: text("link"),
      category: text("category"), categoryOther: text("categoryOther"), promoterType: text("promoterType"), promoterTypeOther: text("promoterTypeOther"),
    });
  }, [listingId, saved]);

  const set = <K extends keyof Fields>(key: K, value: Fields[K]) => {
    setFields((current) => ({ ...current, [key]: value }));
    setProblem((current) => (current?.field === key ? null : current));
  };

  const save = useMutation({
    mutationFn: async () => {
      const response = listingId
        ? await apiRequest("PUT", `/api/growth/listings/${listingId}`, fields)
        : await apiRequest("POST", "/api/growth/listings", { ...fields, kind });
      return response.json() as Promise<{ id: string; venueId?: string | null }>;
    },
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: ["/api/growth/partners"] });
      if (listingId) queryClient.removeQueries({ queryKey: ["/api/growth/listings", listingId] });
      onClose();
      if (!listingId && kind === "venue" && result.venueId) {
        toast({ title: "Venue started", description: "Fill in the rest, then publish it." });
        setLocation(`/venues/new?edit=${result.venueId}&from=growth`);
        return;
      }
      toast({ title: listingId ? "Saved" : `${fields.name.trim()} is live`, description: listingId ? undefined : "Send its owner the link when you are ready." });
    },
    onError: (error) => setProblem({ message: readableError(error), field: null }),
  });

  const submit = () => {
    const checked = listingInputSchema.safeParse({ ...fields, kind });
    if (!checked.success) {
      const issue = checked.error.issues[0];
      setProblem({ message: issue.message, field: String(issue.path[0] ?? "") || null });
      return;
    }
    setProblem(null);
    save.mutate();
  };

  const wrong = (key: keyof Fields) => problem?.field === key;
  const errorOf = (key: keyof Fields) => wrong(key) && <p className="text-sm font-medium text-destructive" role="alert">{problem!.message}</p>;

  return (
    <Dialog open={!!target} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto" data-testid="partner-page-dialog">
        <DialogHeader>
          <DialogTitle>{listingId ? `Edit ${word}` : `Add a ${word}`}</DialogTitle>
          <DialogDescription>
            {kind === "venue"
              ? "Start with the basics. Next you fill in the venue form and publish it."
              : listingId ? "You can edit this page until its owner takes it over." : "The page goes live when you save it. Hand it over to its owner whenever you like."}
          </DialogDescription>
        </DialogHeader>

        {listingId && isLoading ? (
          <div className="py-10 text-center text-sm text-muted-foreground">Loading…</div>
        ) : listingId && isError ? (
          <p className="py-6 text-sm text-destructive" role="alert">This page could not be loaded. It may have an owner now.</p>
        ) : (
          <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); submit(); }}>
            <div className="space-y-2">
              <Label htmlFor="partner-name">Name *</Label>
              <Input id="partner-name" value={fields.name} maxLength={120} onChange={(event) => set("name", event.target.value)} data-testid="input-partner-name" />
              {errorOf("name")}
            </div>

            <div className="space-y-2">
              <Label htmlFor="partner-city">City *</Label>
              <select id="partner-city" className={selectClass} value={fields.city} onChange={(event) => set("city", event.target.value)} data-testid="select-partner-city">
                <option value="">Choose a city</option>
                {cities.map((city) => <option key={city} value={city}>{city}</option>)}
              </select>
              {errorOf("city")}
            </div>

            {kind === "venue" && (
              <div className="space-y-2">
                <Label htmlFor="partner-venue-type">Kind of venue *</Label>
                <select id="partner-venue-type" className={selectClass} value={fields.venueType} onChange={(event) => set("venueType", event.target.value as Fields["venueType"])} data-testid="select-partner-venue-type">
                  <option value="daytime">Day space: café, studio, bar, hall</option>
                  <option value="multi_day">Stay: people sleep there, like a retreat</option>
                </select>
              </div>
            )}

            {kind === "promoter" && (
              <div className="space-y-2">
                <Label htmlFor="partner-promoter-type">Kind of promoter *</Label>
                <select id="partner-promoter-type" className={selectClass} value={fields.promoterType} onChange={(event) => set("promoterType", event.target.value)} data-testid="select-partner-promoter-type">
                  <option value="">Choose one</option>
                  {PROMOTER_TYPES.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
                </select>
                {fields.promoterType === OTHER_ID && (
                  <Input value={fields.promoterTypeOther} maxLength={120} placeholder="Which kind?" aria-label="Which kind of promoter" onChange={(event) => set("promoterTypeOther", event.target.value)} />
                )}
                {errorOf("promoterType")}
                {errorOf("promoterTypeOther")}
              </div>
            )}

            {kind !== "venue" && (
              <>
                <div className="space-y-2">
                  <Label>Photo</Label>
                  <div className="flex flex-wrap items-center gap-4">
                    {fields.photoUrl && <PhotoPreview src={fields.photoUrl} alt={fields.name || "Photo"} onRemove={() => set("photoUrl", "")} size="md" />}
                    <SharedPhotoUpload onUploadComplete={(url) => set("photoUrl", url)} variant="compact" />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="partner-bio">Description *</Label>
                  <Textarea id="partner-bio" className="min-h-24" value={fields.bio} maxLength={2000} onChange={(event) => set("bio", event.target.value)} data-testid="input-partner-bio" />
                  {errorOf("bio")}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="partner-category">Category *</Label>
                  <select id="partner-category" className={selectClass} value={fields.category} onChange={(event) => set("category", event.target.value)} data-testid="select-partner-category">
                    <option value="">Choose one</option>
                    {PARTNER_CATEGORIES.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
                  </select>
                  {fields.category === OTHER_ID && (
                    <Input value={fields.categoryOther} maxLength={120} placeholder="Which category?" aria-label="Which category" onChange={(event) => set("categoryOther", event.target.value)} />
                  )}
                  {errorOf("category")}
                  {errorOf("categoryOther")}
                </div>
              </>
            )}

            {kind !== "promoter" && (
              <div className="space-y-2">
                <Label htmlFor="partner-link">Website or Instagram</Label>
                <Input id="partner-link" value={fields.link} placeholder="instagram.com/name" onChange={(event) => set("link", event.target.value)} data-testid="input-partner-link" />
                {errorOf("link")}
              </div>
            )}

            <div className="space-y-2">
              <Label htmlFor="partner-contact">Owner's email</Label>
              <Input id="partner-contact" type="email" value={fields.contactEmail} onChange={(event) => set("contactEmail", event.target.value)} data-testid="input-partner-contact" />
              <p className="text-xs text-muted-foreground">
                {kind === "venue" ? "Optional. Bookings are mailed here until the owner takes the page over. Nothing is sent now." : "Optional. Nothing is sent now: you send the link yourself."}
              </p>
              {errorOf("contactEmail")}
            </div>

            {problem && !problem.field && <p className="text-sm font-medium text-destructive" role="alert" data-testid="partner-page-error">{problem.message}</p>}
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
              <Button type="submit" disabled={save.isPending} data-testid="button-save-partner">
                {save.isPending ? "Saving…" : listingId ? "Save" : kind === "venue" ? "Continue" : `Add ${word}`}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
