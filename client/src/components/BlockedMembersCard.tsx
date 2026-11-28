import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest, readableError } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { refreshAfterBlockChange, useBlockedMembers } from "@/components/ReportBlockMenu";

/** Account settings: the members you blocked, with Unblock. */
export default function BlockedMembersCard() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { data: members = [], isLoading, isError } = useBlockedMembers();

  const unblock = useMutation({
    mutationFn: async (userId: string) => apiRequest("DELETE", `/api/blocks/${encodeURIComponent(userId)}`),
    onSuccess: (_result, userId) => {
      const name = members.find((member) => member.userId === userId)?.name || "Member";
      toast({ title: `${name} is unblocked` });
      refreshAfterBlockChange(queryClient);
    },
    onError: (error) => {
      toast({ title: "Couldn't unblock", description: readableError(error, "Please try again."), variant: "destructive" });
    },
  });

  return (
    <Card data-testid="card-blocked-members">
      <CardHeader>
        <CardTitle>Blocked members</CardTitle>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : isError ? (
          <p className="text-sm text-muted-foreground">We couldn't load your blocked members.</p>
        ) : members.length === 0 ? (
          <p className="text-sm text-muted-foreground">You haven't blocked anyone.</p>
        ) : (
          <ul className="divide-y">
            {members.map((member) => (
              <li
                key={member.userId}
                className="flex items-center justify-between gap-3 py-2"
                data-testid={`blocked-member-${member.userId}`}
              >
                <div className="flex min-w-0 items-center gap-3">
                  <Avatar className="h-8 w-8">
                    {member.profileImageUrl && <AvatarImage src={member.profileImageUrl} alt="" />}
                    <AvatarFallback>{member.name.charAt(0).toUpperCase()}</AvatarFallback>
                  </Avatar>
                  <span className="truncate text-sm font-medium">{member.name}</span>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => unblock.mutate(member.userId)}
                  disabled={unblock.isPending && unblock.variables === member.userId}
                  data-testid={`button-unblock-${member.userId}`}
                >
                  Unblock
                </Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
