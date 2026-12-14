import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import fs from 'fs';
import path from 'path';
import { weekdayOf } from '@shared/venueOpenSlots';

// Tim, 11 Dec (boards T1, T2, SW1, SW1b, SW3b): Swipe is the first tab, a full
// screen of cards with the ask bar and a microphone. Since 14 Dec it lives at
// /swipe; the homepage at "/" sends its asks here as /swipe?q=... Cards say Free, Paid or
// Pay what you want, never the amount; ideas show no price. Swipe right saves
// an event or a slot and says I'm in to an idea. Tap a slot for its detail,
// where Book opens the venue's Book a spot sheet.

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

  it('stacks the city\'s events, ideas and open slots, soonest first, with the ask bar on top', async () => {
    renderSwipe();
    const top = await screen.findByTestId(/^deck-card-slot:gym\|/);
    // The slot is tomorrow, the events later; Amsterdam is not in Barcelona.
    expect(within(top).getByTestId('slot-card')).toBeTruthy();
    expect(screen.getByTestId('swipe-ask-input').getAttribute('placeholder')).toBe('What do you feel like doing?');
    expect(screen.getByTestId('event-deck').textContent).toMatch(/1 of 5/);
  });

  it('shows the ticket type and never the amount; an idea shows no price', async () => {
    renderSwipe();
    const slotCard = within(await screen.findByTestId(/^deck-card-slot:gym\|/));
    expect(slotCard.getByTestId('card-ticket-type').textContent).toBe('Paid');
    expect(slotCard.getByTestId('card-count').textContent).toBe('2 of 4 needed · 10 spots');
    expect(slotCard.getByTestId('card-when').textContent).toContain('10:00 to 13:00');
    expect(slotCard.getByText('Pick your hour next')).toBeTruthy();
    expect(screen.getByTestId('event-deck').textContent).not.toContain('€');

    const sauna = within(await skipTo('event-card'));
    expect(sauna.getByTestId('card-ticket-type').textContent).toBe('Paid');
    expect(sauna.getByText('Event · On Great')).toBeTruthy();
    expect(screen.getByTestId('event-deck').textContent).not.toContain('€');

    const free = within(await skipTo('event-card').then(async (card) => {
      fireEvent.click(screen.getByTestId('deck-skip'));
      await new Promise((resolve) => setTimeout(resolve, 220));
      return screen.getAllByTestId(/^deck-card-/)[0];
    }));
    expect(free.getByTestId('card-ticket-type').textContent).toBe('Free');

    const ideaCard = within(await skipTo('idea-card'));
    expect(ideaCard.queryByTestId('card-ticket-type')).toBeNull();
    expect(ideaCard.getByTestId('idea-card').textContent).not.toMatch(/Free|€/);
    expect(ideaCard.getByText('Idea · From Anna')).toBeTruthy();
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
