import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DEFAULT_SLOT_FEE_SETTINGS } from '@shared/slotFees';
import { AdminSlotFeeDefaults, AdminVenueSlotFee } from '../components/AdminSlotFees';

// Tim, 122.1: admin sets Great's fee on venue slots as a percentage, a fixed
// amount or price bands. Only the chosen type's fields are shown, so only
// those are checked and sent: a hidden field keeps what was saved.

const { apiRequest } = vi.hoisted(() => ({ apiRequest: vi.fn(async (..._args: any[]) => ({ json: async () => ({}) })) }));
vi.mock('@/lib/queryClient', () => ({
  apiRequest,
  readableError: (error: Error) => error.message,
}));

const platform = { ...DEFAULT_SLOT_FEE_SETTINGS };
const BANDS = [{ maxPrice: 14.99, fee: 2 }, { maxPrice: 30, fee: 4 }, { maxPrice: null, fee: 6 }];

function renderWith(data: Record<string, unknown>, ui: JSX.Element) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, queryFn: async ({ queryKey }) => data[(queryKey as string[]).join('/')] } },
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

const sent = () => apiRequest.mock.calls.at(-1);

beforeEach(() => apiRequest.mockClear());

describe('the platform default (Payments)', () => {
  const renderDefaults = () => renderWith({ '/api/admin/slot-fees': { platform, example: '' } }, <AdminSlotFeeDefaults />);

  it('an emptied percentage, then price bands: sends the bands only, so the saved 20% is kept, not 0%', async () => {
    renderDefaults();
    fireEvent.click(await screen.findByTestId('platform-slot-fee-type-percent'));
    fireEvent.change(screen.getByTestId('platform-slot-fee-percent'), { target: { value: '' } });
    fireEvent.click(screen.getByTestId('platform-slot-fee-type-bands'));
    fireEvent.click(screen.getByTestId('button-save-platform-slot-fee'));
    await waitFor(() => expect(apiRequest).toHaveBeenCalled());
    expect(sent()).toEqual(['PUT', '/api/admin/slot-fees', { type: 'bands', bands: BANDS, unit: 'spot' }]);
  });

  it('150 typed in the hidden percentage does not stop saving price bands', async () => {
    renderDefaults();
    fireEvent.click(await screen.findByTestId('platform-slot-fee-type-percent'));
    fireEvent.change(screen.getByTestId('platform-slot-fee-percent'), { target: { value: '150' } });
    expect(screen.getByRole('alert')).toHaveTextContent('Fill in a percentage from 0 to 100.');
    fireEvent.click(screen.getByTestId('platform-slot-fee-type-bands'));
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByTestId('button-save-platform-slot-fee'));
    await waitFor(() => expect(apiRequest).toHaveBeenCalled());
    expect(sent()?.[2]).not.toHaveProperty('percent');
  });

  it('a percentage sends the percentage only; the hidden unit and bands keep what was saved', async () => {
    renderDefaults();
    fireEvent.click(await screen.findByTestId('platform-slot-fee-type-fixed'));
    fireEvent.click(screen.getByTestId('platform-slot-fee-unit-type-booking'));
    fireEvent.click(screen.getByTestId('platform-slot-fee-type-percent'));
    fireEvent.change(screen.getByTestId('platform-slot-fee-percent'), { target: { value: '15' } });
    fireEvent.click(screen.getByTestId('button-save-platform-slot-fee'));
    await waitFor(() => expect(apiRequest).toHaveBeenCalled());
    expect(sent()?.[2]).toEqual({ type: 'percent', percent: 15 });
  });
});

describe("a venue's own fee (Venues)", () => {
  const venue = { id: 'raro', name: 'Raro Coffee', slotFeeType: 'percent', slotFeePercent: '20.00' };
  const renderVenue = () => renderWith({
    '/api/admin/venues/raro/slot-fee': {
      venueId: 'raro', name: 'Raro Coffee', own: { type: 'percent', percent: 20, fixed: null, bands: null },
      platform, resolved: { ...platform, type: 'percent', percent: 20 }, example: '',
    },
  }, <AdminVenueSlotFee venue={venue} />);

  it('150 typed in the percentage, then price bands: saves the bands, nothing about the hidden percentage', async () => {
    renderVenue();
    fireEvent.click(screen.getByTestId('button-slot-fee-raro'));
    fireEvent.change(await screen.findByTestId('venue-slot-fee-percent'), { target: { value: '150' } });
    fireEvent.click(screen.getByTestId('venue-slot-fee-type-bands'));
    fireEvent.click(screen.getByTestId('button-save-venue-slot-fee'));
    await waitFor(() => expect(apiRequest).toHaveBeenCalled());
    expect(sent()).toEqual(['PUT', '/api/admin/venues/raro/slot-fee', { type: 'bands', bands: BANDS }]);
  });

  it('a fixed amount sends the amount only, not a 0 for an emptied percentage', async () => {
    renderVenue();
    fireEvent.click(screen.getByTestId('button-slot-fee-raro'));
    fireEvent.change(await screen.findByTestId('venue-slot-fee-percent'), { target: { value: '' } });
    fireEvent.click(screen.getByTestId('venue-slot-fee-type-fixed'));
    fireEvent.change(screen.getByTestId('venue-slot-fee-fixed'), { target: { value: '3' } });
    fireEvent.click(screen.getByTestId('button-save-venue-slot-fee'));
    await waitFor(() => expect(apiRequest).toHaveBeenCalled());
    expect(sent()?.[2]).toEqual({ type: 'fixed', fixed: 3 });
  });
});
