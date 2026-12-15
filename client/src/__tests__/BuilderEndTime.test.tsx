import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useForm } from 'react-hook-form';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Form } from '../components/ui/form';
import { DatesStep, normalizeDraftForSave } from '../components/EventBuilder/EventBuilder';

// Tim, 15 Dec: "End time defaults to start + 2 hours and is editable. Never
// empty and never 00:22." The event builder's Dates step: nothing red when it
// opens, the end follows the start until it is edited by hand.

vi.mock('@/lib/supabase', () => ({ supabase: {} }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: null, isAuthenticated: false }) }));
vi.mock('@/hooks/usePlatformFee', () => ({ usePlatformFee: () => 15 }));

function showDates(values: Record<string, unknown> = {}) {
  let api: any;
  function Fixture({ tried }: { tried: boolean }) {
    const form = useForm({
      defaultValues: {
        type: 'one-day', startDate: new Date(2026, 11, 20), endDate: new Date(2026, 11, 20),
        startTime: '', endTime: '', selectedVenueId: '', maxParticipants: 20,
        standingCapacity: null, seatedCapacity: null, concept: null, ...values,
      } as any,
    });
    api = form;
    return <Form {...form}><DatesStep form={form} showTimeErrors={tried} /></Form>;
  }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><Fixture tried={false} /></QueryClientProvider>);
  return {
    form: () => api,
    tried: () => view.rerender(<QueryClientProvider client={client}><Fixture tried /></QueryClientProvider>),
  };
}

const start = () => screen.getByTestId('input-start-time') as HTMLInputElement;
const end = () => screen.getByTestId('input-end-time') as HTMLInputElement;

describe('event builder, start and end time (Tim, 15 Dec)', () => {
  it('opens with empty times and nothing red', () => {
    showDates();
    expect(start().value).toBe('');
    expect(end().value).toBe('');
    expect(start().getAttribute('aria-invalid')).not.toBe('true');
    expect(end().getAttribute('aria-invalid')).not.toBe('true');
    expect(end().className).not.toContain('border-destructive');
    expect(screen.queryByText(/Please add an end time/)).toBeNull();
    expect(screen.queryByText(/Please add a start time/)).toBeNull();
    // An empty field shows a plain placeholder, never a time that was not chosen.
    expect(screen.getAllByTestId('time-field-empty')).toHaveLength(2);
  });

  it('shows the red message after a try to continue, with the existing wording', () => {
    const view = showDates();
    view.tried();
    expect(end().getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Please add an end time for your single-day event')).toBeTruthy();
    expect(screen.getByText('Please add a start time for your single-day event')).toBeTruthy();
  });

  it('fills the end with start + 2 hours when the start is set', () => {
    const view = showDates();
    fireEvent.change(start(), { target: { value: '18:00' } });
    expect(end().value).toBe('20:00');
    expect(view.form().getValues('endTime')).toBe('20:00');
    expect(screen.queryByTestId('time-field-empty')).toBeNull();
  });

  it('wraps past midnight', () => {
    showDates();
    fireEvent.change(start(), { target: { value: '23:30' } });
    expect(end().value).toBe('01:30');
  });

  it('moves the end with the start until the end is edited by hand, then keeps it', () => {
    showDates();
    fireEvent.change(start(), { target: { value: '18:00' } });
    fireEvent.change(start(), { target: { value: '19:00' } });
    expect(end().value).toBe('21:00');

    fireEvent.change(end(), { target: { value: '23:15' } });
    fireEvent.change(start(), { target: { value: '17:00' } });
    expect(end().value).toBe('23:15');
  });

  it('resets a hand-edited end that is now before the start on a day event', () => {
    showDates();
    fireEvent.change(start(), { target: { value: '18:00' } });
    fireEvent.change(end(), { target: { value: '19:30' } });
    fireEvent.change(start(), { target: { value: '21:00' } });
    expect(end().value).toBe('23:00');
  });

  it('keeps an earlier end on a trip, it ends on a later day', () => {
    showDates({ type: 'multi-day', endDate: new Date(2026, 11, 23) });
    fireEvent.change(start(), { target: { value: '18:00' } });
    fireEvent.change(end(), { target: { value: '10:00' } });
    fireEvent.change(start(), { target: { value: '21:00' } });
    expect(end().value).toBe('10:00');
  });

  it('does not invent a start: clearing the start clears an end that was only derived', () => {
    showDates();
    fireEvent.change(start(), { target: { value: '18:00' } });
    fireEvent.change(start(), { target: { value: '' } });
    expect(start().value).toBe('');
    expect(end().value).toBe('');
  });

  it('shows a draft that loaded with both times as it is', () => {
    const view = showDates({ startTime: '10:00', endTime: '15:00' });
    expect(end().value).toBe('15:00');
    act(() => view.form().setValue('endTime', '16:00'));
    expect(end().value).toBe('16:00');
  });
});

describe('a trip keeps its times when the draft is saved (Tim, 15 Dec)', () => {
  it('sends the start and end time of a multi-day event, not an empty pair', () => {
    const saved = normalizeDraftForSave({ type: 'multi-day', startTime: '18:00', endTime: '10:00', ticketSkus: [], rooms: [] });
    expect(saved.startTime).toBe('18:00');
    expect(saved.endTime).toBe('10:00');
  });
});
