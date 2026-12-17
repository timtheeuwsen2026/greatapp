import { describe, it, expect, vi } from 'vitest';
import { render, screen, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

// Tim, 18 Dec: "When I book a class it gives me the same issues again, that
// it has zero bookings, whilst I'm also marked as going and having booked."
// His account is a test account, so his bookings are test bookings and are
// left out of every count by design. The screens now say so to him, and only
// to him.

vi.mock('wouter', () => ({
  useLocation: () => ['/', vi.fn()],
  Link: ({ children, href, ...rest }: any) => <a href={href} {...rest}>{children}</a>,
}));
vi.mock('@/components/navigation', () => ({ default: () => <nav /> }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'tim' }, isAuthenticated: true, isLoading: false }) }));

import TravelerBookings from '../pages/TravelerBookings';
import { DiscoveryExperienceCard } from '../components/DiscoveryExperienceCard';
import { SwipeCardFace } from '../components/events/EventDeck';
import { joinedLine } from '../components/ExperienceParticipantSocialProof';
import { useMyBookings } from '../hooks/useMyBookings';

const inDays = (days: number) => new Date(Date.now() + days * 86400000).toISOString();

const bookClub = {
  id: 'bookclub',
  slug: 'the-bookclub-barcelona-copy',
  title: 'The BookClub Barcelona',
  city: 'Barcelona',
  coverImageUrl: null,
  startDate: inDays(5),
  endDate: inDays(5),
  startTime: '19:00',
  location: 'Barcelona',
  venue: null,
  price: '0',
  currency: 'EUR',
  status: 'approved',
  requireMinimumParticipants: true,
  minimumParticipants: 10,
  currentParticipants: 0,
  maxParticipants: 20,
  mvgMet: false,
  mvgStatus: 'pending',
  lifecycleStatus: 'forming',
  ticketSkus: [{ id: 'free', pricePerPerson: 0 }],
};

const booking = (overrides: Record<string, unknown> = {}) => ({
  id: 'bk-1',
  experienceId: 'bookclub',
  userId: 'tim',
  status: 'fully_paid',
  amount: '0.00',
  isDepositOnly: false,
  balancePaid: true,
  depositAmount: '0.00',
  balanceAmount: '0.00',
  balanceDueDate: null,
  totalPrice: '0.00',
  ticketName: 'Free RSVP',
  ticketQuantity: 1,
  cancelledAt: null,
  createdAt: new Date().toISOString(),
  experience: bookClub,
  ...overrides,
});

function client(bookings: any[]) {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        queryFn: async ({ queryKey }) => {
          const url = (queryKey as string[]).join('/');
          if (url.includes('/api/auth/user')) return { id: 'tim' };
          return bookings;
        },
      },
    },
  });
}

describe('My bookings (Tim, 18 Dec)', () => {
  it('says under the status that a test booking is not in the 0 of 10', async () => {
    render(
      <QueryClientProvider client={client([booking({ testPayment: true })])}>
        <TravelerBookings />
      </QueryClientProvider>,
    );
    expect(await screen.findByTestId('badge-booking-status-bk-1')).toHaveTextContent('Going, waiting for 10 people (0 of 10)');
    expect(screen.getByTestId('text-booking-test-bk-1')).toHaveTextContent(
      "Test booking: your account is a test account, so this booking isn't counted in the 0 of 10.",
    );
  });

  it('says nothing more for a normal booking', async () => {
    render(
      <QueryClientProvider client={client([booking({ testPayment: false, experience: { ...bookClub, currentParticipants: 1 } })])}>
        <TravelerBookings />
      </QueryClientProvider>,
    );
    expect(await screen.findByTestId('badge-booking-status-bk-1')).toHaveTextContent('Going, waiting for 9 people (1 of 10)');
    expect(screen.queryByTestId('text-booking-test-bk-1')).toBeNull();
  });
});

describe('where "Going" comes from: useMyBookings', () => {
  function hook(bookings: any[]) {
    const queryClient = client(bookings);
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    return renderHook(() => useMyBookings(), { wrapper });
  }

  it('knows the person is going on a test booking only', async () => {
    const { result } = hook([booking({ testPayment: true })]);
    await waitFor(() => expect(result.current.isGoing('bookclub')).toBe(true));
    expect(result.current.myBookingIsTest('bookclub')).toBe(true);
  });

  it('counts them in once they hold one real booking, and ignores cancelled test bookings', async () => {
    const { result } = hook([
      booking({ id: 'bk-test', testPayment: true }),
      booking({ id: 'bk-real', testPayment: false }),
      booking({ id: 'bk-old', experienceId: 'ontrack', testPayment: true, status: 'cancelled', cancelledAt: inDays(-1) }),
    ]);
    await waitFor(() => expect(result.current.isGoing('bookclub')).toBe(true));
    expect(result.current.myBookingIsTest('bookclub')).toBe(false);
    expect(result.current.isGoing('ontrack')).toBe(false);
    expect(result.current.myBookingIsTest('ontrack')).toBe(false);
  });
});

describe('the cards never say "Be the first to join" next to Going', () => {
  it('words the line by who is looking', () => {
    expect(joinedLine(0)).toBe('Be the first to join · spots open');
    expect(joinedLine(0, true)).toBe("You're in · spots open");
    expect(joinedLine(0, true, true)).toBe("You're in · test booking, not counted");
    expect(joinedLine(1, true, true)).toBe("1 joined · You're in · test booking, not counted");
    expect(joinedLine(3, true)).toBe('3 joined');
  });

  it('Events and Home card: Going on a test booking', () => {
    render(<DiscoveryExperienceCard experience={bookClub} going goingNotCounted />);
    expect(screen.getByTestId('card-going-bookclub')).toHaveTextContent('Going');
    expect(screen.getByTestId('experience-participant-social-proof-text')).toHaveTextContent("You're in · test booking, not counted");
    expect(screen.queryByText(/Be the first to join/)).toBeNull();
  });

  it('Events and Home card: not booked still invites people in', () => {
    render(<DiscoveryExperienceCard experience={bookClub} />);
    expect(screen.getByTestId('experience-participant-social-proof-text')).toHaveTextContent('Be the first to join · spots open');
  });

  it('Swipe card: "0 in" next to Going says the test booking is not counted', () => {
    render(<SwipeCardFace item={{ kind: 'event', id: 'bookclub', event: bookClub, going: true, testBooking: true }} />);
    expect(screen.getByTestId('card-going')).toBeInTheDocument();
    expect(screen.getByText('Test booking, not counted')).toBeInTheDocument();
  });

  it('Swipe card: a normal booking has no such line', () => {
    render(<SwipeCardFace item={{ kind: 'event', id: 'bookclub', event: { ...bookClub, currentParticipants: 1 }, going: true }} />);
    expect(screen.queryByText('Test booking, not counted')).toBeNull();
  });
});
