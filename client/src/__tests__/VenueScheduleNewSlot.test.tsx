import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { localToday, weekdayOf } from '@shared/venueOpenSlots';

// Tim, 9 Dec (testing with Bandidos): "a new slot overwrites an old one".
// Two causes: a new slot opened at the same default time was drawn exactly on
// top of the old one, and a slot tapped in the planner stayed in the form, so
// filling it in for a new one saved over the old one. A new slot is a POST,
// never a PUT; an overlapping time asks first; and both blocks stay visible.

const apiRequest = vi.fn();
vi.mock('@/lib/queryClient', () => ({
  apiRequest: (...args: any[]) => apiRequest(...args),
  readableError: (error: any, fallback = 'Something went wrong') => error?.message || fallback,
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/components/VenueIcalSync', () => ({ VenueIcalSync: () => null }));
vi.mock('@/components/VenueUsualTerms', () => ({ VenueUsualTerms: () => null }));
vi.mock('@/components/SharedPhotoUpload', () => ({
  SharedPhotoUpload: ({ children }: any) => <div>{children}</div>,
  PhotoPreview: () => null,
}));

import { VenueSchedule } from '../components/VenueSchedule';

const today = localToday();

const lunch = {
  id: 'old-slot',
  venueId: 'v1',
  title: 'Old slot',
  weekdays: [weekdayOf(today)],
  startTime: '17:00',
  endTime: '19:00',
  spots: 10,
  pricePerPerson: null,
  currency: 'EUR',
  openTo: ['bookings', 'group'],
  startsOn: today,
  repeatWeeks: 1,
  status: 'published',
  kind: 'slot',
  priceUnit: 'person',
  confirmedAt: new Date().toISOString(),
  booked: {},
};

function renderSchedule(slots: any[] = [lunch]) {
  const data: Record<string, unknown> = {
    '/api/venue-open-slots/mine': slots,
    '/api/venue/sales': [],
    '/api/venues/v1/addon-catalog': [{ id: 'coffee', name: 'Coffee', venuePrice: 2.5, active: true }],
  };
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, queryFn: async ({ queryKey }) => data[String(queryKey[0])] ?? [] } },
  });
  return render(
    <QueryClientProvider client={client}>
      <VenueSchedule venues={[{ id: 'v1', name: 'Bandidos', approved: true, coverImageUrl: null }]} />
    </QueryClientProvider>,
  );
}

function setValue(testId: string, value: string) {
  fireEvent.change(screen.getByTestId(testId), { target: { value } });
}

/** A finger tap on a block in the planner: opens it in the form. */
function tapBlock(title: string) {
  const block = screen.getAllByTestId('schedule-block').find((entry) => entry.textContent?.includes(title))!;
  fireEvent.pointerDown(block, { button: 0, pointerType: 'touch', clientX: 10, clientY: 10 });
  fireEvent.pointerUp(block, { button: 0, pointerType: 'touch', clientX: 10, clientY: 10 });
}

