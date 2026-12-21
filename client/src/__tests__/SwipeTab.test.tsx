import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import fs from 'fs';
import path from 'path';
import { formatSlotDay, weekdayOf } from '@shared/venueOpenSlots';

// Tim, 11 Dec (boards T1, T2, SW1, SW1b, SW3b): Swipe is the first tab, a full
// screen of cards with the ask bar and a microphone. Since 14 Dec it lives at
// /swipe; the homepage at "/" sends its asks here as /swipe?q=... Event cards say Free,
// Paid or Pay what you want, never the amount; ideas show no price. A venue
// slot is one card per series with its dates and its amount, the walk-in price
// crossed out and a line on the house rules (points 121, 122); card types are
// mixed. Swipe right saves an event or a slot and says I'm in to an idea. Tap
// a slot for its detail, where the day is picked and Book opens the venue's
// Book a spot sheet on it.

const navigate = vi.fn();
const toast = vi.fn();
const apiRequest = vi.fn();
const invalidateQueries = vi.fn();

let search = '';
vi.mock('wouter', () => ({
  useLocation: () => ['/swipe', navigate],
  useSearch: () => search,
  Link: ({ children, href, ...rest }: any) => <a href={href} {...rest}>{children}</a>,
}));
vi.mock('@/components/navigation', () => ({ default: () => <nav /> }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'u1' }, isAuthenticated: true, isLoading: false }) }));
vi.mock('@/hooks/useCity', () => ({ useCity: () => ({ city: 'Barcelona', setCity: vi.fn() }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('@/lib/queryClient', () => ({
  apiRequest: (...args: unknown[]) => apiRequest(...args),
  queryClient: { invalidateQueries: (...args: unknown[]) => invalidateQueries(...args) },
}));
vi.mock('@/components/profiles/SlotBookSheet', () => ({
  SlotBookSheet: (props: any) => (props.open ? (
    <div data-testid="slot-book-sheet" data-key={props.initialKey} data-owner={props.venue.createdBy} />
  ) : null),
}));

import SwipePage from '../pages/swipe';
import { PARTICIPANT_TABS } from '@/lib/participantTabs';

function localDay(offset: number): string {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

const tomorrow = localDay(1);
const nextWeek = localDay(8);

const event = (id: string, title: string, offset: number, extra: Record<string, unknown> = {}) => ({
  id,
  slug: `${id}-slug`,
  title,
  city: 'Barcelona',
  location: 'Gracia, Barcelona',
  status: 'published',
  activity: 'running',
  category: 'move',
  startDate: localDay(offset),
  endDate: localDay(offset),
  startTime: '20:00',
  ticketSkus: [{ id: 'std', pricingMode: 'fixed', pricePerPerson: 18 }],
  price: '18',
  currentParticipants: 1,
  maxParticipants: 5,
  ...extra,
});

const gym = {
  id: 'gym',
  venueId: 'huella',
  title: 'Meet & Open Gym Session',
  weekdays: [weekdayOf(tomorrow)],
  startTime: '10:00',
  endTime: '13:00',
  slotMinutes: 60,
  spots: 10,
  pricePerPerson: '10.00',
  currency: 'EUR',
  priceUnit: 'hour',
  ticketType: 'paid',
  openTo: ['bookings'],
  startsOn: tomorrow,
  repeatWeeks: 4,
  status: 'published',
  venueName: 'La Huella',
  venueSlug: 'la-huella',
  venueCity: 'Barcelona',
  venueCover: null,
  addons: [{ id: 'coffee', name: 'Coffee', price: 3 }],
  minPeople: 4,
  minScope: 'time',
  booked: { [`${tomorrow}|10:00`]: 2 },
};

const idea = {
  id: 'i1',
  title: 'Sunset swim',
  city: 'Barcelona',
  activity: 'swimming',
  category: 'outdoors',
  estimatedStart: null,
  dateOptions: [],
  joinCount: 3,
  groupSizeMax: 8,
  joinedByMe: false,
  mine: false,
  posterFirstName: 'Anna',
  description: null,
};

let data: Record<string, unknown>;

function renderSwipe() {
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
  return render(<QueryClientProvider client={client}><SwipePage /></QueryClientProvider>);
}

/** Skips cards until the one with this test id is on top. */
async function skipTo(testId: string) {
  for (let i = 0; i < 6; i += 1) {
    const top = screen.getAllByTestId(/^deck-card-/)[0];
    if (within(top).queryByTestId(testId)) return top;
    fireEvent.click(screen.getByTestId('deck-skip'));
    await new Promise((resolve) => setTimeout(resolve, 220));
  }
  throw new Error(`No ${testId} in the stack`);
}

describe('Swipe tab', () => {
  beforeEach(() => {
    search = '';
    navigate.mockReset();
    toast.mockReset();
    apiRequest.mockReset();
    invalidateQueries.mockReset();
    data = {
      '/api/experiences?includeParticipants=true': [
        event('e1', 'Sauna at Yskamer', 2),
        event('e2', 'Free run', 3, { ticketSkus: [{ id: 'rsvp', pricingMode: 'free_rsvp', pricePerPerson: 0 }] }),
        event('ams', 'Amsterdam canal walk', 2, { city: 'Amsterdam', location: 'Amsterdam' }),
      ],
      '/api/ideas/open?city=Barcelona': [idea],
      '/api/venue-open-slots': [gym],
      '/api/saved-events': [],
      '/api/saved-slots': [],
      '/api/bookings/my-bookings': [],
      '/api/v/la-huella': { id: 'huella', name: 'La Huella', createdBy: 'rosa' },
    };
  });

  afterEach(() => {
    delete (window as any).webkitSpeechRecognition;
  });

  it('stacks the city\'s events, ideas and open slots, soonest first and mixed, with the ask bar on top', async () => {
    renderSwipe();
    const top = await screen.findByTestId(/^deck-card-slot:gym\|/);
    // The slot is tomorrow, the events later; Amsterdam is not in Barcelona.
    expect(within(top).getByTestId('slot-card')).toBeTruthy();
    expect(screen.getByTestId('swipe-ask-input').getAttribute('placeholder')).toBe('What do you feel like doing?');
    // One card for the weekly slot (point 121), two events and the idea.
    expect(screen.getByTestId('event-deck').textContent).toMatch(/1 of 4/);
    // Mixed (point 121): the idea comes between the two events.
    expect(within(await skipTo('event-card')).getByText('Sauna at Yskamer')).toBeTruthy();
    fireEvent.click(screen.getByTestId('deck-skip'));
    await new Promise((resolve) => setTimeout(resolve, 220));
    expect(within(screen.getAllByTestId(/^deck-card-/)[0]).getByTestId('idea-card')).toBeTruthy();
  });

  it('says the own time of a date the venue moved on the slot card (122.2)', async () => {
    data['/api/venue-open-slots'] = [{
      ...gym,
      dateExceptions: [{ day: localDay(8), status: 'changed', startTime: '11:00', endTime: '14:00' }],
    }];
    renderSwipe();
    const when = within(await screen.findByTestId(/^deck-card-slot:gym\|/)).getByTestId('card-when').textContent;
    expect(when).toContain(`${formatSlotDay(localDay(8))} (11:00 to 14:00)`);
    expect(when).toContain('10:00 to 13:00');
  });

  it('shows the ticket type on events and the amount on a venue slot; an idea shows no price', async () => {
    renderSwipe();
    const slotCard = within(await screen.findByTestId(/^deck-card-slot:gym\|/));
    // Point 122: a venue slot shows its amount, not the word Paid.
    expect(slotCard.queryByTestId('card-ticket-type')).toBeNull();
    expect(slotCard.getByTestId('card-price').textContent).toBe('€10 per hour');
    expect(slotCard.getByTestId('card-count').textContent).toBe('2 of 4 needed · 10 spots');
    expect(slotCard.getByTestId('card-when').textContent).toContain('10:00 to 13:00');
    expect(slotCard.getByText('Pick your day next')).toBeTruthy();

    const sauna = within(await skipTo('event-card'));
    expect(sauna.getByTestId('card-ticket-type').textContent).toBe('Paid');
    expect(sauna.getByText('Event · On Great')).toBeTruthy();
    expect(sauna.getByTestId('event-card').textContent).not.toContain('€');

    const ideaCard = within(await skipTo('idea-card'));
    expect(ideaCard.queryByTestId('card-ticket-type')).toBeNull();
    expect(ideaCard.getByTestId('idea-card').textContent).not.toMatch(/Free|€/);
    expect(ideaCard.getByText('Idea · From Anna')).toBeTruthy();

    const free = within(await skipTo('event-card'));
    expect(free.getByTestId('card-ticket-type').textContent).toBe('Free');
  });

  it('shows one card per slot series: its dates, the great price with the walk-in price crossed out, and the house rules', async () => {
    data['/api/venue-open-slots'] = [{
      ...gym,
      id: 'hiit',
      venueId: 'reboot',
      title: 'Morning HIIT',
      venueName: 'Reboot Bruc',
      venueSlug: 'reboot-bruc',
      startTime: '18:00',
      endTime: '19:00',
      slotMinutes: null,
      spots: 9,
      pricePerPerson: '20.00',
      priceUnit: 'person',
      minPeople: null,
      booked: {},
      walkInPrice: '25.00',
      houseRules: null,
      venueHouseRules: 'Arrive 10 minutes early. Late arrivals cannot join the class.',
    }];
    renderSwipe();
    const card = within(await screen.findByTestId(`deck-card-slot:hiit|${tomorrow}`));
    expect(screen.getAllByTestId(/^deck-card-slot:hiit/)).toHaveLength(1);
    // Its next dates on the card (point 121).
    expect(card.getByTestId('card-when').textContent).toContain(`${formatSlotDay(tomorrow).split(' ').slice(0, 2).join(' ')}`);
    expect(card.getByTestId('card-when').textContent).toContain('18:00 to 19:00');
    expect(card.getByTestId('card-when').textContent!.split(',').length).toBeGreaterThanOrEqual(3);
    // €20 with €25 crossed out (122.1).
    expect(card.getByTestId('card-price-amount').textContent).toBe('€20 per person');
    expect(card.getByTestId('card-price-walk-in').textContent).toBe('€25');
    expect(card.getByTestId('card-price-walk-in').tagName).toBe('S');
    expect(card.getByTestId('card-price-discount').textContent).toBe('−20%');
    // The venue's house rules, in one line.
    expect(card.getByTestId('card-rules').textContent).toBe('House rules: Arrive 10 minutes early…');
  });

  it('says Pay what you want and Free on a slot card', async () => {
    data['/api/venue-open-slots'] = [
      { ...gym, id: 'jam', venueId: 'v1', ticketType: 'pwyw', pricePerPerson: '5.00', walkInPrice: '25', minPeople: null },
      { ...gym, id: 'walk', venueId: 'v2', ticketType: 'free', pricePerPerson: null, minPeople: null },
    ];
    renderSwipe();
    const jam = within(await screen.findByTestId(/^deck-card-slot:jam\|/));
    expect(jam.getByTestId('card-price').textContent).toBe('Pay what you want');
    expect(jam.queryByTestId('card-price-walk-in')).toBeNull();
    const walk = within(await skipTo('slot-card').then(async () => {
      for (let i = 0; i < 6; i += 1) {
        const top = screen.getAllByTestId(/^deck-card-/)[0];
        if (/^deck-card-slot:walk/.test(top.getAttribute('data-testid') || '')) return top;
        fireEvent.click(screen.getByTestId('deck-skip'));
        await new Promise((resolve) => setTimeout(resolve, 220));
      }
      throw new Error('No free slot card');
    }));
    expect(walk.getByTestId('card-price').textContent).toBe('Free');
  });

  it('works without the minimum fields: the slot card says its spots', async () => {
    const { minPeople: _min, minScope: _scope, booked: _booked, ...plain } = gym;
    data['/api/venue-open-slots'] = [plain];
    renderSwipe();
    const slotCard = within(await screen.findByTestId(/^deck-card-slot:gym\|/));
    expect(slotCard.getByTestId('card-count').textContent).toBe('3 times · 30 spots left');
  });

  it('swipe right saves an event to Plan', async () => {
    apiRequest.mockResolvedValue({ json: async () => ({}) });
    renderSwipe();
    await screen.findByTestId(/^deck-card-slot:gym\|/);
    await skipTo('event-card');
    fireEvent.click(screen.getByTestId('deck-save'));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('POST', '/api/saved-events/e1'));
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['/api/saved-events'] });
  });

  it('swipe right saves a slot, and says so politely while saving slots is not there yet', async () => {
    // A second venue's slot, so there is a second slot card.
    data['/api/venue-open-slots'] = [gym, { ...gym, id: 'yoga', venueId: 'yoga-one', title: 'Yoga', weekdays: [weekdayOf(localDay(2))], startsOn: localDay(2) }];
    apiRequest.mockResolvedValueOnce({ json: async () => ({}) });
    renderSwipe();
    await screen.findByTestId(/^deck-card-slot:gym\|/);
    expect(screen.getByTestId('deck-save').textContent).toContain("I'm in");
    fireEvent.click(screen.getByTestId('deck-save'));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('POST', '/api/saved-slots', { slotId: 'gym', day: tomorrow }));
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['/api/saved-slots'] });
    // Not the venue page: a slot is saved, not booked.
    expect(navigate).not.toHaveBeenCalled();

    // Before the endpoint exists the site answers any address with its own page.
    apiRequest.mockResolvedValueOnce({ headers: { get: () => 'text/html; charset=utf-8' }, json: async () => ({}) });
    await new Promise((resolve) => setTimeout(resolve, 220));
    const next = screen.getAllByTestId(/^deck-card-/)[0];
    if (!within(next).queryByTestId('slot-card')) await skipTo('slot-card');
    fireEvent.click(screen.getByTestId('deck-save'));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Saving open slots comes soon' })));
  });

  it('swipe right on an idea says I\'m in', async () => {
    apiRequest.mockResolvedValue({ json: async () => ({}) });
    renderSwipe();
    await screen.findByTestId(/^deck-card-slot:gym\|/);
    await skipTo('idea-card');
    fireEvent.click(screen.getByTestId('deck-save'));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('POST', '/api/ideas/i1/join', { pickedOptionIds: [] }));
  });

  it('tapping a slot opens its detail with the amount, hours, minimum and add-ons; Book opens Book a spot', async () => {
    renderSwipe();
    const top = await screen.findByTestId(/^deck-card-slot:gym\|/);
    fireEvent.keyDown(top, { key: 'Enter' });
    const detail = await screen.findByTestId('slot-detail');
    expect(within(detail).getByTestId('slot-detail-price').textContent).toBe('€10 per hour · pay when the slot goes ahead');
    expect(within(detail).getByTestId('slot-detail-policy').textContent).toBe("Non-refundable: no refund if you cancel or don't show up.");
    expect(within(detail).getByTestId('slot-detail-minimum').textContent).toBe('4 people to go ahead · 2 in so far');
    expect(within(detail).getByTestId('slot-detail-hour-10:00').textContent).toContain('8 spots left');
    expect(within(detail).getByTestId('slot-detail-hour-12:00').textContent).toContain('10 spots left');
    expect(within(detail).getByTestId('slot-detail-addons').textContent).toContain('Coffee · €3');
    expect(within(detail).getByTestId('slot-detail-how').textContent).toContain('Nothing is charged until the minimum is reached.');

    fireEvent.click(within(detail).getByTestId('slot-detail-book'));
    const sheet = await screen.findByTestId('slot-book-sheet');
    expect(sheet.getAttribute('data-key')).toBe(`gym|${tomorrow}`);
    expect(sheet.getAttribute('data-owner')).toBe('rosa');
    expect(navigate).not.toHaveBeenCalled();
  });

  it('the detail picks the day of the series, shows the policy, cut-off, rules and Sold out, and Book opens on that day', async () => {
    data['/api/venue-open-slots'] = [{
      ...gym,
      id: 'hiit',
      venueId: 'reboot',
      title: 'Morning HIIT',
      startTime: '18:00',
      endTime: '19:00',
      slotMinutes: null,
      spots: 9,
      pricePerPerson: '20.00',
      priceUnit: 'person',
      minPeople: null,
      walkInPrice: '25.00',
      refundPolicy: 'non_refundable',
      bookingCutoffHours: 2,
      houseRules: 'Arrive 10 minutes early.\nLate arrivals cannot join the class.',
      // Tomorrow is full.
      booked: { [`${tomorrow}|18:00`]: 9 },
    }];
    renderSwipe();
    const top = await screen.findByTestId(`deck-card-slot:hiit|${tomorrow}`);
    expect(within(top).getByTestId('card-count').textContent).toBe(`Sold out on ${formatSlotDay(tomorrow)} · other dates open`);
    fireEvent.keyDown(top, { key: 'Enter' });
    const detail = within(await screen.findByTestId('slot-detail'));
    // The first date is sold out: Book can't be pressed on it.
    expect(detail.getByTestId(`slot-detail-day-${tomorrow}`).textContent).toContain('Sold out');
    expect(detail.getByTestId('slot-detail-hour-18:00').textContent).toContain('Sold out');
    expect(detail.getByTestId('slot-detail-book').textContent).toBe('Sold out');
    expect((detail.getByTestId('slot-detail-book') as HTMLButtonElement).disabled).toBe(true);
    expect(detail.getByTestId('slot-detail-price-tag-walk-in').textContent).toBe('€25');
    expect(detail.getByTestId('slot-detail-policy').textContent).toBe("Non-refundable: no refund if you cancel or don't show up.");
    expect(detail.getByTestId('slot-detail-cutoff').textContent).toBe('Bookings close 2 hours before the start.');
    expect(detail.getByTestId('slot-detail-rules').textContent).toContain('Late arrivals cannot join the class.');

    // Pick next week: 9 spots left, and Book opens Book a spot on that day.
    fireEvent.click(detail.getByTestId(`slot-detail-day-${nextWeek}`));
    expect(detail.getByTestId('slot-detail-day').textContent).toContain(formatSlotDay(nextWeek));
    expect(detail.getByTestId('slot-detail-hour-18:00').textContent).toContain('9 spots left');
    fireEvent.click(detail.getByTestId('slot-detail-book'));
    const sheet = await screen.findByTestId('slot-book-sheet');
    expect(sheet.getAttribute('data-key')).toBe(`hiit|${nextWeek}`);
  });

  it('the detail shows the own time, spots, price and refund deadline of a date the venue changed (122.2)', async () => {
    const moved = {
      ...gym,
      id: 'yoga',
      title: 'Sunset yoga',
      startTime: '18:00',
      endTime: '19:30',
      slotMinutes: null,
      spots: 10,
      pricePerPerson: '15.00',
      priceUnit: 'person',
      minPeople: null,
      refundPolicy: 'flexible',
      refundHours: 24,
      // Next week's date was moved an hour earlier and costs more; 3 booked it at its own time.
      dateExceptions: [{ day: nextWeek, status: 'changed', startTime: '17:00', endTime: '18:30', pricePerPerson: '25.00' }],
      booked: { [`${nextWeek}|17:00`]: 3 },
    };
    data['/api/venue-open-slots'] = [moved];
    renderSwipe();
    fireEvent.keyDown(await screen.findByTestId(`deck-card-slot:yoga|${tomorrow}`), { key: 'Enter' });
    const detail = within(await screen.findByTestId('slot-detail'));
    expect(detail.getByTestId('slot-detail-day').textContent).toContain('open 18:00 to 19:30');
    expect(detail.getByTestId('slot-detail-price').textContent).toContain('€15');

    fireEvent.click(detail.getByTestId(`slot-detail-day-${nextWeek}`));
    expect(detail.getByTestId('slot-detail-day').textContent).toContain('open 17:00 to 18:30');
    expect(detail.getByTestId('slot-detail-hour-17:00').textContent).toContain('7 spots left');
    expect(detail.queryByTestId('slot-detail-hour-18:00')).toBeNull();
    expect(detail.getByTestId('slot-detail-price').textContent).toContain('€25');
    // 24 hours before its own start, not the series'.
    expect(detail.getByTestId('slot-detail-policy').textContent).toContain(`free cancellation until ${formatSlotDay(localDay(7))}, 17:00.`);
  });

  it('a card whose first date was changed still shows the series on the other dates (122.2)', async () => {
    data['/api/venue-open-slots'] = [{
      ...gym,
      id: 'yoga',
      startTime: '18:00',
      endTime: '19:30',
      slotMinutes: null,
      minPeople: null,
      pricePerPerson: '15.00',
      priceUnit: 'person',
      dateExceptions: [{ day: tomorrow, status: 'changed', startTime: '17:00', endTime: '18:30', pricePerPerson: '25.00' }],
      booked: {},
    }];
    renderSwipe();
    fireEvent.keyDown(await screen.findByTestId(`deck-card-slot:yoga|${tomorrow}`), { key: 'Enter' });
    const detail = within(await screen.findByTestId('slot-detail'));
    expect(detail.getByTestId('slot-detail-day').textContent).toContain('open 17:00 to 18:30');
    expect(detail.getByTestId('slot-detail-price').textContent).toContain('€25');
    fireEvent.click(detail.getByTestId(`slot-detail-day-${nextWeek}`));
    expect(detail.getByTestId('slot-detail-day').textContent).toContain('open 18:00 to 19:30');
    expect(detail.getByTestId('slot-detail-hour-18:00')).toBeTruthy();
    expect(detail.getByTestId('slot-detail-price').textContent).toContain('€15');
  });

  it('the detail says until when a flexible slot can be cancelled for free', async () => {
    data['/api/venue-open-slots'] = [{
      ...gym, id: 'flex', slotMinutes: null, minPeople: null, booked: {}, refundPolicy: 'flexible', refundHours: 1,
    }];
    renderSwipe();
    fireEvent.keyDown(await screen.findByTestId(/^deck-card-slot:flex\|/), { key: 'Enter' });
    const policy = (await screen.findByTestId('slot-detail-policy')).textContent;
    // An hour before tomorrow 10:00.
    expect(policy).toBe(`Flexible: free cancellation until ${formatSlotDay(tomorrow)}, 09:00. After that, no refund, also if you don't show up.`);
  });

  it('the detail says there is no refund any more once the free cancellation time has passed', async () => {
    data['/api/venue-open-slots'] = [{
      ...gym, id: 'flex', slotMinutes: null, minPeople: null, booked: {}, refundPolicy: 'flexible', refundHours: 48,
    }];
    renderSwipe();
    fireEvent.keyDown(await screen.findByTestId(/^deck-card-slot:flex\|/), { key: 'Enter' });
    const policy = (await screen.findByTestId('slot-detail-policy')).textContent;
    // 48 hours before tomorrow 10:00 is yesterday at 10:00: gone.
    expect(policy).toBe(`Free cancellation ended ${formatSlotDay(localDay(-1))}, 10:00: no refund any more if you cancel or don't show up.`);
  });

  it('tapping an event opens the event page', async () => {
    renderSwipe();
    await screen.findByTestId(/^deck-card-slot:gym\|/);
    const card = await skipTo('event-card');
    fireEvent.keyDown(card, { key: 'Enter' });
    expect(navigate).toHaveBeenCalledWith('/e/e1-slug');
  });

  it('typing filters the stack; Enter with no match offers to start an idea with the words', async () => {
    renderSwipe();
    await screen.findByTestId(/^deck-card-slot:gym\|/);
    const input = screen.getByTestId('swipe-ask-input');

    fireEvent.change(input, { target: { value: 'sauna' } });
    expect(screen.getAllByTestId(/^deck-card-/)[0].getAttribute('data-testid')).toBe('deck-card-e1');
    expect(screen.getByTestId('event-deck').textContent).toMatch(/1 of 1/);

    fireEvent.change(input, { target: { value: 'kayak at sunset' } });
    fireEvent.submit(screen.getByTestId('swipe-ask'));
    const offer = await screen.findByTestId('swipe-start-idea');
    expect(screen.getByTestId('swipe-no-match').textContent).toContain('Nothing for "kayak at sunset" yet');
    fireEvent.click(offer);
    expect(navigate).toHaveBeenCalledWith('/create-experience?start=idea&title=kayak%20at%20sunset');
  });

  it('opens with the words asked on the homepage (/swipe?q=...)', async () => {
    search = '?q=kayak%20at%20sunset';
    renderSwipe();
    expect((screen.getByTestId('swipe-ask-input') as HTMLInputElement).value).toBe('kayak at sunset');
    const offer = await screen.findByTestId('swipe-start-idea');
    fireEvent.click(offer);
    expect(navigate).toHaveBeenCalledWith('/create-experience?start=idea&title=kayak%20at%20sunset');
  });

  it('has nothing from the homepage: the ask bar and the cards only', async () => {
    renderSwipe();
    await screen.findByTestId(/^deck-card-slot:gym\|/);
    expect(screen.getByTestId('swipe-ask')).toBeTruthy();
    expect(screen.queryByTestId('home-hero')).toBeNull();
    expect(screen.queryByTestId('home-ask')).toBeNull();
    expect(screen.queryByText(/Join experiences/)).toBeNull();
  });

  it('shows the microphone only where the browser can listen, and fills the ask bar', async () => {
    const first = renderSwipe();
    await screen.findByTestId(/^deck-card-slot:gym\|/);
    expect(screen.queryByTestId('swipe-ask-mic')).toBeNull();
    first.unmount();

    let instance: any;
    (window as any).webkitSpeechRecognition = class {
      lang = '';
      onresult: any;
      onend: any;
      onerror: any;
      constructor() { instance = this; }
      start() {}
      stop() { this.onend?.(); }
      abort() {}
    };
    renderSwipe();
    await screen.findByTestId(/^deck-card-slot:gym\|/);
    fireEvent.click(screen.getByTestId('swipe-ask-mic'));
    instance.onresult({ results: [[{ transcript: 'open gym' }]] });
    await waitFor(() => expect((screen.getByTestId('swipe-ask-input') as HTMLInputElement).value).toBe('open gym'));
    expect(screen.getAllByTestId(/^deck-card-/)[0].getAttribute('data-testid')).toMatch(/^deck-card-slot:gym\|/);
  });
});

describe('participant tabs', () => {
  it('are Swipe, Events, Plan, Groups, Rewards, in the site and in the app\'s tab bar', () => {
    const file = path.resolve(__dirname, '../../public/app-config.json');
    const config = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(config.tabBar.items.map((item: any) => [item.label, item.url])).toEqual(
      PARTICIPANT_TABS.map((tab) => [tab.label, tab.href]),
    );
    // Swipe has its own address; "/" is the homepage, reached through the logo (Tim, 14 Dec).
    expect(config.tabBar.items[0]).toMatchObject({ id: 'swipe', url: '/swipe' });
    expect(config.tabBar.items.some((item: any) => item.url === '/')).toBe(false);
  });
});
