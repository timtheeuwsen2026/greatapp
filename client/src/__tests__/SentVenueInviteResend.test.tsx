import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import DealsPage from '../pages/deals';

// Bandido Cafe never received their invitation and the creator had no way to
// send it again short of rebuilding the whole event. Since point 91 an email
// invite is a thread on the one Deals page ("Awaiting venue"), and the same
// card with Resend opens at /deals/invite/:id.

const toast = vi.fn();
const PATH = '/deals/invite/invite-1';

vi.mock('wouter', () => ({
  useLocation: () => [PATH, vi.fn()],
  useSearch: () => '',
  useRoute: (pattern: string) => {
    const names: string[] = [];
    const re = new RegExp('^' + pattern.replace(/:([A-Za-z]+)/g, (_m: string, name: string) => { names.push(name); return '([^/]+)'; }) + '$');
    const match = PATH.match(re);
    if (!match) return [false, null];
    return [true, Object.fromEntries(names.map((name, index) => [name, match[index + 1]]))];
  },
  Link: ({ children, href, ...rest }: any) => <a href={href} {...rest}>{children}</a>,
}));

vi.mock('@/components/navigation', () => ({ default: () => <nav /> }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));
const MOCK_USER = { id: 'creator-1', role: 'creator', roles: ['participant', 'creator'] };

// The partner tooling gate reads the session directly. Mocked here rather than
// wrapped in a provider: the real one talks to Supabase.
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: MOCK_USER, isAuthenticated: true, isLoading: false }),
}));


const sentInvite = {
  id: 'invite-1',
  experienceId: 'exp-1',
  experienceTitle: 'The Saturday Social Sweat',
  venueName: 'Bandido Cafe',
  email: 'hello@bandido.test',
  proposedModel: 'revenue_share',
  proposedValue: 40,
  currency: 'eur',
  status: 'pending',
  sentAt: '2026-08-09T18:46:43.653Z',
  lastSentAt: '2026-08-09T18:46:43.653Z',
};

let resendResponse: { status: number; body: any };
let requests: Array<{ url: string; method: string }>;

function renderInvite() {
  requests = [];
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

  global.fetch = vi.fn(async (input: any, init?: any) => {
    const url = String(typeof input === 'string' ? input : input.url);
    requests.push({ url, method: init?.method || 'GET' });

    if (url.includes('/resend')) {
      return new Response(JSON.stringify(resendResponse.body), {
        status: resendResponse.status,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    const body = url.includes('/api/creator/venue-invites')
      ? [sentInvite]
      // An approved creator: the deal tools are gated on approval.
      : url.includes('/api/partner-access')
        ? { state: "approved", canUseTooling: true, onboardingHref: null, title: "", message: "" }
        : url.includes('/api/creator-profile')
          ? { id: 'profile-1', completed: true, approved: true }
          : url.includes('/api/creator/onboard')
            ? { completed: true }
            : [];
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as any;

  return render(
    <QueryClientProvider client={queryClient}>
      <DealsPage />
    </QueryClientProvider>,
  );
}

/** The invite opens as its own thread on the Deals page. */
async function openVenueOffers() {
  const user = userEvent.setup();
  renderInvite();
  await screen.findByTestId('organiser-menu');
  return user;
}

describe('Resending a venue invitation', () => {
  beforeEach(() => {
    toast.mockClear();
    resendResponse = { status: 200, body: { success: true, email: 'hello@bandido.test' } };
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('offers a resend on an invitation still waiting on the venue', async () => {
    await openVenueOffers();

    const card = await screen.findByTestId('sent-venue-invite-invite-1');
    expect(card).toHaveTextContent('Bandido Cafe');
    expect(within(card).getByTestId('button-resend-venue-invite-invite-1')).toBeInTheDocument();
  });

  it('asks the server to send it again and says so', async () => {
    const user = await openVenueOffers();

    await user.click(await screen.findByTestId('button-resend-venue-invite-invite-1'));

    await waitFor(() => {
      expect(requests.some((r) =>
        r.method === 'POST' && r.url.includes('/api/creator/venue-invites/invite-1/resend'),
      )).toBe(true);
    });
    await waitFor(() => {
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Invitation resent' }));
    });
  });

  it('passes the cooldown back to the creator rather than claiming it sent', async () => {
    resendResponse = {
      status: 429,
      body: { message: 'An invitation already went to hello@bandido.test moments ago. You can send it again in 4 minutes.' },
    };
    const user = await openVenueOffers();

    await user.click(await screen.findByTestId('button-resend-venue-invite-invite-1'));

    await waitFor(() => {
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({
        title: 'Could not resend',
        description: expect.stringContaining('send it again in 4 minutes'),
        variant: 'destructive',
      }));
    });
  });
});
