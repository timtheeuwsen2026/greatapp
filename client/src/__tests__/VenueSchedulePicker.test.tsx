import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// Tim, 10 Dec: Bandidos' slot showed in its Schedule but not in Events. The
// owner had a second, rejected venue, newer than the approved one, and the
// Schedule opened on the newest venue, so the slot was saved there. Events
// only lists slots of approved venues.

vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/components/VenueIcalSync', () => ({ VenueIcalSync: () => null }));
vi.mock('@/components/VenueUsualTerms', () => ({ VenueUsualTerms: () => null }));

import { VenueSchedule } from '@/components/VenueSchedule';

function renderSchedule(venues: Array<{ id: string; name: string; approved: boolean; status: string }>) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, queryFn: async () => [] } },
  });
  return render(<QueryClientProvider client={client}><VenueSchedule venues={venues} /></QueryClientProvider>);
}

const rejectedNewest = { id: 'dup', name: 'Bandidos', approved: false, status: 'rejected' };
const approved = { id: 'real', name: 'Bandido Cafe', approved: true, status: 'approved' };

describe('Schedule venue picker', () => {
  it('opens on the approved venue, not the newest, and names the status of one that is not approved', () => {
    renderSchedule([rejectedNewest, approved]);

    const picker = screen.getByTestId('schedule-venue') as HTMLSelectElement;
    expect(picker.value).toBe('real');
    const labels = Array.from(picker.options).map((option) => option.textContent);
    expect(labels).toEqual(['Bandidos (not approved)', 'Bandido Cafe']);
    expect(screen.queryByTestId('schedule-venue-status')).toBeNull();

    fireEvent.change(picker, { target: { value: 'dup' } });
    expect(screen.getByTestId('schedule-venue-status').textContent)
      .toBe("Bandidos is not approved. Its slots don't show in Events until it is approved.");
  });

  it('says so when the only venue is waiting for approval', () => {
    renderSchedule([{ id: 'new', name: 'La Huella', approved: false, status: 'pending' }]);

    expect(screen.queryByTestId('schedule-venue')).toBeNull();
    expect(screen.getByTestId('schedule-venue-status').textContent)
      .toBe("La Huella is waiting for approval. Its slots don't show in Events until it is approved.");
  });
});
