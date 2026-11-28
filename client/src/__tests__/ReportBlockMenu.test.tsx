import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ReportBlockMenu, ReportDialog, isMessageQuery } from "@/components/ReportBlockMenu";
import BlockedMembersCard from "@/components/BlockedMembersCard";

// Report and block (App Store guideline 1.2): the member says what and why,
// sees a 24-hour promise, and a blocked member's messages are refetched away.

const toast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

let requests: Array<{ url: string; method: string; body: any }>;
let blocked: Array<{ userId: string; name: string; profileImageUrl: string | null; blockedAt: string | null }>;

function setup(ui: React.ReactElement) {
  requests = [];
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        queryFn: async ({ queryKey }) => (await fetch(String(queryKey[0]))).json(),
      },
      mutations: { retry: false },
    },
  });
  global.fetch = vi.fn(async (input: any, init?: any) => {
    const url = String(typeof input === "string" ? input : input.url);
    const method = init?.method || "GET";
    requests.push({ url, method, body: init?.body ? JSON.parse(init.body) : undefined });
    const body = url === "/api/blocks" && method === "GET" ? blocked : { ok: true };
    return new Response(JSON.stringify(body), { status: method === "POST" ? 201 : 200, headers: { "Content-Type": "application/json" } });
  }) as any;
  const view = render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
  return { queryClient, view, user: userEvent.setup() };
}

beforeEach(() => {
  toast.mockClear();
  blocked = [];
});

describe("ReportDialog", () => {
  it("needs a reason, then sends only the target, reason and details", async () => {
    const { user } = setup(<ReportDialog open onOpenChange={() => {}} targetType="group_message" targetId="msg-9" />);
    const send = screen.getByTestId("button-send-report") as HTMLButtonElement;
    expect(send.disabled).toBe(true);

    await user.click(screen.getByLabelText("Harassment or bullying"));
    await user.type(screen.getByTestId("input-report-details"), "Keeps messaging me");
    await user.click(send);

    await waitFor(() => expect(requests.some((r) => r.url === "/api/reports")).toBe(true));
    expect(requests.find((r) => r.url === "/api/reports")).toEqual({
      url: "/api/reports",
      method: "POST",
      body: { targetType: "group_message", targetId: "msg-9", reason: "harassment", details: "Keeps messaging me" },
    });
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      description: "Our team will look at it within 24 hours.",
    })));
  });
});

describe("ReportBlockMenu", () => {
  it("blocks after a confirm and refreshes the chats", async () => {
    const { user, queryClient } = setup(
      <ReportBlockMenu targetType="event_message" targetId="msg-1" userId="sam" userName="Sam" />,
    );
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");

    screen.getByTestId("button-report-menu-msg-1").focus();
    await user.keyboard("{Enter}");
    await user.click(await screen.findByText("Block Sam"));
    expect(await screen.findByText("Block Sam?")).toBeTruthy();
    await user.click(screen.getByTestId("button-confirm-block"));

    await waitFor(() => expect(requests.find((r) => r.method === "POST")).toEqual({
      url: "/api/blocks", method: "POST", body: { userId: "sam" },
    }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Sam is blocked" })));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["/api/blocks"] });
    expect(invalidate).toHaveBeenCalledWith(expect.objectContaining({ predicate: expect.any(Function) }));
  });

  it("offers Unblock for a member already blocked", async () => {
    blocked = [{ userId: "sam", name: "Sam T.", profileImageUrl: null, blockedAt: null }];
    const { user } = setup(<ReportBlockMenu targetType="profile" targetId="sam" userId="sam" userName="Sam T." />);
    await waitFor(() => expect(requests.some((r) => r.url === "/api/blocks")).toBe(true));
    screen.getByTestId("button-report-menu-sam").focus();
    await user.keyboard("{Enter}");
    expect(await screen.findByText("Unblock Sam T.")).toBeTruthy();
    expect(screen.queryByText("Block Sam T.")).toBeNull();
  });
});

describe("isMessageQuery", () => {
  it.each([
    [["/api/experiences", "exp-1", "messages"], true],
    [["/api/community/groups", "g-1", "messages"], true],
    [["/api/deal-rooms/room-1"], true],
    [["/api/messages/inbox"], true],
    [["/api/experiences", "exp-1"], false],
    [["/api/community/groups"], false],
  ])("%j -> %s", (key, expected) => {
    expect(isMessageQuery(key)).toBe(expected);
  });
});

describe("BlockedMembersCard", () => {
  it("lists blocked members and unblocks one", async () => {
    blocked = [{ userId: "sam", name: "Sam T.", profileImageUrl: null, blockedAt: null }];
    const { user } = setup(<BlockedMembersCard />);
    expect(await screen.findByText("Sam T.")).toBeTruthy();
    await user.click(screen.getByTestId("button-unblock-sam"));
    await waitFor(() => expect(requests.some((r) => r.method === "DELETE" && r.url === "/api/blocks/sam")).toBe(true));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: "Sam T. is unblocked" }));
  });

  it("says so when nobody is blocked", async () => {
    setup(<BlockedMembersCard />);
    expect(await screen.findByText("You haven't blocked anyone.")).toBeTruthy();
  });
});
