import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import fs from 'fs';
import path from 'path';

// Tim, 14 Dec: greatexperiences.ai opens the old homepage, the same for
// everyone, with the new ask bar in place of the old search bar. Swipe is a
// normal tab at /swipe. /welcome is not needed any more: it goes to "/".

const navigate = vi.fn();
vi.mock('wouter', () => ({
  useLocation: () => ['/', navigate],
  Link: ({ children, href, ...rest }: any) => <a href={href} {...rest}>{children}</a>,
}));

import { HomeHero } from '@/components/HomeHero';
import { ASK_PLACEHOLDER, swipeAskHref } from '@/components/AskBar';
import { PARTICIPANT_TABS } from '@/lib/participantTabs';
import { APP_MODE_HOME } from '@/lib/appMode';

const appSource = fs.readFileSync(path.resolve(__dirname, '../App.tsx'), 'utf8');

function renderHero() {
  return render(<HomeHero isAuthenticated={false} cityName="Barcelona" events={[]} onJoin={() => {}} />);
}

describe('the front page (Tim, 14 Dec)', () => {
  beforeEach(() => navigate.mockReset());

  it('"/" and the city addresses are the homepage; /swipe is Swipe; /welcome goes to "/"', () => {
    expect(appSource).toMatch(/<Route path="\/" component=\{Home\} \/>/);
    expect(appSource).toMatch(/<Route path="\/swipe" component=\{SwipePage\} \/>/);
    expect(appSource).toMatch(/<Route path="\/welcome">\{\(\) => <Redirect to="\/" replace \/>\}<\/Route>/);
    expect(appSource).toMatch(/path=\{`\/\$\{city\.slug\}`\} component=\{Home\}/);
    // Swipe is not the homepage anywhere any more.
    expect(appSource).not.toMatch(/path="\/" component=\{SwipePage\}/);
    expect(appSource).not.toMatch(/component=\{Home\}[^\n]*welcome|welcome[^\n]*component=\{Home\}/);
  });

  it('the homepage has the ask bar (with Ask) instead of the old search bar', () => {
    renderHero();
    const input = screen.getByTestId('home-ask-input') as HTMLInputElement;
    expect(input.getAttribute('placeholder')).toBe(ASK_PLACEHOLDER);
    expect(ASK_PLACEHOLDER).toBe('What do you feel like doing?');
    expect(screen.getByTestId('home-ask-submit').textContent).toBe('Ask');
    expect(screen.queryByTestId('input-homepage-experience-search')).toBeNull();
    expect(screen.queryByPlaceholderText('Search events')).toBeNull();
  });

  it('Ask on the homepage opens Swipe with the words', () => {
    renderHero();
    fireEvent.change(screen.getByTestId('home-ask-input'), { target: { value: 'kayak at sunset' } });
    fireEvent.click(screen.getByTestId('home-ask-submit'));
    expect(navigate).toHaveBeenCalledWith('/swipe?q=kayak%20at%20sunset');

    navigate.mockReset();
    fireEvent.change(screen.getByTestId('home-ask-input'), { target: { value: '   ' } });
    fireEvent.submit(screen.getByTestId('home-ask'));
    expect(navigate).toHaveBeenCalledWith('/swipe');
    expect(swipeAskHref('')).toBe('/swipe');
  });

  it('the homepage microphone fills the same ask bar', () => {
    let instance: any;
    (window as any).webkitSpeechRecognition = class {
      onresult: any;
      onend: any;
      constructor() { instance = this; }
      start() {}
      stop() { this.onend?.(); }
      abort() {}
    };
    try {
      renderHero();
      fireEvent.click(screen.getByTestId('home-ask-mic'));
      act(() => instance.onresult({ results: [[{ transcript: 'yoga on the beach' }]] }));
      expect((screen.getByTestId('home-ask-input') as HTMLInputElement).value).toBe('yoga on the beach');
    } finally {
      delete (window as any).webkitSpeechRecognition;
    }
  });

  it('the Swipe tab and the participant mode go to /swipe; no Home tab', () => {
    expect(PARTICIPANT_TABS[0]).toMatchObject({ id: 'swipe', href: '/swipe' });
    expect(PARTICIPANT_TABS.map((tab) => tab.label)).toEqual(['Swipe', 'Events', 'Plan', 'Groups', 'Rewards']);
    expect(PARTICIPANT_TABS.map((tab) => tab.href as string)).not.toContain('/');
    expect(APP_MODE_HOME.participant).toBe('/swipe');
    expect(APP_MODE_HOME.b2b).toBe('/business');
  });

  it('the logo goes to "/" in every mode', () => {
    const nav = fs.readFileSync(path.resolve(__dirname, '../components/navigation.tsx'), 'utf8');
    expect(nav).toMatch(/<Link href="\/" className="flex items-center space-x-2" data-testid="nav-logo">/);
  });
});
