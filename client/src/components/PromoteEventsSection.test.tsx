import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PromoteEvent } from "@shared/promoteEvents";

const apiRequest = vi.fn();
vi.mock("@/lib/queryClient", () => ({
  apiRequest: (...args: unknown[]) => apiRequest(...args),
}));

import PromoteEventsSection, { promoteRewardLine } from "./PromoteEventsSection";

const yoga: PromoteEvent = {
  id: "exp-yoga",
  slug: "sunset-yoga",
  title: "Sunset yoga at Bogatell",
  coverImageUrl: "https://example.test/yoga.jpg",
  startDate: "2026-12-16T12:00:00.000Z",
  startTime: "18:30",
  location: "Bogatell beach",
  city: "Barcelona",
  venueName: "Bogatell",
  currency: "EUR",
  reward: { kind: "per_ticket", pct: 10, amountPerTicket: 3, varies: false, currency: "EUR" },
};

const games: PromoteEvent = {
  ...yoga,
  id: "exp-games",
  slug: "board-games",
  title: "Board games night",
  coverImageUrl: null,
  reward: { kind: "none" },
};

function renderSection(loggedIn: boolean, events: PromoteEvent[] = [yoga, games]) {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        queryFn: async ({ queryKey }) => {
          if (queryKey[0] === "/api/promote/events") return events;
          throw new Error(`unexpected ${String(queryKey[0])}`);
        },
      },
    },
  });
  return render(
    <QueryClientProvider client={client}>
      <PromoteEventsSection loggedIn={loggedIn} />
    </QueryClientProvider>,
  );
}

describe("PromoteEventsSection", () => {
  const writeText = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    apiRequest.mockReset();
    writeText.mockClear();
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  });

  afterEach(() => {
    delete (navigator as any).share;
  });

  it("lists every live event with its photo, date, place and what you earn", async () => {
    renderSection(true);

    expect(await screen.findByText("Sunset yoga at Bogatell")).toBeTruthy();
    expect(screen.getByText("Board games night")).toBeTruthy();
    expect(screen.getByText("You earn €3 per ticket")).toBeTruthy();
    expect(screen.getByText("10% of each ticket booked through your link")).toBeTruthy();
    expect(screen.getAllByText("Bogatell beach").length).toBe(2);
    expect(screen.getAllByText(/16 Dec/).length).toBe(2);
    const yogaCard = screen.getByTestId("promote-event-exp-yoga");
    expect(yogaCard.querySelector("img")?.getAttribute("src")).toBe("https://example.test/yoga.jpg");
    // No reward: the card says so rather than inventing one.
    const gamesCard = screen.getByTestId("promote-event-exp-games");
    expect(gamesCard.textContent).toContain("No reward on this event yet");
    expect(screen.getAllByRole("button", { name: /Get my link/ }).length).toBe(2);
  });

  it("gets the person's referral link for the event, copies it and offers Share", async () => {
    apiRequest.mockResolvedValue({
      json: async () => ({ referralCode: "ABC", referralLink: "https://x.test/experience/sunset-yoga?ref=ABC&st=tok" }),
    });
    const share = vi.fn().mockResolvedValue(undefined);
    (navigator as any).share = share;
    renderSection(true);

    const yogaCard = await screen.findByTestId("promote-event-exp-yoga");
    fireEvent.click(yogaCard.querySelector("button")!);

    await waitFor(() => expect(screen.getByTestId("promote-link").textContent)
      .toBe("https://x.test/experience/sunset-yoga?ref=ABC&st=tok"));
    expect(apiRequest).toHaveBeenCalledWith("POST", "/api/me/ensure-referral-code", { experienceId: "exp-yoga" });
    expect(writeText).toHaveBeenCalledWith("https://x.test/experience/sunset-yoga?ref=ABC&st=tok");

    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    await waitFor(() => expect(share).toHaveBeenCalledWith(expect.objectContaining({
      url: "https://x.test/experience/sunset-yoga?ref=ABC&st=tok",
    })));
  });

  it("logged out, shows the events and asks to log in on Get my link", async () => {
    renderSection(false);

    const yogaCard = await screen.findByTestId("promote-event-exp-yoga");
    expect(screen.getByText("You earn €3 per ticket")).toBeTruthy();
    fireEvent.click(yogaCard.querySelector("button")!);

    expect(apiRequest).not.toHaveBeenCalled();
    expect(screen.getByText("Log in to get your own link for this event.")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Log in/ }).getAttribute("href")).toBe("/login?returnTo=%2Fpromoter");
  });

  it("says so when there are no live events", async () => {
    renderSection(true, []);
    expect(await screen.findByText(/No live events right now/)).toBeTruthy();
  });
});

describe("promoteRewardLine", () => {
  it("words each reward", () => {
    expect(promoteRewardLine({ kind: "per_ticket", pct: 12.5, amountPerTicket: 2.5, varies: true, currency: "EUR" }))
      .toEqual({ headline: "You earn from €2.50 per ticket", detail: "12.5% of each ticket booked through your link" });
    expect(promoteRewardLine({ kind: "milestone", friends: 3, reward: "a free coffee" })?.headline)
      .toBe("Bring 3 friends, get a free coffee");
    expect(promoteRewardLine({ kind: "none" })).toBeNull();
  });
});
