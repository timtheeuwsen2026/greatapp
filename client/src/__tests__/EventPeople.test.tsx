import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import EventPeople from '../components/EventPeople';

// Tim, 8 Dec: "2 people joined" above "Be the first to join!" and an empty
// "Participants (2)". One compact list now, from the same rule as the count.

vi.mock('wouter', () => ({
  Link: ({ children, href, ...rest }: any) => <a href={href} {...rest}>{children}</a>,
}));

function mockPeople(body: any) {
  global.fetch = vi.fn(async () => new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })) as any;
}

function renderPeople(props: Partial<React.ComponentProps<typeof EventPeople>> = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <EventPeople experienceId="exp-1" countLabel="3 of 10 joined" chatLabel="Join community chat" onChat={() => {}} {...props} />
    </QueryClientProvider>,
  );
}

const people = {
  totalCount: 3,
  participants: [
    { userId: 'u1', firstName: 'Augusto', displayName: null, avatarUrl: null, instagram: '@augusto.runs' },
    { userId: 'u2', firstName: 'Angelina', displayName: 'Angelina Rossi', avatarUrl: null, instagram: null },
  ],
};

describe('the people going, in one list', () => {
  afterEach(() => vi.restoreAllMocks());

  it('shows one count, a row per visible person, and "+1 more" for the rest', async () => {
    mockPeople(people);
    renderPeople();

    expect(screen.getByTestId('event-people-count').textContent).toBe('3 of 10 joined');
    const rows = await screen.findAllByTestId('event-people-row');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('Augusto');
    expect(rows[0].textContent).toContain('@augusto.runs');
    expect(rows[1].textContent).toContain('Angelina');
    expect(rows[1].textContent).not.toContain('Rossi');
    expect(screen.getByTestId('event-people-more').textContent).toBe('+1 more');
    expect(screen.getAllByTestId('button-event-people-chat')).toHaveLength(1);
    expect(screen.queryByText(/Be the first/i)).toBeNull();
  });

  it('asks the server by event id for the longer list', async () => {
    mockPeople(people);
    renderPeople();
    await screen.findAllByTestId('event-people-row');
    const url = (global.fetch as any).mock.calls[0][0];
    expect(url).toBe('/api/experiences/exp-1/social-proof?limit=50');
  });

  it('keeps names private when the organiser hides them, and still agrees with the count', async () => {
    mockPeople(people);
    renderPeople({ namesPrivate: true });
    expect(await screen.findByTestId('event-people-more')).toBeTruthy();
    expect(screen.queryAllByTestId('event-people-row')).toHaveLength(0);
    expect(screen.getByTestId('event-people-more').textContent).toBe('Names are private for this event.');
  });

  it('says plainly when nobody has joined', async () => {
    mockPeople({ totalCount: 0, participants: [] });
    renderPeople({ countLabel: '0 of 10 joined', emptyText: 'Nobody has joined yet. Be the first.' });
    expect((await screen.findByTestId('event-people-empty')).textContent).toBe('Nobody has joined yet. Be the first.');
  });
});
