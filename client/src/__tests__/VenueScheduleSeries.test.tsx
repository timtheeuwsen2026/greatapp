import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { GREAT_ABOVE_WALK_IN, addDays, formatSlotDay, localToday, weekStart, weekdayOf } from '@shared/venueOpenSlots';

// Point 122 (Reboot Bruc): the slot form's new fields, a weekly series with
// no end date, and Edit this date in the Schedule.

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
// Tomorrow, so the class has not started whenever the test runs.
const first = addDays(today, 1);

const series = {
  id: 's1',
  venueId: 'v1',
  title: 'Hyrox class',
  weekdays: [weekdayOf(first)],
  startTime: '18:00',
  endTime: '19:00',
  spots: 9,
  pricePerPerson: '20.00',
  walkInPrice: '25.00',
  currency: 'EUR',
  openTo: ['bookings'],
  startsOn: first,
  repeatWeeks: 1,
  repeatForever: true,
  status: 'published',
  kind: 'slot',
  priceUnit: 'person',
  ticketType: 'paid',
  refundPolicy: 'non_refundable',
  bookingCutoffHours: 2,
  confirmedAt: new Date().toISOString(),
  dateExceptions: [
    { day: addDays(first, 7), status: 'changed', startTime: '19:00', endTime: '20:00' },
    { day: addDays(first, 14), status: 'cancelled' },
  ],
  booked: {},
};

function renderSchedule(slots: any[], more: Record<string, unknown> = {}) {
  const data: Record<string, unknown> = { '/api/venue-open-slots/mine': slots, '/api/venue/sales': [] };
  // `more` is read at each fetch, so a test can change an answer on the way.
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, queryFn: async ({ queryKey }) => more[String(queryKey[0])] ?? data[String(queryKey[0])] ?? [] } },
  });
  return render(
    <QueryClientProvider client={client}>
      <VenueSchedule venues={[{ id: 'v1', name: 'Reboot Bruc', approved: true, coverImageUrl: null, houseRules: 'No shoes on the mats.' }]} />
    </QueryClientProvider>,
  );
}

function setValue(testId: string, value: string) {
  fireEvent.change(screen.getByTestId(testId), { target: { value } });
}

/** Shows the planner week of a day. */
function goToWeekOf(day: string) {
  const weeks = Math.round((Date.parse(weekStart(day)) - Date.parse(weekStart(today))) / (7 * 24 * 3600 * 1000));
  for (let index = 0; index < weeks; index += 1) fireEvent.click(screen.getByLabelText('Next week'));
}

function tap(element: HTMLElement) {
  fireEvent.pointerDown(element, { button: 0, pointerType: 'touch', clientX: 10, clientY: 10 });
  fireEvent.pointerUp(element, { button: 0, pointerType: 'touch', clientX: 10, clientY: 10 });
}

