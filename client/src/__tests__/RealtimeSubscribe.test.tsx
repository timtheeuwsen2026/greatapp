import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';

// The event page asked for live updates before its event had loaded, with an
// empty id. The server answered "Invalid tripId", in the console every time.

vi.mock('@/lib/queryClient', () => ({ queryClient: { setQueryData: vi.fn(), invalidateQueries: vi.fn() } }));

import { useRealtimeMVGUpdates } from '@/hooks/useRealtimeUpdates';

class FakeSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static made: FakeSocket[] = [];
  readyState = 0;
  sent: any[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: any) => void) | null = null;
  onerror: ((event: any) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(public url: string) {
    FakeSocket.made.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
}

const realSocket = globalThis.WebSocket;
beforeEach(() => {
  FakeSocket.made = [];
  (globalThis as any).WebSocket = FakeSocket;
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  (globalThis as any).WebSocket = realSocket;
  vi.restoreAllMocks();
});

describe('live group updates on an event page', () => {
  it('waits for the event id, then subscribes to that event only', () => {
    const view = renderHook(({ id }) => useRealtimeMVGUpdates(id), { initialProps: { id: '' } });
    expect(FakeSocket.made).toHaveLength(0);

    view.rerender({ id: 'exp-1' });
    expect(FakeSocket.made).toHaveLength(1);
    FakeSocket.made[0].open();
    expect(FakeSocket.made[0].sent).toEqual([{ type: 'subscribe', payload: { tripId: 'exp-1' } }]);
    view.unmount();
  });

  it('still follows every event on the homepage', () => {
    const view = renderHook(() => useRealtimeMVGUpdates('all'));
    FakeSocket.made[0].open();
    expect(FakeSocket.made[0].sent).toEqual([{ type: 'subscribe', payload: { tripId: 'all' } }]);
    view.unmount();
  });
});
