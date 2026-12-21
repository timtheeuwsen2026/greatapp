import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// Point 122.4: a deal the venue accepts closes its days, so people booked on
// the venue's slots those days are shown first, like blocking a day.

const apiRequest = vi.fn();
vi.mock('@/lib/queryClient', () => ({
  apiRequest: (...args: any[]) => apiRequest(...args),
  readableError: (error: any, fallback = 'Something went wrong') => error?.message || fallback,
}));
const toast = vi.fn();
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('@/components/DigitalHandshakeContract', () => ({ DigitalHandshakeContract: () => null }));

import { VenueOfferCard } from '../components/deals/VenueDealPanel';

const offer = {
  id: 'exp-1', title: 'Deltaman', startDate: '2026-12-31T12:00:00Z', endDate: null, maxParticipants: 20, price: '15',
  contract: { id: 'contract-1', status: 'pending', model: 'revenue_share', terms: {} },
};
const booked = {
  code: 'slot_has_bookings',
  message: 'People are booked on your slots on the days of this deal.',
  people: 1,
  affected: [{ slotId: 's1', title: 'QA Yoga Wednesday', day: '2026-12-31', when: 'Thu 31 Dec, 18:00 to 19:00',
    people: [{ name: 'Koper One', people: 1, startTime: '18:00', paid: true, amountLabel: '€15.00', status: 'booked' }] }],
};

function renderCard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><VenueOfferCard offer={offer} roomId="room-1" /></QueryClientProvider>);
}

describe('accepting a deal over days people booked on the venue slots', () => {
  beforeEach(() => {
    apiRequest.mockReset();
    toast.mockReset();
  });

  it('shows who is booked, and accepts with their refunds once the venue confirms', async () => {
    apiRequest
      .mockRejectedValueOnce(new Error(`409: ${JSON.stringify(booked)}`))
      .mockResolvedValueOnce({ json: async () => ({ success: true }) });
    renderCard();
    fireEvent.click(screen.getByTestId('button-room-accept-offer'));

    const dialog = await screen.findByTestId('dialog-booked-people');
    expect(dialog.textContent).toContain('People are booked on your slots on the days of this deal.');
    expect(dialog.textContent).toContain('18:00 · Koper One · paid €15.00, refunded in full');
    expect(toast).not.toHaveBeenCalled();
    expect(apiRequest.mock.calls[0]).toEqual(['POST', '/api/venue/offers/exp-1/accept', {}]);

    fireEvent.click(screen.getByTestId('booked-people-confirm'));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(2));
    expect(apiRequest.mock.calls[1]).toEqual(['POST', '/api/venue/offers/exp-1/accept', { cancelBookings: true }]);
    await waitFor(() => expect(screen.queryByTestId('dialog-booked-people')).toBeNull());
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Offer accepted' }));
  });
});
