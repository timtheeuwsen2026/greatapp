import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import VenueDashboard from '../pages/venue-dashboard';

// Two reports from the Venue Dashboard:
//
//  1. "Offer to Host" and "Counter Offer" were taller than the screen with no
//     way to scroll, so the Submit button sat off-screen and the venue could
//     not answer at all.
//  2. The Commercial Model dropdown must match the creator's allowed list,
//     including sponsorship while excluding the disabled Pay-at-Counter deal.

// The section comes from ?tab= (the venue menu, VenueShell): this file is about
// Open Events, under Collab board (point 91).
vi.mock('wouter', () => ({
  useLocation: () => ['/venue-dashboard', vi.fn()],
  useSearch: () => 'tab=open-events',
  Link: ({ children, href }: any) => <a href={href}>{children}</a>,
}));

vi.mock('@/components/navigation', () => ({ default: () => <nav /> }));
vi.mock('@/components/ProtectedRoute', () => ({ default: ({ children }: any) => <>{children}</> }));
vi.mock('@/components/Breadcrumb', () => ({ default: () => <div /> }));
vi.mock('@/hooks/useBreadcrumbs', () => ({ useBreadcrumbs: () => [] }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
const MOCK_USER = { id: 'user-1', role: 'venue_provider' };

vi.mock('@/hooks/useRoleAuth', () => ({
  useVenueAuth: () => ({
    user: MOCK_USER,
    isAuthenticated: true,
    hasRequiredRole: true,
    isLoading: false,
  }),
}));
// The partner tooling gate reads the session directly, so a component tree with
// no AuthProvider would sit on "Checking access…" forever and hide the tab this
// file is about. Mocked here rather than wrapped in a provider: the real one
// talks to Supabase.
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: MOCK_USER, isAuthenticated: true, isLoading: false }),
}));


const approvedVenue = { id: 'venue-1', name: 'Bandido Cafe', status: 'approved', city: 'Barcelona' };

const dayEvent = {
  id: 'exp-day',
  title: 'The Saturday Social Sweat',
  slug: 'saturday-social-sweat',
  experienceType: 'one-day',
  startDate: '2026-08-29T00:00:00.000Z',
  endDate: '2026-08-29T00:00:00.000Z',
  location: 'Barcelona',
  maxParticipants: 50,
  price: '10.00',
  currency: 'eur',
  venueTargetDeal: 'revenue_share',
  venueRelationshipStatus: 'open',
  requestedContract: null,
};

const multiDayEvent = {
  ...dayEvent,
  id: 'exp-trip',
  title: '3-Day Coastal Retreat',
  experienceType: 'multi-day',
  startDate: '2026-09-04T00:00:00.000Z',
  endDate: '2026-09-07T00:00:00.000Z',
};

// An admin has allowed the untracked manual agreement on this one event.
const unlockedDayEvent = { ...dayEvent, id: 'exp-day-unlocked', manualDealUnlocked: true };