describe('Schedule: paid venue slots (point 122)', () => {
  beforeEach(() => {
    apiRequest.mockReset();
    apiRequest.mockResolvedValue({ json: async () => ({ id: 'new-slot', status: 'changed' }) });
  });

  it('leaves the new fields empty with grey examples, and sends them when filled in', async () => {
    renderSchedule([]);
    await screen.findByTestId('slot-open');
    expect((screen.getByTestId('slot-walk-in') as HTMLInputElement).value).toBe('');
    expect((screen.getByTestId('slot-walk-in') as HTMLInputElement).placeholder).toBe('e.g. 25.00');
    // The venue's own house rules are the example.
    expect((screen.getByTestId('slot-house-rules') as HTMLTextAreaElement).placeholder).toBe('No shoes on the mats.');
    expect((screen.getByTestId('slot-cutoff') as HTMLInputElement).value).toBe('');
    expect(screen.getByTestId('slot-refund-non_refundable').getAttribute('aria-checked')).toBe('true');

    setValue('slot-title', 'Hyrox class');
    setValue('slot-price', '20');
    setValue('slot-walk-in', '25');
    fireEvent.click(screen.getByTestId('slot-refund-flexible'));
    expect((screen.getByTestId('slot-refund-hours') as HTMLInputElement).value).toBe('24');
    setValue('slot-refund-hours', '12');
    setValue('slot-house-rules', 'Arrive 10 minutes early.');
    setValue('slot-cutoff', '2');
    setValue('slot-repeat', 'forever');
    expect(screen.getByTestId('slot-preview-walk-in').textContent).toBe('€25');
    expect(screen.getByTestId('slot-preview-cutoff').textContent).toBe('Bookings close 2 hours before the start');
    fireEvent.click(screen.getByTestId('slot-open'));

    await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(1));
    expect(apiRequest.mock.calls[0].slice(0, 2)).toEqual(['POST', '/api/venue-open-slots']);
    expect(apiRequest.mock.calls[0][2]).toMatchObject({
      pricePerPerson: '20',
      walkInPrice: '25',
      refundPolicy: 'flexible',
      refundHours: '12',
      houseRules: 'Arrive 10 minutes early.',
      bookingCutoffHours: '2',
      repeatForever: true,
    });
  });

  it('refuses a Great price above the walk-in price before saving', async () => {
    renderSchedule([]);
    await screen.findByTestId('slot-open');
    setValue('slot-title', 'Hyrox class');
    setValue('slot-price', '30');
    setValue('slot-walk-in', '25');
    fireEvent.click(screen.getByTestId('slot-open'));
    expect(await screen.findByText(GREAT_ABOVE_WALK_IN)).toBeTruthy();
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('hides walk-in price and refund policy for a free slot', async () => {
    renderSchedule([]);
    await screen.findByTestId('slot-open');
    fireEvent.click(screen.getByTestId('slot-ticket-free'));
    expect(screen.queryByTestId('slot-walk-in')).toBeNull();
    expect(screen.queryByTestId('slot-refund-flexible')).toBeNull();
    expect(screen.getByTestId('slot-house-rules')).toBeTruthy();
  });

  it('shows a changed date at its own time and a cancelled date as Cancelled', async () => {
    renderSchedule([series]);
    await screen.findAllByText('Hyrox class');
    goToWeekOf(addDays(first, 7));
    const changed = screen.getAllByTestId('schedule-block').find((block) => block.getAttribute('data-date-status') === 'changed')!;
    expect(changed.textContent).toContain('19:00');
    expect(changed.textContent).toContain('this date');
    fireEvent.click(screen.getByLabelText('Next week'));
    const cancelled = screen.getAllByTestId('schedule-block').find((block) => block.getAttribute('data-date-status') === 'cancelled')!;
    expect(cancelled.textContent).toContain('Cancelled');
  });

  it('shows one panel per date: the date and who is booked once, then Edit this date and Cancel this date', async () => {
    const dateInfo = {
      slotId: 's1', day: first, when: 'the date', status: 'open', cancelledAt: null, reason: null, past: false, started: false,
      booked: 2, people: [{ name: 'Koper One', people: 2, startTime: '18:00', paid: true, amountLabel: '€40.00' }],
    };
    renderSchedule([{ ...series, booked: { [`${first}|18:00`]: 2 } }], { [`/api/venue-open-slots/s1/dates/${first}`]: dateInfo });
    await screen.findAllByText('Hyrox class');
    goToWeekOf(first);
    tap(screen.getAllByTestId('schedule-block')[0]);

    const panels = screen.getAllByTestId('slot-date-actions');
    expect(panels).toHaveLength(1);
    // One heading line says the date and the people booked; the actions come after it.
    expect(screen.getAllByTestId('slot-date-booked').map((node) => node.textContent)).toEqual(['· 2 booked']);
    const buttons = await screen.findByTestId('slot-date-buttons');
    expect(buttons.contains(screen.getByTestId('slot-date-edit'))).toBe(true);
    expect(buttons.contains(await screen.findByTestId('slot-date-cancel'))).toBe(true);
    expect(panels[0].contains(screen.getByTestId('slot-date-people'))).toBe(true);
    expect(panels[0].textContent).not.toContain('This date:');
  });

  it('says that people who cancelled without a refund get their money back when the date is cancelled', async () => {
    const dateInfo = {
      slotId: 's1', day: first, when: 'the date', status: 'open', cancelledAt: null, reason: null, past: false, started: false,
      booked: 1, people: [{ name: 'Koper One', people: 1, startTime: '18:00', paid: true, amountLabel: '€20.00' }],
      kept: [{ name: 'Koper Two', people: 1, startTime: '18:00', paid: true, amountLabel: '€20.00' }],
    };
    renderSchedule([series], { [`/api/venue-open-slots/s1/dates/${first}`]: dateInfo });
    await screen.findAllByText('Hyrox class');
    goToWeekOf(first);
    tap(screen.getAllByTestId('schedule-block')[0]);
    expect((await screen.findByTestId('slot-date-kept')).textContent).toContain('Koper Two · cancelled without a refund, €20.00 kept');
    fireEvent.click(screen.getByTestId('slot-date-cancel'));
    expect((await screen.findByTestId('text-cancel-slot-date')).textContent)
      .toContain('1 person who cancelled earlier without a refund gets their money back too.');
  });

  it('does not offer Cancel this date once the class has begun', async () => {
    const dateInfo = {
      slotId: 's1', day: first, when: 'the date', status: 'open', cancelledAt: null, reason: null, past: false, started: true,
      booked: 1, people: [{ name: 'Koper One', people: 1, startTime: '18:00', paid: true, amountLabel: '€20.00' }],
    };
    renderSchedule([series], { [`/api/venue-open-slots/s1/dates/${first}`]: dateInfo });
    await screen.findAllByText('Hyrox class');
    goToWeekOf(first);
    tap(screen.getAllByTestId('schedule-block')[0]);
    // The date's answer has arrived (its people show), and there is no Cancel.
    await screen.findByTestId('slot-date-people');
    expect(screen.queryByTestId('slot-date-cancel')).toBeNull();
  });

  it('edits one date only, from the block the venue tapped', async () => {
    renderSchedule([series]);
    await screen.findAllByText('Hyrox class');
    goToWeekOf(first);
    tap(screen.getAllByTestId('schedule-block')[0]);

    expect(screen.getByTestId('slot-date-actions').textContent).toContain('As the weekly series');
    fireEvent.click(screen.getByTestId('slot-date-edit'));
    setValue('slot-date-from', '19:00');
    setValue('slot-date-to', '20:00');
    fireEvent.click(screen.getByTestId('slot-date-save'));

    await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(1));
    expect(apiRequest.mock.calls[0].slice(0, 2)).toEqual(['PUT', `/api/venue-open-slots/s1/dates/${first}`]);
    expect(apiRequest.mock.calls[0][2]).toMatchObject({ startTime: '19:00', endTime: '20:00', spots: '9', pricePerPerson: '20' });
  });

  it('lists the next date as next week once today\'s class has begun', async () => {
    // Monday 21 Dec 2026, 13:00 on the reader's clock; the lunch is Mondays at 12:00.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-21T13:00:00+01:00')); // 13:00 in Barcelona
    try {
      const lunch = { ...series, id: 'lunch', title: 'Lunch table', weekdays: ['mon'], startTime: '12:00', endTime: '13:00', startsOn: '2026-12-07', dateExceptions: [] };
      renderSchedule([lunch]);
      await screen.findAllByText('Lunch table');
      fireEvent.click(screen.getByTestId('schedule-view-list'));
      const row = await screen.findByTestId('schedule-row');
      expect(row.textContent).toContain('next Mon 28 Dec 12:00');
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows an organiser\'s event at its own start and end, not its stored midday date', async () => {
    const day = addDays(first, 1);
    const deltaman = {
      experienceId: 'ev-1', slugOrId: 'deltaman', title: 'Deltaman Sunday run', venueName: 'Reboot Bruc',
      startDate: `${day}T12:00:00.000Z`, timing: 'upcoming', when: '', currency: 'eur', capacity: 20,
      booked: 3, reserved: 0, expected: 3, checkedIn: 0, addons: [], addonEarned: 0,
      at: { day, start: '09:30', end: '11:30' },
    };
    renderSchedule([], { '/api/venue/sales': [deltaman] });
    goToWeekOf(day);
    const block = await screen.findByTestId('schedule-event-block');
    expect(block.textContent).toContain('09:30 to 11:30');
    fireEvent.click(screen.getByTestId('schedule-view-list'));
    expect((await screen.findByTestId('schedule-event-row')).textContent).toContain(`${formatSlotDay(day)} 09:30 to 11:30`);
  });

  it('opens the date a link asks for, with Cancel this date (a bell notice about a closed day)', async () => {
    const day = addDays(first, 14 + 7);
    const dateInfo = {
      slotId: 's1', day, when: 'the linked date', status: 'open', cancelledAt: null, reason: null, past: false, started: false,
      booked: 1, people: [{ name: 'Koper One', people: 1, startTime: '18:00', paid: true, amountLabel: '€20.00' }],
    };
    window.history.pushState({}, '', `/venue-dashboard?tab=schedule&slot=s1&day=${day}`);
    try {
      renderSchedule([series], { [`/api/venue-open-slots/s1/dates/${day}`]: dateInfo });
      const panel = await screen.findByTestId('slot-date-actions');
      expect(panel.textContent).toContain(formatSlotDay(day));
      expect(await screen.findByTestId('slot-date-cancel')).toBeTruthy();
      // Its week shows.
      expect(screen.getByTestId(`schedule-day-${day}`)).toBeTruthy();
    } finally {
      window.history.pushState({}, '', '/');
    }
  });

  it('shows the new time in the date\'s guests and cancel dialog right after Edit this date', async () => {
    const person = { name: 'Koper One', people: 1, paid: true, amountLabel: '€20.00' };
    const dateInfo = (at: string) => ({
      slotId: 's1', day: first, when: `the date at ${at}`, status: 'open', cancelledAt: null, reason: null, past: false, started: false,
      booked: 1, people: [{ ...person, startTime: at }],
    });
    const answers: Record<string, unknown> = { [`/api/venue-open-slots/s1/dates/${first}`]: dateInfo('18:00') };
    renderSchedule([series], answers);
    await screen.findAllByText('Hyrox class');
    goToWeekOf(first);
    tap(screen.getAllByTestId('schedule-block')[0]);
    expect((await screen.findByTestId('slot-date-people')).textContent).toContain('18:00 · Koper One');

    // The server now answers with the date at its new time.
    answers[`/api/venue-open-slots/s1/dates/${first}`] = dateInfo('19:00');
    fireEvent.click(screen.getByTestId('slot-date-edit'));
    setValue('slot-date-from', '19:00');
    setValue('slot-date-to', '20:00');
    fireEvent.click(screen.getByTestId('slot-date-save'));

    await waitFor(() => expect(screen.getByTestId('slot-date-people').textContent).toContain('19:00 · Koper One'));
    fireEvent.click(screen.getByTestId('slot-date-cancel'));
    expect((await screen.findByTestId('dialog-cancel-slot-date')).textContent).toContain('the date at 19:00');
  });
});
