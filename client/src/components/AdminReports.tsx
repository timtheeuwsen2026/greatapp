import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Flag } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient, readableError } from "@/lib/queryClient";
import { REPORT_REASON_LABELS, type ReportReason, type ReportStatus, type ReportTargetType } from "@shared/reportOptions";

type Person = { id: string; name: string; email: string | null; suspended?: boolean } | null;

type AdminReport = {
  id: string;
  reason: ReportReason;
  details: string | null;
  status: ReportStatus;
  createdAt: string;
  targetType: ReportTargetType;
  contextTitle: string | null;
  contentSnapshot: string;
  reporter: Person;
  reportedUser: Person;
  handledAt: string | null;
};

const FILTERS: Array<{ id: ReportStatus | "all"; label: string }> = [
  { id: "open", label: "Open" },
  { id: "dismissed", label: "Dismissed" },
  { id: "removed", label: "Removed" },
  { id: "all", label: "All" },
];

const TARGET_LABEL: Record<ReportTargetType, string> = {
  event_message: "Event chat message",
  group_message: "Group chat message",
  deal_room_message: "Deal room message",
  profile: "Profile",
};

const STATUS_STYLE: Record<ReportStatus, string> = {
  open: "bg-amber-100 text-amber-900",
  dismissed: "bg-gray-100 text-gray-600",
  removed: "bg-red-100 text-red-800",
};

/**
 * Reports (Tim, 2 Dec; App Store guideline 1.2): what members reported, with
 * Dismiss, Remove message and Suspend user. Each new report is also mailed to
 * hello@greatexperiences.ai.
 */
export default function AdminReports() {
  const { toast } = useToast();
  const [filter, setFilter] = useState<ReportStatus | "all">("open");
  const queryKey = filter === "all" ? "/api/admin/reports" : `/api/admin/reports?status=${filter}`;
  const { data: reports = [], isLoading, error } = useQuery<AdminReport[]>({ queryKey: [queryKey] });

  const refresh = () => queryClient.invalidateQueries({ predicate: (query) => String(query.queryKey[0] ?? "").startsWith("/api/admin/reports") });

  const act = useMutation({
    mutationFn: async ({ report, action }: { report: AdminReport; action: "dismiss" | "remove" | "suspend" | "unsuspend" }) => {
      if (action === "dismiss" || action === "remove") {
        return (await apiRequest("POST", `/api/admin/reports/${report.id}/${action}`)).json();
      }
      return (await apiRequest("POST", `/api/admin/users/${report.reportedUser!.id}/suspend`, {
        suspended: action === "suspend",
        reason: action === "suspend" ? `Report: ${REPORT_REASON_LABELS[report.reason] ?? report.reason}` : undefined,
      })).json();
    },
    onSuccess: (_result, { action }) => {
      refresh();
      toast({
        title: action === "dismiss" ? "Report dismissed"
          : action === "remove" ? "Removed"
          : action === "suspend" ? "Member suspended"
          : "Suspension lifted",
      });
    },
    onError: (err) => toast({ title: "Not done", description: readableError(err), variant: "destructive" }),
  });

  return (
    <Card data-testid="admin-reports">
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Flag className="h-5 w-5" /> Reports</CardTitle>
        <CardDescription>
          Messages and profiles members reported. Every new report is also mailed to hello@greatexperiences.ai.
        </CardDescription>
        <div className="flex flex-wrap gap-2 pt-2" role="group" aria-label="Show">
          {FILTERS.map((entry) => (
            <Button
              key={entry.id}
              size="sm"
              variant={filter === entry.id ? "default" : "outline"}
              className="rounded-full"
              onClick={() => setFilter(entry.id)}
              data-testid={`reports-filter-${entry.id}`}
            >
              {entry.label}
            </Button>
          ))}
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {isLoading ? (
          <p className="text-sm text-gray-500">Loading reports…</p>
        ) : error ? (
          <p className="text-sm text-red-600">Reports could not load.</p>
        ) : reports.length === 0 ? (
          <p className="rounded-xl border border-dashed p-6 text-center text-sm text-gray-500" data-testid="reports-empty">
            {filter === "open" ? "No open reports." : "Nothing here."}
          </p>
        ) : (
          reports.map((report) => {
            const isProfile = report.targetType === "profile";
            const suspended = !!report.reportedUser?.suspended;
            return (
              <div key={report.id} className="space-y-2 rounded-xl border bg-white p-4 dark:bg-gray-900" data-testid={`report-${report.id}`}>
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <Badge className={STATUS_STYLE[report.status]}>{report.status === "open" ? "Open" : report.status === "dismissed" ? "Dismissed" : "Removed"}</Badge>
                  <span className="font-semibold">{REPORT_REASON_LABELS[report.reason] ?? report.reason}</span>
                  <span className="text-gray-500">· {TARGET_LABEL[report.targetType] ?? report.targetType}{report.contextTitle ? ` in ${report.contextTitle}` : ""}</span>
                  <span className="ml-auto text-xs text-gray-500">{new Date(report.createdAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
                </div>
                <p className="text-sm text-gray-600 [overflow-wrap:anywhere]">
                  <strong>{report.reporter?.name ?? "A member"}</strong> reported{" "}
                  <strong>{report.reportedUser?.name ?? "a member"}</strong>
                  {report.reportedUser?.email ? ` (${report.reportedUser.email})` : ""}
                  {suspended && <Badge className="ml-2 bg-red-100 text-red-800">Suspended</Badge>}
                </p>
                <blockquote className="whitespace-pre-line rounded-lg bg-gray-50 px-3 py-2 text-sm text-gray-800 [overflow-wrap:anywhere] dark:bg-gray-800 dark:text-gray-200">
                  {report.contentSnapshot}
                </blockquote>
                {report.details && <p className="text-sm text-gray-600 [overflow-wrap:anywhere]">Note: {report.details}</p>}
                <div className="flex flex-wrap gap-2 pt-1">
                  {report.status === "open" && (
                    <Button size="sm" variant="outline" disabled={act.isPending} onClick={() => act.mutate({ report, action: "dismiss" })} data-testid={`report-dismiss-${report.id}`}>
                      Dismiss
                    </Button>
                  )}
                  {report.status !== "removed" && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="border-red-200 text-red-700 hover:bg-red-50"
                      disabled={act.isPending}
                      onClick={() => {
                        if (window.confirm(isProfile ? "Hide this profile? It can't be undone from here." : "Remove this message? It is deleted and can't be brought back.")) {
                          act.mutate({ report, action: "remove" });
                        }
                      }}
                      data-testid={`report-remove-${report.id}`}
                    >
                      {isProfile ? "Hide profile" : "Remove message"}
                    </Button>
                  )}
                  {report.reportedUser && (
                    <Button
                      size="sm"
                      variant={suspended ? "outline" : "destructive"}
                      disabled={act.isPending}
                      onClick={() => {
                        if (suspended || window.confirm(`Suspend ${report.reportedUser!.name}? They can't do anything signed in until you lift it.`)) {
                          act.mutate({ report, action: suspended ? "unsuspend" : "suspend" });
                        }
                      }}
                      data-testid={`report-suspend-${report.id}`}
                    >
                      {suspended ? "Lift suspension" : "Suspend user"}
                    </Button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </CardContent>
    </Card>
  );
}