function renderDashboard(openEvents: any[]) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        queryFn: async ({ queryKey }) => {
          const res = await fetch(String((queryKey as unknown[])[0]));
          return res.json();
        },
      },
      mutations: { retry: false },
    },
  });

  global.fetch = vi.fn(async (input: any) => {
    const url = String(typeof input === 'string' ? input : input.url);
    const body = url.includes('/api/user/venues')
      ? [approvedVenue]
      // An approved venue: the Partners tab is gated on approval, not on the
      // role, so the fixture has to say which of the two this account is.
      : url.includes('/api/partner-access')
        ? { state: "approved", canUseTooling: true, onboardingHref: null, title: "", message: "" }
        : url.includes('/api/venue/open-events')
          ? openEvents
          : url.includes('/api/venue/ledger')
            ? { totalSales: 0, myShare: 0, bookingsCount: 0 }
            : url.includes('/api/venue/analytics')
              ? {}
              : [];
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as any;

  return render(
    <QueryClientProvider client={queryClient}>
      <VenueDashboard />
    </QueryClientProvider>,
  );
}

async function openOfferModal(openEvents: any[]) {
  const user = userEvent.setup();
  renderDashboard(openEvents);

  // Open Events sits under Collab board in the venue menu (point 91); the page opens on it.
  expect(await screen.findByTestId('venue-section-title')).toHaveTextContent('Collab board');
  expect(within(await screen.findByTestId('venue-menu-subs')).getByText('Open events')).toBeInTheDocument();
  await user.click(await screen.findByRole('button', { name: /offer to host/i }));

  return { user, dialog: await screen.findByRole('dialog') };
}

describe('Venue "Offer to Host" modal', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    // Radix Select drives its listbox through pointer capture and scrolling,
    // neither of which jsdom implements.
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.setPointerCapture = () => {};
    Element.prototype.releasePointerCapture = () => {};
    Element.prototype.scrollIntoView = () => {};
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('scrolls, so the submit button stays reachable on a short screen', async () => {
    const { dialog } = await openOfferModal([dayEvent]);

    // Bounded height plus a y-scroll is what keeps the tail of a long modal —
    // including Submit — inside the viewport.
    expect(dialog.className).toMatch(/overflow-y-auto/);
    expect(dialog.className).toMatch(/max-h-\[90vh\]/);
    expect(within(dialog).getByRole('button', { name: /submit offer to creator/i })).toBeInTheDocument();
  });

  it('offers a day event every deal the creator could have proposed', async () => {
    const { user, dialog } = await openOfferModal([dayEvent]);

    await user.click(within(dialog).getByTestId('select-venue-offer-model'));

    await waitFor(() => {
      expect(screen.getByRole('option', { name: /venue sponsorship/i })).toBeInTheDocument();
    });
    // The six the platform can settle, Barter Deal included. The manual
    // exception is not among them unless an admin unlocked this event.
    expect(screen.getAllByRole('option')).toHaveLength(6);
    for (const label of [
      /^revenue split/i,
      /ticket deduction/i,
      /upfront rental/i,
      /venue sponsorship/i,
      /commitment fee \+ revenue split/i,
      /barter deal/i,
    ]) {
      expect(screen.getByRole('option', { name: label })).toBeInTheDocument();
    }
    expect(screen.queryByRole('option', { name: /access-only|pay-at-counter/i })).not.toBeInTheDocument();
  });

  it('does not offer the manual deal on an ordinary event', async () => {
    // Left in the dropdown it became the default rather than the exception —
    // one organiser reached for it on two separate venue deals — so a venue
    // cannot counter into it either.
    const { user, dialog } = await openOfferModal([dayEvent]);

    await user.click(within(dialog).getByTestId('select-venue-offer-model'));

    await waitFor(() => {
      // Anchored: "Commitment Fee + Revenue Split" also contains the phrase.
      expect(screen.getByRole('option', { name: /^revenue split/i })).toBeInTheDocument();
    });
    expect(screen.queryByRole('option', { name: /manual agreement \(untracked\)/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/exception — the app cannot track this/i)).not.toBeInTheDocument();
  });

  it('keeps the manual deal out of the trackable list on an unlocked event', async () => {
    const { user, dialog } = await openOfferModal([unlockedDayEvent]);

    await user.click(within(dialog).getByTestId('select-venue-offer-model'));

    const manual = await screen.findByRole('option', { name: /manual agreement \(untracked\)/i });

    // Reachable where it has been allowed — an event that genuinely cannot take
    // payment through the app still has to be bookable — but never presented as
    // an equal of the deals the app actually settles.
    expect(manual).toBeInTheDocument();
    expect(screen.getByText(/exception — the app cannot track this/i)).toBeInTheDocument();

    // Last, so every trackable deal is read before this one is reached.
    const labels = screen.getAllByRole('option').map((option) => option.textContent || '');
    expect(labels.at(-1)).toMatch(/manual agreement \(untracked\)/i);
  });

  it('never lands a multi-day event on a deal it cannot be offered', async () => {
    // The form used to default to Access-Only, which a retreat is never
    // offered — it appeared as a fifth, invalid option in the venue's list.
    const { user, dialog } = await openOfferModal([multiDayEvent]);

    await user.click(within(dialog).getByTestId('select-venue-offer-model'));

    await waitFor(() => {
      expect(screen.getByRole('option', { name: /per room \/ per night/i })).toBeInTheDocument();
    });
    // Five as always, plus Barter Deal — a retreat can be traded for as
    // readily as a bar can.
    expect(screen.getAllByRole('option')).toHaveLength(6);
    expect(screen.getByRole('option', { name: /barter deal/i })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /access-only/i })).not.toBeInTheDocument();
  });
});
