import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { useSyncExternalStore } from 'react';

// Taking a venue over (or publishing a first one) opened the venue dashboard
// with the roles from before it: "Access Denied" over the owner's own page.

const toast = vi.fn();
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('@/lib/supabase', () => ({
  supabase: { auth: {
    getSession: async () => ({ data: { session: { access_token: 't' } } }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
  } },
}));

import { AuthProvider, useAuth } from '../contexts/AuthContext';
import { useRoleAuth } from '../hooks/useRoleAuth';

// The address, kept the way the router keeps it: outside React.
let path = '/claim';
const listeners = new Set<() => void>();
const go = (next: string) => { path = next; listeners.forEach((listener) => listener()); };
const usePath = () => useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener); }, () => path);

let refresh: () => Promise<unknown>;
function Dashboard() { useRoleAuth('venue_provider'); return <p>Dashboard</p>; }
function App() {
  const { refreshUser, user } = useAuth();
  refresh = refreshUser;
  if (!user) return <p>Loading</p>;
  return <Pages />;
}
function Pages() { return usePath() === '/venue-dashboard' ? <Dashboard /> : <p>Claim</p>; }

describe('refreshUser', () => {
  let roles: string[];
  beforeEach(() => {
    roles = ['participant'];
    global.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ id: 'olga', role: 'participant', roles }) })) as any;
  });

  it('has the new roles on screen before the next page opens', async () => {
    render(<AuthProvider><App /></AuthProvider>);
    await screen.findByText('Claim');
    roles = ['participant', 'venue_provider'];
    // Outside act(), as in the browser: act() would batch the two for us.
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = false;
    try {
      await refresh();
      go('/venue-dashboard');
      await waitFor(() => expect(document.body.textContent).toContain('Dashboard'));
      await new Promise((resolve) => setTimeout(resolve, 20));
    } finally {
      (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    }
    expect(toast).not.toHaveBeenCalled();
    act(() => {});
  });
});
