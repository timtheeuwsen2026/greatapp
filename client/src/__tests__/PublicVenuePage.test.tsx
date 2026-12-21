import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import PublicVenuePage from '../pages/public-venue-page';
import { formatSlotDay } from '@shared/venueOpenSlots';
import { storeAppMode } from '@/lib/appMode';

// Mock wouter
vi.mock('wouter', () => ({
  useParams: () => ({ slug: 'test-venue-slug' }),
  useLocation: () => ['/', vi.fn()],
  Link: ({ children, href }: any) => <a href={href}>{children}</a>,
}));

vi.mock('@/components/navigation', () => ({ default: () => <nav /> }));
const auth = vi.hoisted(() => ({ current: { user: null as any, isAuthenticated: false, isLoading: false } }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => auth.current }));
vi.mock('@/components/ReviewSummary', () => ({ ReviewSummary: () => null }));

// Mock fetch
global.fetch = vi.fn();

const mockVenue = {
  id: 'venue-1',
  name: 'Paradise Retreat Center',
  city: 'Bali',
  description: 'A beautiful retreat center in Bali with ocean views',
  capacity: 30,
  location: '123 Beach Road, Bali, Indonesia',
  slug: 'test-venue-slug',
  status: 'approved',
  approved: true,
  amenities: ['WiFi', 'Pool', 'Yoga Studio'],
  coverImageUrl: 'https://example.com/cover.jpg',
  galleryImages: [],
  website: 'https://paradise-retreat.com',
  instagram: '@paradiseretreat',
  createdBy: 'user-1',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

const mockExperiences = [
  {
    id: 'exp-1',
    title: 'Yoga & Meditation Retreat',
    startDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(), // 30 days from now
    endDate: new Date(Date.now() + 37 * 24 * 60 * 60 * 1000).toISOString(),
    slug: 'yoga-meditation-retreat',
  },
  {
    id: 'exp-2',
    title: 'Wellness Workshop',
    startDate: new Date(Date.now() + 60 * 24 * 60 * 60 * 1000).toISOString(), // 60 days from now
    endDate: new Date(Date.now() + 63 * 24 * 60 * 60 * 1000).toISOString(),
    slug: 'wellness-workshop',
  },
];

describe('PublicVenuePage', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
          queryFn: async ({ queryKey }) => {
            // String parts are the path, as in the app's own query function.
            const url = queryKey.filter((part) => typeof part === 'string').join('/');
            const response = await fetch(url);
            if (!response.ok) {
              throw new Error('Network response was not ok');
            }
            return response.json();
          },
        },
      },
    });
    vi.clearAllMocks();
  });

  const renderComponent = () => {
    return render(
      <QueryClientProvider client={queryClient}>
        <PublicVenuePage />
      </QueryClientProvider>
    );
  };

  it('should load and display venue information', async () => {
    (global.fetch as any).mockImplementation((url: string) => {
      if (url.includes('/api/v/test-venue-slug')) {
        return Promise.resolve({
          ok: true,
          json: async () => mockVenue,
          status: 200,
        });
      }
      if (url.includes('/api/venues/venue-1/experiences')) {
        return Promise.resolve({
          ok: true,
          json: async () => mockExperiences,
          status: 200,
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => [],
        status: 200,
      });
    });

    renderComponent();

    await waitFor(() => {
      expect(screen.getByTestId('text-venue-name')).toHaveTextContent('Paradise Retreat Center');
    });

    expect(screen.getByText(/A beautiful retreat center in Bali/)).toBeInTheDocument();
  });

  it('should display amenities when available', async () => {
    (global.fetch as any).mockImplementation((url: string) => {
      if (url.includes('/api/v/test-venue-slug')) {
        return Promise.resolve({
          ok: true,
          json: async () => mockVenue,
          status: 200,
        });
      }
      if (url.includes('/api/venues/venue-1/experiences')) {
        return Promise.resolve({
          ok: true,
          json: async () => [],
          status: 200,
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => [],
        status: 200,
      });
    });

    renderComponent();

    await waitFor(() => {
      expect(screen.getByTestId('text-venue-name')).toHaveTextContent('Paradise Retreat Center');
    });

    expect(screen.getByText('WiFi')).toBeInTheDocument();
    expect(screen.getByText('Pool')).toBeInTheDocument();
    expect(screen.getByText('Yoga Studio')).toBeInTheDocument();
  });

  it('should display upcoming events at the venue', async () => {
    (global.fetch as any).mockImplementation((url: string) => {
      if (url.includes('/api/v/test-venue-slug')) {
        return Promise.resolve({
          ok: true,
          json: async () => mockVenue,
          status: 200,
        });
      }
      if (url.includes('/api/venues/venue-1/experiences')) {
        return Promise.resolve({
          ok: true,
          json: async () => mockExperiences,
          status: 200,
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => [],
        status: 200,
      });
    });

    renderComponent();

    await waitFor(() => {
      expect(screen.getByTestId('text-venue-name')).toHaveTextContent('Paradise Retreat Center');
    });

    // Check for upcoming events section
    await waitFor(() => {
      expect(screen.getByText(/Next events here/i)).toBeInTheDocument();
    });
    expect(screen.getByText('Yoga & Meditation Retreat')).toBeInTheDocument();
    expect(screen.getByText('Wellness Workshop')).toBeInTheDocument();
  });

  it('should show 404 message when venue is not found', async () => {
    (global.fetch as any).mockImplementation(() => {
      return Promise.reject(new Error('Venue not found'));
    });

    renderComponent();

    await waitFor(() => {
      expect(screen.getByTestId('text-error-title')).toHaveTextContent('Venue not found');
    });
  });

  it('should show loading state initially', () => {
    (global.fetch as any).mockImplementation(() => {
      return new Promise(() => {}); // Never resolves to keep loading state
    });

    renderComponent();

    // Check for loading state by test ID
    expect(screen.getByTestId('loading-venue-page')).toBeInTheDocument();
    expect(screen.getByTestId('skeleton-hero')).toBeInTheDocument();
  });

  it('should display contact links when available', async () => {
    (global.fetch as any).mockImplementation((url: string) => {
      if (url.includes('/api/v/test-venue-slug')) {
        return Promise.resolve({
          ok: true,
          json: async () => mockVenue,
          status: 200,
        });
      }
      if (url.includes('/api/venues/venue-1/experiences')) {
        return Promise.resolve({
          ok: true,
          json: async () => [],
          status: 200,
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => [],
        status: 200,
      });
    });

    renderComponent();

    await waitFor(() => {
      expect(screen.getByTestId('text-venue-name')).toHaveTextContent('Paradise Retreat Center');
    });

    // Check for website and Instagram links
    const links = screen.getAllByRole('link');
    const websiteLink = links.find(link => 
      link.getAttribute('href')?.includes('paradise-retreat.com')
    );
    const instagramLink = links.find(link => 
      link.getAttribute('href')?.includes('instagram.com')
    );

    expect(websiteLink).toBeTruthy();
    expect(instagramLink).toBeTruthy();
  });
  it('shows open slots with a Book row and the week strip (board PF1)', async () => {
    const today = new Date();
    const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const slot = {
      id: 'slot-1',
      venueId: 'venue-1',
      title: 'Day pass',
      weekdays: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
      startTime: '09:00',
      endTime: '18:00',
      spots: 4,
      pricePerPerson: '12.00',
      currency: 'EUR',
      openTo: ['bookings', 'group'],
      startsOn: iso,
      repeatWeeks: 1,
      status: 'published',
    };
    (global.fetch as any).mockImplementation((url: string) => {
      if (url.includes('/api/v/test-venue-slug')) {
        return Promise.resolve({ ok: true, json: async () => mockVenue, status: 200 });
      }
      if (url.includes('/api/venue-open-slots')) {
        return Promise.resolve({ ok: true, json: async () => [slot], status: 200 });
      }
      return Promise.resolve({ ok: true, json: async () => [], status: 200 });
    });

    renderComponent();

    await waitFor(() => {
      expect(screen.getByTestId('section-book')).toBeInTheDocument();
    });
    expect(screen.getAllByText('€12 per person').length).toBeGreaterThan(0);
    expect(screen.getByTestId('week-strip')).toBeInTheDocument();
    expect(screen.getByTestId('button-book-venue')).toHaveTextContent('Book a spot');
    // Tim, 11 Dec (point 2): someone who wants to train sees the slots and
    // Book, not what the venue offers organisers.
    expect(screen.queryByText('Open to collab')).toBeNull();
    expect(screen.queryByText('A group that brings people')).toBeNull();
    expect(screen.queryByTestId('button-collab-venue')).toBeNull();

    // As organiser (the B2B mode) the collab side is there, with Collab.
    // The switch stores the role in use (point 91): "As organiser".
    storeAppMode('creator');
    auth.current = { user: { id: 'organiser', roles: ['participant', 'creator'] }, isAuthenticated: true, isLoading: false };
    try {
      renderComponent();
      await waitFor(() => expect(screen.getAllByText('Open to collab').length).toBeGreaterThan(0));
      expect(screen.getAllByText('A group that brings people').length).toBeGreaterThan(0);
      expect(screen.getAllByTestId('button-collab-venue').length).toBeGreaterThan(0);
    } finally {
      storeAppMode('participant');
      auth.current = { user: null, isAuthenticated: false, isLoading: false };
    }
  });
  it('offers no time that has begun or is past its booking cut-off in Book a spot (122.3)', async () => {
    // Tue 22 Dec, 16:30 on the reader's clock.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-22T16:30:00+01:00')); // 16:30 in Barcelona
    const base = {
      venueId: 'venue-1',
      weekdays: ['tue'],
      spots: 9,
      pricePerPerson: '20.00',
      currency: 'EUR',
      openTo: ['bookings'],
      startsOn: '2026-12-22',
      repeatWeeks: 2,
      status: 'published',
    };
    const slots = [
      // Bookings close 2 hours before 18:00: closed at 16:30.
      { ...base, id: 'hyrox', title: 'Hyrox class', startTime: '18:00', endTime: '19:00', bookingCutoffHours: 2 },
      // Began at 16:00.
      { ...base, id: 'spin', title: 'Spin class', startTime: '16:00', endTime: '17:00' },
      // Still to come today.
      { ...base, id: 'wine', title: 'Wine tasting', startTime: '20:00', endTime: '21:00' },
    ];
    (global.fetch as any).mockImplementation((url: string) => {
      if (url.includes('/api/v/test-venue-slug')) return Promise.resolve({ ok: true, json: async () => mockVenue, status: 200 });
      if (url.includes('/api/venue-open-slots')) return Promise.resolve({ ok: true, json: async () => slots, status: 200 });
      return Promise.resolve({ ok: true, json: async () => [], status: 200 });
    });
    try {
      renderComponent();
      await waitFor(() => expect(screen.getByTestId('section-book')).toBeInTheDocument());
      expect(screen.getByTestId('book-row-wine|2026-12-22')).toBeInTheDocument();
      expect(screen.queryByTestId('book-row-hyrox|2026-12-22')).toBeNull();
      expect(screen.queryByTestId('book-row-spin|2026-12-22')).toBeNull();
      expect(screen.getByTestId('book-row-hyrox|2026-12-29')).toBeInTheDocument();
      expect(screen.getByTestId('book-row-spin|2026-12-29')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  // Tim, 7 Dec: Book on an open slot card in Events lands on the venue page
  // with ?slot=&date=, and Book a spot opens on that slot and day, even one
  // past the next six days the page lists.
  it('opens Book a spot on the slot and day a link from Events asks for', async () => {
    const localDay = (offset: number) => {
      const date = new Date();
      date.setDate(date.getDate() + offset);
      return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    };
    const slot = {
      id: 'slot-1',
      venueId: 'venue-1',
      title: 'Lunch table',
      weekdays: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
      startTime: '12:00',
      endTime: '13:00',
      spots: 4,
      pricePerPerson: '10.00',
      currency: 'EUR',
      openTo: ['bookings'],
      startsOn: localDay(0),
      repeatWeeks: 2,
      status: 'published',
    };
    (global.fetch as any).mockImplementation((url: string) => {
      if (url.includes('/api/v/test-venue-slug')) {
        return Promise.resolve({ ok: true, json: async () => mockVenue, status: 200 });
      }
      // The sheet's days and times (La Huella, 10 Dec), with the asked-for day among them.
      if (url.includes('/api/venue-open-slots/slot-1/times')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            slotId: 'slot-1',
            days: [localDay(1), localDay(10)].map((entry) => ({
              day: entry,
              times: [{ start: '12:00', end: '13:00', spots: 4, booked: 0, left: 4, full: false }],
            })),
          }),
        });
      }
      if (url.includes('/api/venue-open-slots')) {
        return Promise.resolve({ ok: true, json: async () => [slot], status: 200 });
      }
      return Promise.resolve({ ok: true, json: async () => [], status: 200 });
    });
    const day = localDay(10);
    window.history.replaceState(null, '', `/v/test-venue-slug?slot=slot-1&date=${day}`);
    try {
      renderComponent();

      await screen.findByTestId('slot-book-sheet');
      // The calendar opens on that day, and its one time is picked.
      expect(await screen.findByText(`Time on ${formatSlotDay(day)}`)).toBeTruthy();
      expect(screen.getByTestId('slot-time-12:00').getAttribute('aria-checked')).toBe('true');
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });
});
