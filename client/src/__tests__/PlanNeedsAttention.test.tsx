import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// Tim, 11 Dec (boards PL1 and T1): "Needs your attention" is on Plan, and
// open slots saved with a swipe show under Saved.

vi.mock('wouter', () => ({
  useLocation: () => ['/plan', vi.fn()],
  Link: ({ children, href, ...rest }: any) => <a href={href} {...rest}>{children}</a>,
}));
vi.mock('@/components/navigation', () => ({ default: () => <nav /> }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'u1' }, isAuthenticated: true, isLoading: false }) }));
vi.mock('@/components/events/MySlotBookings', () => ({ MySlotBookings: () => <div data-testid="my-slot-bookings" /> }));

import PlanPage from '../pages/plan';

function renderPlan(data: Record<string, unknown>) {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        queryFn: async ({ queryKey }) => {
          const value = data[String(queryKey[0])];
          if (value instanceof Error) throw value;
          return value ?? [];
        },
      },
    },
  });
  return render(<QueryClientProvider client={client}><PlanPage /></QueryClientProvider>);
}

const inTwoDays = (() => {
  const date = new Date();
  date.setDate(date.getDate() + 2);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
})();

describe('Plan: Needs your attention', () => {
  it('shows what waits at the top, each with its action, and the saved slots under Saved', async () => {
    renderPlan({
      '/api/bookings/my-bookings': [{
        id: 'b1',
        status: 'confirmed',
        experience: {
          id: 'e1', title: 'Tapas night', startDate: inTwoDays,
          requireMinimumParticipants: true, minimumParticipants: 6, currentParticipants: 4, mvgStatus: 'pending',
        },
      }],
      '/api/messages/inbox': { unreadCount: 2 },
      '/api/partner-home/access': { hasAccess: false, pendingCount: 0 },
      '/api/saved-slots': [{
        id: 's1', slotId: 'gym', day: inTwoDays, start: '10:00',
        slot: { id: 'gym', title: 'Open gym', venueName: 'La Huella', venueSlug: 'la-huella' },
      }],
    });

    const strip = await screen.findByTestId('plan-attention');
    expect(strip.textContent).toContain('Needs your attention');
    expect(within(strip).getByTestId('plan-attention-messages').textContent).toContain('2 unread messages');
    expect(within(strip).getByTestId('plan-attention-action-group-b1').getAttribute('href')).toBe('/e/e1');
    // Invites only when the account has Partner Home.
    expect(within(strip).queryByTestId('plan-attention-invites')).toBeNull();

    const saved = await screen.findByTestId('plan-saved-slot-s1');
    expect(saved.textContent).toContain('Open gym');
    expect(saved.textContent).toContain('La Huella');
    expect(saved.getAttribute('href')).toBe(`/v/la-huella?slot=gym&date=${inTwoDays}`);
  });

  it('shows no strip when nothing waits, and copes with no saved-slots list yet', async () => {
    renderPlan({
      '/api/messages/inbox': { unreadCount: 0 },
      '/api/saved-slots': new Error('404: Not found'),
    });
    await screen.findByTestId('plan-tickets');
    expect(screen.queryByTestId('plan-attention')).toBeNull();
    expect(screen.queryByTestId(/^plan-saved-slot-/)).toBeNull();
  });
});
