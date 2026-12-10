import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import Checkout from '../pages/checkout';

// Tim, 8 Dec, on the booking page: the date said twice for a one-day event,
// "3 / 80 participants" next to "2 of 10 joined", and Ticket, Quantity, Full
// price and Total for a single ticket. Now: the date once, the numbers named
// once ("10 needed · 80 spots"), and one line for one ticket.

vi.mock('wouter', () => ({
  useRoute: () => [true, { id: 'exp-mvg' }],
  useLocation: () => ['/checkout/exp-mvg', vi.fn()],
  Link: ({ children, href }: any) => <a href={href}>{children}</a>,
}));

vi.mock('@/components/navigation', () => ({ default: () => <nav /> }));
vi.mock('@/components/MVGProgressWidget', () => ({ default: () => <div data-testid="mvg-widget">2 of 10 joined</div> }));

vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, user: { id: 'user-1' } }),
}));

vi.mock('@/hooks/usePromoterAttribution', () => ({
  getAttribution: () => ({ promoterId: null, referralCode: null, shareToken: null }),
  clearAttribution: vi.fn(),
}));

// The key is read when the page module loads, before any beforeEach.
vi.mock('@/lib/stripeKey', () => ({ getStripePublishableKey: () => 'pk_test_dummy' }));

vi.mock('@stripe/stripe-js', () => ({ loadStripe: vi.fn(() => Promise.resolve(null)) }));
vi.mock('@stripe/react-stripe-js', () => ({
  Elements: ({ children }: any) => <div data-testid="stripe-elements">{children}</div>,
  PaymentElement: () => <div data-testid="payment-element" />,
  useStripe: () => null,
  useElements: () => null,
}));

const day = new Date(Date.now() + 20 * 86400000).toISOString();

const mvgExperience = {
  id: 'exp-mvg',
  title: 'Good Soles X Raro Coffee',
  description: 'Sunday 5k',
  price: 12,
  pricePerPerson: 12,
  startDate: day,
  endDate: day,
  location: 'Barcelona',
  maxParticipants: 80,
  currentParticipants: 2,
  requireMinimumParticipants: true,
  minimumParticipants: 10,
  currency: 'EUR',
  ticketSkus: [{ id: 'sku-ga', ticketName: 'General Admission', pricePerPerson: 12, ticketCapacity: 80, soldCount: 3 }],
};

function renderCheckout() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        queryFn: async ({ queryKey }) => {
          const res = await fetch((queryKey as string[]).join('/'));
          if (!res.ok) throw new Error('request failed');
          return res.json();
        },
      },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <Checkout />
    </QueryClientProvider>,
  );
}

describe('the booking summary, said once (Tim, 8 Dec)', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/checkout/exp-mvg?ticketSkuId=sku-ga&quantity=1');
    vi.stubEnv('VITE_STRIPE_PUBLIC_KEY', 'pk_test_dummy');
    global.fetch = vi.fn(async (input: any) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.includes('/api/create-payment-intent')) {
        return {
          ok: true,
          json: async () => ({
            clientSecret: 'pi_test_secret',
            fullPrice: 12,
            unitPrice: 12,
            ticketQuantity: 1,
            ticketName: 'General Admission',
            ticketSkuId: 'sku-ga',
            hasDeposit: false,
            paymentMode: 'full',
            isMVGExperience: true,
            mvgMin: 10,
          }),
        } as any;
      }
      if (url.includes('/api/experiences/exp-mvg')) {
        return { ok: true, json: async () => mvgExperience } as any;
      }
      return { ok: true, json: async () => ({}) } as any;
    }) as any;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('shows the date once, the numbers once and one line for one ticket', async () => {
    renderCheckout();

    const ticketLine = await screen.findByTestId('summary-one-ticket');
    expect(ticketLine.textContent).toBe('1 × General Admission · €12.00');
    expect(screen.queryByText('Quantity')).toBeNull();
    expect(screen.queryByText('Full Price')).toBeNull();
    expect(screen.queryByText('Total')).toBeNull();

    expect(screen.getByTestId('checkout-group-numbers').textContent).toBe('10 needed · 80 spots');
    expect(screen.queryByText(/participants/)).toBeNull();

    const dateText = screen.getByTestId('checkout-date').textContent || '';
    expect(dateText).not.toContain(' - ');

    // The money promise once, beside the pay button; no "held securely".
    expect(screen.queryByText(/held securely/)).toBeNull();
    expect(screen.getAllByText(/full refund/i)).toHaveLength(1);

    // No second count from booking-stats.
    const calledUrls = (global.fetch as any).mock.calls.map((call: any[]) =>
      typeof call[0] === 'string' ? call[0] : call[0].url,
    );
    expect(calledUrls.some((url: string) => url.includes('booking-stats'))).toBe(false);
  });
});