describe('Schedule: a new slot never replaces an old one', () => {
  beforeEach(() => {
    apiRequest.mockReset();
    apiRequest.mockResolvedValue({ json: async () => ({ id: 'new-slot' }) });
  });

  it('opens a new slot as a POST after a slot was tapped, at the first free time', async () => {
    renderSchedule();
    await screen.findAllByText('Old slot');

    tapBlock('Old slot');
    expect(screen.getByTestId('schedule-form-heading').textContent).toBe('Edit slot');
    expect(screen.getByTestId('slot-editing-note').textContent).toContain('You are changing Old slot');

    fireEvent.click(screen.getByTestId('slot-new-instead'));
    expect(screen.getByTestId('schedule-form-heading').textContent).toBe('Open slot');
    // Not on top of the old slot: the first free time that day.
    expect((screen.getByTestId('slot-from') as HTMLInputElement).value).toBe('19:00');

    setValue('slot-title', 'New slot');
    fireEvent.click(screen.getByTestId('slot-ticket-free'));
    expect(screen.getByTestId('slot-open').textContent).toBe('Publish');
    fireEvent.click(screen.getByTestId('slot-open'));

    await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(1));
    const [method, url, body] = apiRequest.mock.calls[0];
    expect([method, url]).toEqual(['POST', '/api/venue-open-slots']);
    expect(body).toMatchObject({ title: 'New slot', startTime: '19:00', endTime: '21:00', ticketType: 'free', startsOn: today });
    expect(apiRequest.mock.calls.some(([m]) => m === 'PUT')).toBe(false);
  });

  it('warns when a new time overlaps another slot, and lets the venue keep both', async () => {
    renderSchedule();
    await screen.findAllByText('Old slot');

    fireEvent.click(screen.getByTestId('schedule-open-slot'));
    setValue('slot-title', 'Second slot');
    setValue('slot-from', '17:30');
    setValue('slot-to', '18:30');
    fireEvent.click(screen.getByTestId('slot-ticket-free'));
    fireEvent.click(screen.getByTestId('slot-open'));

    const warning = await screen.findByTestId('slot-overlap');
    expect(warning.textContent).toContain('This time overlaps Old slot (17:00 to 19:00)');
    expect(apiRequest).not.toHaveBeenCalled();

    fireEvent.click(within(warning).getByTestId('slot-overlap-keep'));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(1));
    expect(apiRequest.mock.calls[0].slice(0, 2)).toEqual(['POST', '/api/venue-open-slots']);
    expect(apiRequest.mock.calls[0][2]).toMatchObject({ startTime: '17:30', endTime: '18:30' });
  });

  it('lets the venue change the time instead', async () => {
    renderSchedule();
    await screen.findAllByText('Old slot');

    fireEvent.click(screen.getByTestId('schedule-open-slot'));
    setValue('slot-title', 'Second slot');
    setValue('slot-from', '18:00');
    setValue('slot-to', '20:00');
    fireEvent.click(screen.getByTestId('slot-ticket-free'));
    fireEvent.click(screen.getByTestId('slot-open'));
    fireEvent.click(await screen.findByTestId('slot-overlap-change'));

    expect(screen.queryByTestId('slot-overlap')).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId('slot-from'));
    expect(apiRequest).not.toHaveBeenCalled();

    // A different time is saved straight away, as its own slot.
    setValue('slot-from', '19:00');
    setValue('slot-to', '20:00');
    fireEvent.click(screen.getByTestId('slot-open'));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(1));
    expect(apiRequest.mock.calls[0].slice(0, 2)).toEqual(['POST', '/api/venue-open-slots']);
  });

  it('forgets a tapped slot when the venue presses Open a slot at the top', async () => {
    renderSchedule();
    await screen.findAllByText('Old slot');
    tapBlock('Old slot');
    fireEvent.click(screen.getByTestId('schedule-open-slot'));
    setValue('slot-title', 'Another one');
    fireEvent.click(screen.getByTestId('slot-ticket-free'));
    fireEvent.click(screen.getByTestId('slot-open'));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(1));
    expect(apiRequest.mock.calls[0].slice(0, 2)).toEqual(['POST', '/api/venue-open-slots']);
  });

  it('shows two slots at the same time side by side, not one over the other', async () => {
    renderSchedule([lunch, { ...lunch, id: 'twin', title: 'Twin slot' }]);
    await screen.findAllByText('Twin slot');
    const blocks = screen.getAllByTestId('schedule-block');
    expect(blocks).toHaveLength(2);
    expect(blocks[0].style.left).not.toBe(blocks[1].style.left);
    expect(blocks[0].style.width).toContain('50%');
  });

  it('sends the line, the ticket type, the bookable times and the add-ons', async () => {
    renderSchedule([]);
    await screen.findByTestId('slot-addon-coffee');

    fireEvent.click(screen.getByTestId('schedule-open-slot'));
    setValue('slot-title', 'Hyrox open gym');
    setValue('slot-description', 'Train the Hyrox stations');
    setValue('slot-from', '17:00');
    setValue('slot-to', '22:00');
    fireEvent.click(screen.getByTestId('slot-length-60'));
    expect(screen.getByTestId('slot-times-preview').textContent).toContain('5 times');
    fireEvent.click(screen.getByTestId('slot-ticket-free'));
    fireEvent.click(screen.getByTestId('slot-addon-coffee'));
    fireEvent.click(screen.getByTestId('slot-open'));

    await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(1));
    expect(apiRequest.mock.calls[0][2]).toMatchObject({
      description: 'Train the Hyrox stations',
      slotMinutes: 60,
      ticketType: 'free',
      addonIds: ['coffee'],
    });
  });

  it('asks for a price on a paid slot before anything is saved', async () => {
    renderSchedule([]);
    await screen.findByTestId('slot-open');
    setValue('slot-title', 'Paid class');
    fireEvent.click(screen.getByTestId('slot-open'));
    expect(await screen.findByText('Add a price, or pick Free')).toBeTruthy();
    expect(apiRequest).not.toHaveBeenCalled();
  });
});
