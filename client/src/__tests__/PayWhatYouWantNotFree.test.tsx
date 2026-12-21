import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// A pay-what-you-want event with no minimum read "Free" on its page, its
// ticket card and the homepage card, while the Events list said "Pay what you
// want". It isn't free: the checkout asks for a contribution. A really free
// event still says Free.

vi.mock('wouter', () => ({
  useRoute: (pattern: string) => (pattern === '/e/:slugOrId' ? [true, { slugOrId: 'canal-walk' }] : [false, null]),
  useLocation: () => ['/e/canal-walk', vi.fn()],
  useSearch: () => '',
  Link: ({ children, href, ...rest }: any) => <a href={href} {...rest}>{children}</a>,
}));
vi.mock('@/components/navigation', () => ({ default: () => <nav /> }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: null, isAuthenticated: false, isLoading: false }) }));
vi.mock('@/hooks/useRealtimeUpdates', () => ({ useRealtimeMVGUpdates: () => ({ isConnected: false }) }));
vi.mock('@/components/LocationMap', () => ({ LocationMap: () => null, AddressLink: () => null }));
vi.mock('@/components/ChatTeaser', () => ({ ChatTeaser: () => null }));

import ExperienceDetails from '../pages/experience-details';
import { DiscoveryExperienceCard } from '../components/DiscoveryExperienceCard';
import { zeroPriceLabel } from '../components/events/eventBits';

const inDays = (days: number) => new Date(Date.now() + days * 86400000).toISOString();

const canalWalk = {
  id: 'canal',
  slug: 'canal-walk',
  title: 'Canal walk and stroopwafels',
  city: 'Amsterdam',
  location: 'Westerpark',
  status: 'published',
  startDate: inDays(5),
  endDate: inDays(5),
  startTime: '11:00',
  currency: 'EUR',
  price: '0.00',
  pricePerPerson: '0.00',
  currentParticipants: 0,
  maxParticipants: 12,
  ticketSkus: [{ id: 'ga', ticketName: 'Walker', pricingMode: 'pwyw', pricePerPerson: 0, minPrice: 0, suggestedPrice: 8, ticketCapacity: 12 }],
};
const freeRun = { ...canalWalk, id: 'run', slug: 'free-run', title: 'Free run', ticketSkus: [{ id: 'rsvp', ticketName: 'RSVP', pricingMode: 'free_rsvp', pricePerPerson: 0, ticketCapacity: 12 }] };

let event: any;

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, queryFn: async () => null } },
  });
  global.fetch = vi.fn(async (input: any) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.startsWith('/api/experiences/canal-walk')) return { ok: true, json: async () => event } as any;
    return { ok: false, json: async () => null } as any;
  }) as any;
  return render(<QueryClientProvider client={client}><ExperienceDetails /></QueryClientProvider>);
}

describe('a pay-what-you-want event with no minimum', () => {
  beforeEach(() => {
    event = canalWalk;
  });

  it('says Pay what you want on its page and its ticket card, not Free', async () => {
    renderPage();
    expect((await screen.findAllByTestId('text-price-per-person'))[0]).toHaveTextContent('Pay what you want');
    fireEvent.click(screen.getAllByTestId(/^button-choose-ticket-/)[0]);
    expect((await screen.findByTestId('ticket-price-0'))).toHaveTextContent('Pay what you want');
  });

  it('a really free event still says Free', async () => {
    event = freeRun;
    renderPage();
    expect((await screen.findAllByTestId('text-price-per-person'))[0]).toHaveTextContent('Free');
    fireEvent.click(screen.getAllByTestId(/^button-choose-ticket-/)[0]);
    expect((await screen.findByTestId('ticket-price-0'))).toHaveTextContent('Free');
  });

  it('says Pay what you want on the homepage card; Free stays Free', () => {
    const { unmount } = render(<DiscoveryExperienceCard experience={canalWalk} />);
    expect(screen.getByTestId('card-price-canal')).toHaveTextContent('Pay what you want');
    unmount();
    render(<DiscoveryExperienceCard experience={freeRun} />);
    expect(screen.getByTestId('card-price-run')).toHaveTextContent('Free');
  });

  it('a free ticket next to a pay-what-you-want one makes the event Free, as the Events list says', () => {
    expect(zeroPriceLabel({ ticketSkus: [canalWalk.ticketSkus[0], freeRun.ticketSkus[0]] })).toBe('Free');
    expect(zeroPriceLabel({ ticketSkus: [{ pricingMode: 'fixed', pricePerPerson: 0 }] })).toBe('Free');
    expect(zeroPriceLabel({ ticketSkus: [canalWalk.ticketSkus[0]] })).toBe('Pay what you want');
  });
});
