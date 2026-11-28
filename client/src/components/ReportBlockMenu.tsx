import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Ban, Flag, MoreHorizontal } from "lucide-react";
import { apiRequest, readableError } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  REPORT_REASONS,
  REPORT_REASON_LABELS,
  type ReportReason,
  type ReportTargetType,
} from "@shared/reportOptions";

/**
 * Report and Block on other people's messages and profiles (App Store
 * guideline 1.2). The server works out who wrote what; the client only says
 * which message or profile, and why.
 */

export type BlockedMember = {
  userId: string;
  name: string;
  profileImageUrl: string | null;
  blockedAt: string | null;
};

export const BLOCKS_QUERY_KEY = ["/api/blocks"] as const;

/** Chat and inbox queries whose contents change when someone is blocked or unblocked. */
export function isMessageQuery(queryKey: readonly unknown[]): boolean {
  return queryKey.some(
    (part) => typeof part === "string" && (part.includes("messages") || part.startsWith("/api/deal-rooms")),
  );
}

export function refreshAfterBlockChange(queryClient: QueryClient) {
  queryClient.invalidateQueries({ queryKey: BLOCKS_QUERY_KEY });
  queryClient.invalidateQueries({ predicate: (query) => isMessageQuery(query.queryKey) });
}

export function useBlockedMembers(enabled = true) {
  return useQuery<BlockedMember[]>({ queryKey: BLOCKS_QUERY_KEY, enabled });
}

export function ReportDialog({
  open,
  onOpenChange,
  targetType,
  targetId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  targetType: ReportTargetType;
  targetId: string;
}) {
  const { toast } = useToast();
  const idPrefix = useId();
  const [reason, setReason] = useState<ReportReason | "">("");
  const [details, setDetails] = useState("");

  const close = (next: boolean) => {
    onOpenChange(next);
    if (!next) {
      setReason("");
      setDetails("");
    }
  };

  const report = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/reports", {
        targetType,
        targetId,
        reason,
        details: details.trim() || undefined,
      });
      return res.json();
    },
    onSuccess: () => {
      close(false);
      toast({ title: "Thanks for reporting this", description: "Our team will look at it within 24 hours." });
    },
    onError: (error) => {
      toast({ title: "Report not sent", description: readableError(error, "Please try again."), variant: "destructive" });
    },
  });

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-md" data-testid="dialog-report">
        <DialogHeader>
          <DialogTitle>{targetType === "profile" ? "Report profile" : "Report message"}</DialogTitle>
          <DialogDescription>What's wrong with it? They won't see who reported them.</DialogDescription>
        </DialogHeader>
        <RadioGroup value={reason} onValueChange={(value) => setReason(value as ReportReason)} className="gap-3">
          {REPORT_REASONS.map((option) => (
            <div key={option} className="flex items-center gap-2">
              <RadioGroupItem value={option} id={`${idPrefix}-${option}`} data-testid={`radio-report-${option}`} />
              <Label htmlFor={`${idPrefix}-${option}`} className="font-normal">
                {REPORT_REASON_LABELS[option]}
              </Label>
            </div>
          ))}
        </RadioGroup>
        <Textarea
          value={details}
          onChange={(event) => setDetails(event.target.value)}
          maxLength={1000}
          rows={3}
          placeholder="Add details (optional)"
          aria-label="Details"
          data-testid="input-report-details"
        />
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => close(false)}>
            Cancel
          </Button>
          <Button
            onClick={() => report.mutate()}
            disabled={!reason || report.isPending}
            data-testid="button-send-report"
          >
            {report.isPending ? "Sending…" : "Send report"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ReportBlockMenu({
  targetType,
  targetId,
  userId,
  userName,
  className,
}: {
  targetType: ReportTargetType;
  targetId: string;
  /** The member who wrote the message, or whose profile this is. */
  userId: string;
  userName?: string | null;
  className?: string;
}) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [reportOpen, setReportOpen] = useState(false);
  const [blockOpen, setBlockOpen] = useState(false);
  const name = userName?.trim() || "this member";
  const { data: blocked = [] } = useBlockedMembers();
  const isBlocked = blocked.some((member) => member.userId === userId);

  const block = useMutation({
    mutationFn: async () => (await apiRequest("POST", "/api/blocks", { userId })).json(),
    onSuccess: () => {
      setBlockOpen(false);
      toast({ title: `${name} is blocked`, description: "You won't see their messages any more." });
      refreshAfterBlockChange(queryClient);
    },
    onError: (error) => {
      toast({ title: "Couldn't block", description: readableError(error, "Please try again."), variant: "destructive" });
    },
  });

  const unblock = useMutation({
    mutationFn: async () => apiRequest("DELETE", `/api/blocks/${encodeURIComponent(userId)}`),
    onSuccess: () => {
      toast({ title: `${name} is unblocked` });
      refreshAfterBlockChange(queryClient);
    },
    onError: (error) => {
      toast({ title: "Couldn't unblock", description: readableError(error, "Please try again."), variant: "destructive" });
    },
  });

  return (
    <>
      {/* Not modal: a modal menu that opens a dialog can leave the page unclickable. */}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={targetType === "profile" ? `Options for ${name}` : "Message options"}
            className={cn(
              "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-current opacity-60 hover:bg-black/10 hover:opacity-100 focus-visible:opacity-100",
              className,
            )}
            data-testid={`button-report-menu-${targetId}`}
          >
            <MoreHorizontal className="h-4 w-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => setReportOpen(true)} data-testid="menu-report">
            <Flag className="mr-2 h-4 w-4" />
            Report
          </DropdownMenuItem>
          {isBlocked ? (
            <DropdownMenuItem onSelect={() => unblock.mutate()} data-testid="menu-unblock">
              <Ban className="mr-2 h-4 w-4" />
              Unblock {name}
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem
              onSelect={() => setBlockOpen(true)}
              className="text-red-600 focus:text-red-700"
              data-testid="menu-block"
            >
              <Ban className="mr-2 h-4 w-4" />
              Block {name}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <ReportDialog open={reportOpen} onOpenChange={setReportOpen} targetType={targetType} targetId={targetId} />

      <AlertDialog open={blockOpen} onOpenChange={setBlockOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Block {name}?</AlertDialogTitle>
            <AlertDialogDescription>
              You won't see their messages, and you can't send each other private messages. You can unblock them in
              your account settings.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => {
                event.preventDefault();
                block.mutate();
              }}
              disabled={block.isPending}
              className="bg-red-600 hover:bg-red-700"
              data-testid="button-confirm-block"
            >
              Block
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
