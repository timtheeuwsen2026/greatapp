import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { useForm } from 'react-hook-form';
import { MvgDeadlineField } from '../components/EventBuilder/EventBuilder';

// A 28 Dec 23:30 event with a 7-day group deadline showed "Sun 20 Dec" right
// after the date was picked and "Mon 21 Dec" after a reload. The picker gives
// local midnight, which in Barcelona (UTC+1) is still 27 Dec in UTC.

vi.mock('@/lib/supabase', () => ({ supabase: {} }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: null, isAuthenticated: false }) }));
vi.mock('@/hooks/usePlatformFee', () => ({ usePlatformFee: () => 15 }));

const originalZone = process.env.TZ;
afterEach(() => {
  cleanup();
  process.env.TZ = originalZone;
});

function showDeadline(startDate: Date) {
  function Fixture() {
    const form = useForm({
      defaultValues: { type: 'one-day', startDate, startTime: '23:30', city: 'Barcelona', location: '', mvgDeadlineHours: 168 } as any,
    });
    return <MvgDeadlineField form={form} />;
  }
  render(<Fixture />);
  return screen.getByTestId('text-mvg-deadline-at').textContent ?? '';
}

describe('the minimum group deadline in the builder', () => {
  for (const zone of ['Europe/Madrid', 'Asia/Karachi', 'America/New_York']) {
    it(`is 7 days before a 28 Dec 23:30 start, right after picking the date (${zone})`, () => {
      process.env.TZ = zone;
      // What the date picker hands over: midnight on the browser's clock.
      expect(showDeadline(new Date(2026, 11, 28))).toContain('Deadline: Mon 21 Dec 2026, 23:30 (Barcelona time)');
    });
  }

  it('says the same once the saved event is opened again', () => {
    process.env.TZ = 'Europe/Madrid';
    expect(showDeadline(new Date('2026-12-28T12:00:00.000Z'))).toContain('Deadline: Mon 21 Dec 2026, 23:30 (Barcelona time)');
  });
});
