import { it, expect, vi, describe } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useForm } from 'react-hook-form';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Form } from '../components/ui/form';
import { PricingStep } from '../components/EventBuilder/EventBuilder';
import { Progress, progressPercent } from '../components/ui/progress';
import { CoverImage } from '../components/CoverImage';
import { IdeaCardFace } from '../components/events/IdeaCard';
import { PhotoPreview } from '../components/SharedPhotoUpload';
import { experienceDrafts, experiences } from '@shared/schema';
import { formatPriceByCurrency, normalizeCurrency } from '@shared/pricingService';

vi.mock('@/lib/supabase', () => ({ supabase: {} }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: null, isAuthenticated: false }) }));
vi.mock('@/hooks/usePlatformFee', () => ({ usePlatformFee: () => 15 }));

describe('progress bar (Tim, 14 Dec: "0 / 3 is shown completely full")', () => {
  it('is empty at 0 and sized from the value', () => {
    const { container, rerender } = render(<Progress value={0} />);
    const bar = () => container.querySelector('[data-percent]') as HTMLElement;
    expect(bar().style.width).toBe('0%');
    rerender(<Progress value={33.3} />);
    expect(bar().style.width).toBe('33.3%');
    rerender(<Progress value={250} />);
    expect(bar().style.width).toBe('100%');
  });

  it('reads a missing or broken value as 0', () => {
    expect(progressPercent(undefined)).toBe(0);
    expect(progressPercent(null)).toBe(0);
    expect(progressPercent(Number.NaN)).toBe(0);
    expect(progressPercent(-4)).toBe(0);
  });

  it('has a neutral track, not the brand purple', () => {
    const { container } = render(<Progress value={0} />);
    const track = container.firstElementChild as HTMLElement;
    expect(track.className).toContain('bg-gray-200');
    expect(track.className).not.toContain('bg-secondary');
  });
});

describe('cover images fall back to the placeholder', () => {
  it('shows the fallback when the picture does not load', () => {
    render(<CoverImage src="https://www.greatexperiences.ai/venue" alt="cover" fallback={<div data-testid="fallback" />} />);
    fireEvent.error(screen.getByAltText('cover'));
    expect(screen.getByTestId('fallback')).toBeTruthy();
    expect(screen.queryByAltText('cover')).toBeNull();
  });

  it('shows the idea card placeholder for a broken idea photo', () => {
    const { container } = render(<IdeaCardFace idea={{ title: 'Sunset run', photoUrl: 'https://x.example/not-a-picture' }} />);
    fireEvent.error(container.querySelector('img')!);
    expect(screen.getByTestId('idea-card-photo-placeholder')).toBeTruthy();
  });

  it('shows the neutral placeholder in the builder preview, with a remove button that is always visible on a phone', () => {
    const { container } = render(<PhotoPreview src="https://x.example/gone.png" alt="Cover image preview" onRemove={() => {}} />);
    fireEvent.error(container.querySelector('img')!);
    expect(screen.getByTestId('photo-preview-placeholder')).toBeTruthy();
    expect(screen.getByTestId('button-remove-image').className).toContain('opacity-100');
  });
});

describe('currency defaults to EUR (Tim, 14 Dec)', () => {
  it('is the column default for new drafts and events', () => {
    expect((experienceDrafts.currency as any).default).toBe('eur');
    expect((experiences.currency as any).default).toBe('eur');
  });

  it('is the fallback for an unknown or missing code', () => {
    expect(normalizeCurrency(undefined)).toBe('eur');
    expect(formatPriceByCurrency(5, undefined as any)).toBe(formatPriceByCurrency(5, 'eur'));
  });
});

function showPricing(tickets: any[]) {
  let api: any;
  function Fixture() {
    const form = useForm({ defaultValues: { type: 'one-day', currency: 'eur', maxParticipants: 10,
      rooms: [], ticketSkus: tickets, venueType: 'catalog', selectedVenueId: '',
      venueCompensationModel: 'revenue_share', venueRevenueSharePct: 80,
      ticketPlatformFeePct: 15, addonPlatformFeePct: 0,
      discounts: [], eventPartners: [], requireMinimumParticipants: false } });
    api = form;
    return <Form {...form}><PricingStep form={form} /></Form>;
  }
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Fixture /></QueryClientProvider>);
  return () => api;
}

describe('a Paid ticket at 0 (Tim, 14 Dec)', () => {
  const paidAtZero = { id: 'g', ticketName: 'General', pricingMode: 'fixed', pricePerPerson: 0, ticketCapacity: 10 };

  it('says nothing before the price is touched, then says it under the price once it is left at 0', async () => {
    showPricing([paidAtZero]);
    expect(screen.queryByTestId('error-ticket-price-0')).toBeNull();
    fireEvent.blur(screen.getByTestId('input-ticket-price-0'));
    expect((await screen.findByTestId('error-ticket-price-0')).textContent)
      .toBe('A paid ticket needs a price above 0, or choose Free');
  });

  it('says it under every such ticket once Next refused, and goes away for Free or a price', async () => {
    const form = showPricing([paidAtZero]);
    act(() => form().setError('ticketSkus', { type: 'manual', message: 'refused' }));
    expect(await screen.findByTestId('error-ticket-price-0')).toBeTruthy();
    const user = userEvent.setup();
    await user.click(screen.getByTestId('ticket-format-free_rsvp-0'));
    await waitFor(() => expect(screen.queryByTestId('error-ticket-price-0')).toBeNull());
  });

  it('is fine with a price above 0', async () => {
    showPricing([{ ...paidAtZero, pricePerPerson: 12 }]);
    fireEvent.blur(screen.getByTestId('input-ticket-price-0'));
    expect(screen.queryByTestId('error-ticket-price-0')).toBeNull();
  });
});
