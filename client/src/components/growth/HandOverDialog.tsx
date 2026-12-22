import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Copy, Mail, UserCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient, readableError } from "@/lib/queryClient";
import type { PartnerRow } from "@shared/growth";

/** Give a page to its owner: mail them the link, copy it, or put it in their account. */
export function HandOverDialog({ row, onClose }: { row: PartnerRow | null; onClose: () => void }) {
  const { toast } = useToast();
  const [email, setEmail] = useState("");
  const [problem, setProblem] = useState("");
  const [sure, setSure] = useState(false);

  useEffect(() => {
    setEmail(row?.contactEmail ?? "");
    setProblem("");
    setSure(false);
  }, [row?.key]);

  const act = useMutation({
    mutationFn: async (how: "invite" | "assign") =>
      (await apiRequest("POST", `/api/growth/listings/${row!.listingId}/${how}`, { email: email.trim() })).json() as Promise<{ message: string }>,
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: ["/api/growth/partners"] });
      toast({ title: "Done", description: result.message });
      onClose();
    },
    onError: (error) => { setSure(false); setProblem(readableError(error)); },
  });

  const link = row?.claimPath ? `${window.location.origin}${row.claimPath}` : "";
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      toast({ title: "Link copied", description: "Send it to the owner. It works once." });
    } catch {
      setProblem("Copying did not work. Select the link and copy it yourself.");
    }
  };
  const run = (how: "invite" | "assign") => {
    setProblem("");
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) {
      setProblem("Fill in the owner's email address");
      return;
    }
    if (how === "assign" && !sure) {
      setSure(true);
      return;
    }
    act.mutate(how);
  };

  return (
    <Dialog open={!!row} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-lg" data-testid="hand-over-dialog">
        <DialogHeader>
          <DialogTitle>Hand over {row?.name}</DialogTitle>
          <DialogDescription>After this the owner manages the page, and you can no longer edit it.</DialogDescription>
        </DialogHeader>
        <div className="space-y-5">
          <div className="space-y-2">
            <Label htmlFor="hand-over-email">Owner's email</Label>
            <Input id="hand-over-email" type="email" value={email} onChange={(event) => { setEmail(event.target.value); setSure(false); setProblem(""); }} data-testid="input-hand-over-email" />
            {row?.invitedAt && (
              <p className="text-xs text-muted-foreground">
                Link last sent on {new Date(row.invitedAt).toLocaleDateString("en-GB", { day: "numeric", month: "long" })} to {row.contactEmail}.
              </p>
            )}
            {problem && <p className="text-sm font-medium text-destructive" role="alert" data-testid="hand-over-error">{problem}</p>}
          </div>

          <div className="space-y-2">
            <Button className="w-full justify-start" disabled={act.isPending} onClick={() => run("invite")} data-testid="button-hand-over-invite">
              <Mail className="mr-2 h-4 w-4" />Email them the link
            </Button>
            <Button className="w-full justify-start" variant={sure ? "destructive" : "outline"} disabled={act.isPending} onClick={() => run("assign")} data-testid="button-hand-over-assign">
              <UserCheck className="mr-2 h-4 w-4" />{sure ? `Yes, move it to ${email.trim()} now` : "They have an account: move it there now"}
            </Button>
          </div>

          <div className="space-y-2 border-t pt-4">
            <Label htmlFor="hand-over-link">Or send the link yourself</Label>
            <div className="flex gap-2">
              <Input id="hand-over-link" readOnly value={link} onFocus={(event) => event.target.select()} data-testid="input-claim-link" />
              <Button type="button" variant="outline" onClick={copy} aria-label="Copy the link" data-testid="button-copy-claim-link"><Copy className="h-4 w-4" /></Button>
            </div>
            <p className="text-xs text-muted-foreground">Whoever opens this link and logs in gets the page, so send it only to the owner.</p>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
