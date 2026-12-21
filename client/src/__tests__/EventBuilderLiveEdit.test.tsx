import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// Editing a live event: it has no draft behind it, so moving between its steps
// must not try to save one. It used to PUT the event's id to the drafts, which
// the server refused, and the header then said "Unsaved changes — use Save
// Draft", a button a live event does not have.

const apiRequest = vi.fn();
const fetchJsonOrNull = vi.fn();

vi.mock('@/lib/supabase', () => ({ supabase: {} }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', role: 'creator' }, isAuthenticated: true }) }));
vi.mock('@/hooks/usePlatformFee', () => ({ usePlatformFee: () => 15 }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('wouter', async (importOriginal) => ({
  ...(await importOriginal<any>()),
  useLocation: () => ['/event-builder', vi.fn()],
  useSearch: () => '',
}));
vi.mock('@/lib/queryClient', async () => {
  const { QueryClient } = await import('@tanstack/react-query');
  return { apiRequest: (...args: any[]) => apiRequest(...args), queryClient: new QueryClient() };
});
vi.mock('@/lib/experienceEditing', async (importOriginal) => ({
  ...(await importOriginal<any>()),
  fetchJsonOrNull: (...args: any[]) => fetchJsonOrNull(...args),
}));

import EventBuilder from '../components/EventBuilder/EventBuilder';

const LIVE = {
  id: 'exp-1', title: 'Rooftop sunset yoga', description: 'A slow sunset yoga flow on a rooftop. Bring a mat and water.',
  status: 'published', type: 'one-day', currency: 'eur', location: 'Honest Greens, Barcelona', city: 'Barcelona',
  startDate: '2026-12-31T12:00:00.000Z', endDate: '2026-12-31T12:00:00.000Z', startTime: '18:00', endTime: '20:00',
  maxParticipants: 10, coverImageUrl: 'https://cdn.example.com/cover.jpg',
  ticketSkus: [{ id: 'ga', ticketName: 'General Admission', pricePerPerson: 25, ticketCapacity: 10 }],
};

beforeEach(() => {
  apiRequest.mockReset();
  apiRequest.mockImplementation(async () => ({ ok: true, json: async () => ({}) }));
  fetchJsonOrNull.mockReset();
  fetchJsonOrNull.mockImplementation(async (url: string) => (url === '/api/experiences/exp-1' ? LIVE : null));
  window.scrollTo = vi.fn() as any;
});

describe('editing a live event', () => {
  it('moves between steps without saving a draft or saying changes are unsaved', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async () => [] } } });
    render(
      <QueryClientProvider client={client}>
        <EventBuilder draftId="exp-1" />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Edit Experience')).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /^Dates$/ }));
    await user.click(screen.getByTestId('button-next-step'));
    await new Promise((resolve) => setTimeout(resolve, 50));

    await waitFor(() => expect(screen.getByText(/Step \d+ of \d+: Venue/)).toBeInTheDocument());
    const draftWrites = apiRequest.mock.calls.filter(([method, url]) => method !== 'GET' && String(url).startsWith('/api/experience-drafts'));
    expect(draftWrites).toEqual([]);
    expect(screen.queryByTestId('text-unsaved-changes')).toBeNull();
  });

  it('opened with an edit link, asks for the event only, not for a draft that does not exist', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async () => [] } } });
    render(
      <QueryClientProvider client={client}>
        <EventBuilder draftId="exp-1" editingLive />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Edit Experience')).toBeInTheDocument();
    const asked = fetchJsonOrNull.mock.calls.map(([url]) => String(url));
    expect(asked).toContain('/api/experiences/exp-1');
    expect(asked.filter((url) => url.startsWith('/api/experience-drafts'))).toEqual([]);
  });

  it('opens a live event without a short description with no React warning about a null input', async () => {
    fetchJsonOrNull.mockImplementation(async (url: string) => (url === '/api/experiences/exp-1' ? { ...LIVE, shortDescription: null } : null));
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async () => [] } } });
    render(
      <QueryClientProvider client={client}>
        <EventBuilder draftId="exp-1" editingLive />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Edit Experience')).toBeInTheDocument();
    expect((screen.getByTestId('input-short-description') as HTMLInputElement).value).toBe('');
    const warnings = errors.mock.calls.map((args) => String(args[0]));
    errors.mockRestore();
    expect(warnings.filter((text) => /should not be null|controlled input to be uncontrolled/.test(text))).toEqual([]);
  });
});

