import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest, readableError } from "@/lib/queryClient";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";

/**
 * "Show me in the Activity feed" (/community, board PL2). On by default. When
 * off, nothing the person does appears in the feed at all.
 */
const KEY = ["/api/me/activity-visibility"];

export function useActivityVisibility() {
  const { isAuthenticated } = useAuth();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const { data, isLoading } = useQuery<{ showInActivity: boolean }>({
    queryKey: KEY,
    enabled: isAuthenticated,
  });

  const mutation = useMutation({
    mutationFn: async (showInActivity: boolean) => {
      const res = await apiRequest("PUT", "/api/me/activity-visibility", { showInActivity });
      return (await res.json()) as { showInActivity: boolean };
    },
    onSuccess: (result) => {
      queryClient.setQueryData(KEY, result);
      queryClient.invalidateQueries({ queryKey: ["/api/community/activity"] });
      toast({
        title: result.showInActivity ? "You're shown in Activity again" : "You're hidden from Activity",
      });
    },
    onError: (error) => {
      toast({ title: "Not saved", description: readableError(error), variant: "destructive" });
    },
  });

  return {
    signedIn: isAuthenticated,
    loading: isAuthenticated && isLoading,
    showInActivity: data?.showInActivity !== false,
    saving: mutation.isPending,
    setShowInActivity: (value: boolean) => mutation.mutate(value),
  };
}

/** The switch on the account's Settings tab. */
export function ActivityVisibilityCard() {
  const { signedIn, loading, showInActivity, saving, setShowInActivity } = useActivityVisibility();
  if (!signedIn) return null;
  return (
    <Card data-testid="card-activity-visibility">
      <CardHeader>
        <CardTitle>Activity feed</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="flex items-start justify-between gap-4">
          <div>
            <Label htmlFor="show-in-activity" className="text-sm font-medium">
              Show me in the Activity feed
            </Label>
            <p className="mt-1 text-sm text-muted-foreground">
              When you book, join an idea or post something, the Community page shows your first name and photo.
              Turn this off to leave yourself out.
            </p>
          </div>
          <Switch
            id="show-in-activity"
            checked={showInActivity}
            disabled={loading || saving}
            onCheckedChange={(checked) => setShowInActivity(checked)}
            data-testid="switch-show-in-activity"
          />
        </div>
      </CardContent>
    </Card>
  );
}

/** The short line under the feed's heading, for the signed-in person only. */
export function ActivityHideMeLink() {
  const { signedIn, loading, showInActivity, saving, setShowInActivity } = useActivityVisibility();
  if (!signedIn || loading) return null;
  return (
    <p className="mb-3 text-xs text-gray-500 dark:text-gray-400" data-testid="activity-hide-me">
      {showInActivity ? "You appear here with your first name and photo. " : "You're hidden from this feed. "}
      <button
        type="button"
        className="font-medium text-primary underline-offset-2 hover:underline disabled:opacity-50"
        disabled={saving}
        onClick={() => setShowInActivity(!showInActivity)}
        data-testid="button-activity-hide-me"
      >
        {showInActivity ? "Hide me" : "Show me again"}
      </button>
    </p>
  );
}
