import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Bell, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, readableError } from "@/lib/queryClient";

type Audience = "member" | "city" | "interest" | "everyone";

interface PushOptions {
  configured: boolean;
  devices: number;
  cities: string[];
  interests: string[];
}

interface AudienceCount {
  members: number;
  devices: number;
}

const TITLE_MAX = 65;
const BODY_MAX = 240;

/** The audience fields the server expects, or null while the choice is incomplete. */
export function audiencePayload(
  audience: Audience,
  fields: { email: string; city: string; interest: string },
): Record<string, string> | null {
  switch (audience) {
    case "member":
      return /\S+@\S+\.\S+/.test(fields.email.trim()) ? { audience, email: fields.email.trim() } : null;
    case "city":
      return fields.city ? { audience, city: fields.city } : null;
    case "interest":
      return fields.interest ? { audience, interest: fields.interest } : null;
    case "everyone":
      return { audience };
  }
}

/**
 * Admin → Notifications: send a push notification to the apps, to one member
 * (by email), everyone in a city, everyone with an interest, or everyone who
 * has the app. A tapped notification opens the link, when one is given.
 */
export default function AdminPushNotifications() {
  const { toast } = useToast();
  const [audience, setAudience] = useState<Audience>("member");
  const [email, setEmail] = useState("");
  const [city, setCity] = useState("");
  const [interest, setInterest] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [link, setLink] = useState("");

  const options = useQuery<PushOptions>({ queryKey: ["/api/admin/push/options"] });
  const payload = audiencePayload(audience, { email, city, interest });
  const count = useQuery<AudienceCount>({
    queryKey: ["/api/admin/push/audience", payload],
    enabled: !!payload && audience !== "everyone",
    queryFn: async () => {
      const res = await apiRequest("GET", `/api/admin/push/audience?${new URLSearchParams(payload!)}`);
      return res.json();
    },
  });

  const send = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/admin/push/send", { ...payload, title, body, link });
      return res.json();
    },
    onSuccess: (result: any) => {
      toast({
        title: "Notification sent",
        description:
          result.audience === "everyone"
            ? "Sent to everyone with the app."
            : `${result.sent} of ${result.devices} phones got it${result.removed ? `; ${result.removed} old phones removed` : ""}.`,
      });
      setTitle("");
      setBody("");
      setLink("");
    },
    onError: (error) => toast({ title: "Not sent", description: readableError(error), variant: "destructive" }),
  });

  const ready = !!payload && title.trim().length > 0 && body.trim().length > 0 && !send.isPending;
  const reach =
    audience === "everyone"
      ? "Everyone with the app, signed in or not."
      : !payload
        ? "Choose who gets it."
        : count.isLoading
          ? "Counting…"
          : count.data
            ? count.data.devices === 0
              ? "Nobody yet: no member here has the app with notifications on."
              : `${count.data.members} member${count.data.members === 1 ? "" : "s"}, ${count.data.devices} phone${count.data.devices === 1 ? "" : "s"}.`
            : "";

  function submit() {
    if (!ready) return;
    const who = audience === "everyone" ? "everyone with the app" : reach;
    if (!window.confirm(`Send "${title.trim()}" to ${who}`)) return;
    send.mutate();
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Bell className="h-5 w-5" /> App notifications
        </CardTitle>
        <CardDescription>
          A push notification to the Great app on iPhone and Android.
          {options.data ? ` ${options.data.devices} signed-in phone${options.data.devices === 1 ? "" : "s"} so far.` : ""}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5 max-w-xl">
        {options.data && !options.data.configured && (
          <p className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            Sending isn't set up on the server yet. Add FIREBASE_SERVICE_ACCOUNT (the Firebase service account
            JSON) to the server settings, then reload this page.
          </p>
        )}

        <div className="space-y-2">
          <Label>Who gets it</Label>
          <Select value={audience} onValueChange={(v) => setAudience(v as Audience)}>
            <SelectTrigger data-testid="push-audience">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="member">One member</SelectItem>
              <SelectItem value="city">Everyone in a city</SelectItem>
              <SelectItem value="interest">Everyone with an interest</SelectItem>
              <SelectItem value="everyone">Everyone with the app</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {audience === "member" && (
          <div className="space-y-2">
            <Label htmlFor="push-email">Member's email</Label>
            <Input id="push-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" />
          </div>
        )}
        {audience === "city" && (
          <div className="space-y-2">
            <Label>City</Label>
            <Select value={city} onValueChange={setCity}>
              <SelectTrigger>
                <SelectValue placeholder="Choose a city" />
              </SelectTrigger>
              <SelectContent>
                {(options.data?.cities ?? []).map((c) => (
                  <SelectItem key={c} value={c}>
                    {c}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        {audience === "interest" && (
          <div className="space-y-2">
            <Label>Interest</Label>
            <Select value={interest} onValueChange={setInterest}>
              <SelectTrigger>
                <SelectValue placeholder={options.data?.interests.length ? "Choose an interest" : "No interests on file yet"} />
              </SelectTrigger>
              <SelectContent>
                {(options.data?.interests ?? []).map((i) => (
                  <SelectItem key={i} value={i}>
                    {i}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        <p className="text-sm text-muted-foreground" data-testid="push-reach">
          {reach}
        </p>

        <div className="space-y-2">
          <Label htmlFor="push-title">Title</Label>
          <Input id="push-title" value={title} maxLength={TITLE_MAX} onChange={(e) => setTitle(e.target.value)} placeholder="New this weekend" />
        </div>
        <div className="space-y-2">
          <Label htmlFor="push-body">Message</Label>
          <Textarea id="push-body" value={body} maxLength={BODY_MAX} rows={3} onChange={(e) => setBody(e.target.value)} />
          <p className="text-xs text-muted-foreground">
            {body.length}/{BODY_MAX}
          </p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="push-link">Opens (optional)</Label>
          <Input id="push-link" value={link} onChange={(e) => setLink(e.target.value)} placeholder="/experiences" />
          <p className="text-xs text-muted-foreground">A page on this site, starting with /. Empty opens the app.</p>
        </div>

        <Button onClick={submit} disabled={!ready} data-testid="push-send">
          <Send className="mr-2 h-4 w-4" />
          {send.isPending ? "Sending…" : "Send notification"}
        </Button>
      </CardContent>
    </Card>
  );
}
