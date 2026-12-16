import { describe, expect, it, vi } from 'vitest';
import { openVenueDashboardAfterPublish } from '@/pages/venue-profile-setup';

describe('Publish venue opens the dashboard with the new venue role', () => {
  it('reads the account again before going to the venue dashboard', async () => {
    const order: string[] = [];
    const refreshUser = vi.fn(async () => { order.push('refresh'); return { roles: ['participant', 'venue_provider'] }; });
    const go = vi.fn((path: string) => { order.push(path); });
    await openVenueDashboardAfterPublish(refreshUser, go);
    expect(order).toEqual(['refresh', '/venue-dashboard']);
  });

  it('still opens the dashboard when the account cannot be read', async () => {
    const go = vi.fn();
    await openVenueDashboardAfterPublish(async () => { throw new Error('offline'); }, go);
    expect(go).toHaveBeenCalledWith('/venue-dashboard');
  });
});
