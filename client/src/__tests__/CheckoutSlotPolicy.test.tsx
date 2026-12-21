import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import Checkout from '../pages/checkout';

// Tim, 122.4: the checkout of a venue slot shows the great price with the
// walk-in price crossed out, the refund policy in plain words and the house
// rules, and Pay stays off until the box is ticked. No payment is set up
// before the tick, and the tick travels with it.

vi.mock('wouter', () => ({
  useRoute: () => [true, { id: 'exp-slot' }],
  useLocation: () => ['/checkout/exp-slot', vi.fn()],
  Link: ({ children, href }: any) => <a href={href}>{children}</a>,
}));

vi.mock('@/components/navigation', () => ({ default: () => <nav /> }));
vi.mock('@/components/MVGProgressWidget', () => ({ default: () => <div /> }));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, user: { id: 'koper1' } }),
}));
vi.mock('@/hooks/usePromoterAttribution', () => ({
  getAttribution: () => ({ promoterId: null, referralCode: null, shareToken: null }),
  clearAttribution: vi.fn(),
}));
vi.mock('@/lib/stripeKey', () => ({ getStripePublishableKey: () => 'pk_test_dummy' }));
vi.mock('@stripe/stripe-js', () => ({ loadStripe: vi.fn(() => Promise.resolve(null)) }));
vi.mock('@stripe/react-stripe-js', () => ({
  Elements: ({ children }: any) => <div data-testid="stripe-elements">{children}</div>,
  PaymentElement: () => <div data-testid="payment-element" />,
  useStripe: () => null,
  useElements: () => null,
}));

const day = new Date(Date.now() + 5 * 86400000).toISOString();

const slotEvent = {
  id: 'exp-slot',
  title: 'Hyrox class',
  description: 'Hyrox class at Reboot Bruc.',
  price: 16,
  pricePerPerson: 16,
  startDate: day,
  endDate: day,
  location: 'Barcelona',
  maxParticipants: 9,
  currentParticipants: 0,
  currency: 'eur',
  ticketSkus: [{ id: 'slot', ticketName: '18:00 to 19:00', pricingMode: 'fixed', pricePerPerson: 16, ticketCapacity: 9, soldCount: 0 }],
};

const terms = {
  isSlot: true,
  slotId: 'slot-1',
  title: 'Hyrox class',
  venueName: 'Reboot Bruc',
  day: '2026-12-24',
  startTime: '18:00',
  endTime: '19:00',
  when: 'Thu 24 Dec, 18:00 to 19:00',
  startsAt: '2026-12-24T17:00:00.000Z',
  currency: 'EUR',
  pricingMode: 'fixed',
  price: 16,
  walkInPrice: 20,
  refundPolicy: 'non_refundable',
  refundHours: null,
  refundUntil: null,
  policyText: "Non-refundable: no refund if you cancel or don't show up.",
  houseRules: 'Arrive 10 minutes early. Late arrivals cannot join the class.',
  dateCancelled: false,
};

let intentBodies: any[];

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

describe('the checkout of a venue slot (122.4)', () => {
  beforeEach(() => {
    intentBodies = [];
    window.history.replaceState({}, '', '/checkout/exp-slot?ticketSkuId=slot&quantity=1&paymentMode=full');
    vi.stubEnv('VITE_STRIPE_PUBLIC_KEY', 'pk_test_dummy');
    global.fetch = vi.fn(async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.includes('/api/slot-checkout/exp-slot')) return { ok: true, json: async () => terms } as any;
      if (url.includes('/api/create-payment-intent')) {
        intentBodies.push(JSON.parse(init?.body || '{}'));
        return {
          ok: true,
          json: async () => ({
            clientSecret: 'pi_test_secret', fullPrice: 16, unitPrice: 16, ticketQuantity: 1,
            ticketName: '18:00 to 19:00', ticketSkuId: 'slot', hasDeposit: false, paymentMode: 'full',
          }),
        } as any;
      }
      if (url.includes('/api/experiences/exp-slot')) return { ok: true, json: async () => slotEvent } as any;
      return { ok: true, json: async () => ({}) } as any;
    }) as any;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('shows the total for everyone booked before the box is ticked, not the price of one', async () => {
    window.history.replaceState({}, '', '/checkout/exp-slot?ticketSkuId=slot&quantity=3&paymentMode=full');
    renderCheckout();
    await screen.findByTestId('slot-checkout-policy');
    expect(intentBodies).toHaveLength(0);
    // Three people at €16: €48, though no payment (with the server's price) exists yet.
    const summary = screen.getByText('Total').parentElement!;
    expect(summary).toHaveTextContent('€48.00');
    expect(screen.getByText('Full Price').parentElement!).toHaveTextContent('€48.00');
  });

  it('shows the price, the policy and the house rules, and keeps Pay off until the box is ticked', async () => {
    renderCheckout();

    expect(await screen.findByTestId('slot-checkout-policy')).toHaveTextContent("Non-refundable: no refund if you cancel or don't show up.");
    expect(screen.getByTestId('slot-checkout-house-rules')).toHaveTextContent('Arrive 10 minutes early.');
    expect(screen.getByTestId('slot-checkout-price')).toHaveTextContent('€16.00');
    expect(screen.getByTestId('slot-checkout-walk-in')).toHaveTextContent('€20.00');
    // No generic "free cancellation" promise for a slot.
    expect(screen.queryByText(/Free cancellation up to 24 hours/)).toBeNull();
    expect(screen.getByTestId('slot-checkout-accept-label')).toHaveTextContent('I accept the refund policy and the house rules');
    expect(screen.getByTestId('slot-pay-locked')).toHaveTextContent('Tick the box above to accept the refund policy and the house rules.');

    expect(screen.getByTestId('button-complete-booking')).toBeDisabled();
    expect(intentBodies).toHaveLength(0);

    await userEvent.click(screen.getByTestId('slot-checkout-accept'));

    await screen.findByTestId('payment-element');
    expect(intentBodies).toHaveLength(1);
    expect(intentBodies[0]).toMatchObject({ experienceId: 'exp-slot', ticketSkuId: 'slot', acceptSlotPolicy: true });
    expect(screen.getByTestId('button-complete-booking')).not.toBeDisabled();

    // Unticked again: Pay is off, and says why.
    await userEvent.click(screen.getByTestId('slot-checkout-accept'));
    await waitFor(() => expect(screen.getByTestId('button-complete-booking')).toBeDisabled());
    expect(screen.getByTestId('text-slot-pay-blocked')).toBeInTheDocument();
  });

  it('pay what you want for two: the amount is per person, and Pay and the summary say the total charged', async () => {
    window.history.replaceState({}, '', '/checkout/exp-slot?ticketSkuId=slot&quantity=2&paymentMode=full');
    const pwywEvent = {
      ...slotEvent,
      price: 5,
      pricePerPerson: 5,
      ticketSkus: [{ id: 'slot', ticketName: '21:00 to 23:00', pricingMode: 'pwyw', pricePerPerson: 5, suggestedPrice: 5, minPrice: 0, ticketCapacity: 9, soldCount: 0 }],
    };
    const fetchMock = global.fetch as any;
    const base = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.includes('/api/slot-checkout/exp-slot')) return { ok: true, json: async () => ({ ...terms, pricingMode: 'pwyw', price: 5, walkInPrice: null }) } as any;
      if (url.includes('/api/experiences/exp-slot')) return { ok: true, json: async () => pwywEvent } as any;
      // The payment is still being set up.
      if (url.includes('/api/create-payment-intent')) {
        intentBodies.push(JSON.parse(init?.body || '{}'));
        return new Promise(() => {});
      }
      return base(input, init);
    });
    renderCheckout();

    expect(await screen.findByLabelText('Your price per person (EUR)')).toHaveValue(5);
    expect(screen.getByTestId('pwyw-total')).toHaveTextContent('2 people × €5.00 = €10.00');
    await userEvent.click(screen.getByTestId('slot-checkout-accept'));
    const pay = screen.getByRole('button', { name: 'Continue — Pay €10.00' });
    await userEvent.click(pay);

    await waitFor(() => expect(intentBodies).toHaveLength(1));
    expect(intentBodies[0]).toMatchObject({ userPrice: 5, ticketQuantity: 2, acceptSlotPolicy: true });
    // While the payment is set up, the summary already says what is charged: €5 for each of the two.
    expect((await screen.findByText('Total')).parentElement!).toHaveTextContent('€10.00');
  });

  it('asks to accept the refund policy only when neither the slot nor the venue has house rules', async () => {
    terms.houseRules = null as any;
    try {
      renderCheckout();
      const label = await screen.findByTestId('slot-checkout-accept-label');
      expect(label.textContent).toBe('I accept the refund policy');
      expect(screen.queryByTestId('slot-checkout-house-rules')).toBeNull();
      expect(screen.getByTestId('slot-pay-locked')).toHaveTextContent('Tick the box above to accept the refund policy. Then you can pay.');
      expect(screen.getByTestId('slot-pay-locked').textContent).not.toContain('house rules');
    } finally {
      terms.houseRules = 'Arrive 10 minutes early. Late arrivals cannot join the class.';
    }
  });

  it('says so, and offers no box, when the venue cancelled the date', async () => {
    terms.dateCancelled = true;
    try {
      renderCheckout();
      expect(await screen.findByTestId('slot-checkout-date-cancelled')).toBeInTheDocument();
      expect(screen.queryByTestId('slot-checkout-accept')).toBeNull();
      expect(screen.getByTestId('button-complete-booking')).toBeDisabled();
      expect(intentBodies).toHaveLength(0);
    } finally {
      terms.dateCancelled = false;
    }
  });
});
