import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useState } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import PlaceFinder, { loadLeaflet, type PlaceValue } from '../components/PlaceFinder';

// The place finder without a Google key (Tim, 15 Dec: "The 'Honest Greens'
// search suggestion is hidden behind the map and no pin appears"): Leaflet
// and OpenStreetMap, with the suggestions above the map and a visible pin.

const PLACES = [
  { name: 'Honest Greens', detail: 'Rambla de Catalunya, 3, Barcelona, Spain', label: 'Honest Greens, Barcelona', city: 'Barcelona', lat: 41.3888, lng: 2.1675 },
  { name: 'Honest Greens', detail: 'La Rambla, 109, Barcelona, Spain', label: 'Honest Greens, Barcelona', city: 'Barcelona', lat: 41.3833, lng: 2.1722 },
];
vi.mock('@/lib/placeSearch', () => ({
  searchPlaces: vi.fn(async () => PLACES),
  reversePlace: vi.fn(async () => null),
}));

/** Just enough of Leaflet to see where the map and the pin are. */
function fakeLeaflet() {
  const markers: any[] = [];
  const maps: any[] = [];
  const L: any = {
    Icon: { Default: { imagePath: undefined } },
    map: vi.fn(() => {
      const map: any = {
        view: null as any,
        handlers: {} as Record<string, (event: any) => void>,
        setView: vi.fn((centre: [number, number], zoom: number) => { map.view = { centre, zoom }; return map; }),
        getZoom: () => map.view?.zoom ?? 13,
        on: vi.fn((name: string, handler: any) => { map.handlers[name] = handler; return map; }),
        invalidateSize: vi.fn(),
        remove: vi.fn(),
      };
      maps.push(map);
      return map;
    }),
    tileLayer: vi.fn(() => ({ addTo: vi.fn() })),
    marker: vi.fn((at: [number, number]) => {
      const marker: any = {
        at,
        addTo: vi.fn(() => marker),
        on: vi.fn(),
        setLatLng: vi.fn((next: [number, number]) => { marker.at = next; }),
        remove: vi.fn(() => { marker.removed = true; }),
        getLatLng: () => ({ lat: marker.at[0], lng: marker.at[1] }),
      };
      markers.push(marker);
      return marker;
    }),
  };
  return { L, markers, maps };
}

let leaflet: ReturnType<typeof fakeLeaflet>;

beforeEach(() => {
  leaflet = fakeLeaflet();
  (window as any).L = leaflet.L;
  // Leaflet's stylesheet is already on the page, as after the first map.
  const css = document.createElement('link');
  css.setAttribute('data-leaflet', 'css');
  document.head.appendChild(css);
  // No Google key on this site.
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ googleMapsKey: null }) })));
});

afterEach(() => {
  delete (window as any).L;
  document.head.querySelectorAll('link[data-leaflet]').forEach((link) => link.remove());
  vi.unstubAllGlobals();
});

function Harness({ onChange }: { onChange?: (next: PlaceValue | null) => void }) {
  const [value, setValue] = useState<PlaceValue | null>(null);
  return (
    <form onSubmit={(event) => { event.preventDefault(); (window as any).submitted = true; }}>
      <PlaceFinder value={value} onChange={(next) => { setValue(next); onChange?.(next); }} testIdPrefix="idea-place" />
    </form>
  );
}

describe('Place finder on OpenStreetMap', () => {
  it('sets the pin image path itself, so a pin made before the stylesheet arrives is not a broken image', async () => {
    const L = await loadLeaflet();
    expect(L.Icon.Default.imagePath).toBe('https://unpkg.com/leaflet@1.9.4/dist/images/');
  });

  it('shows the suggestions in a layer above the map, and the map in its own layer', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByTestId('idea-place-toggle-map'));
    await waitFor(() => expect(leaflet.maps).toHaveLength(1));
    await user.type(screen.getByTestId('idea-place-search'), 'Honest Greens');
    expect(await screen.findByTestId('idea-place-result-0')).toHaveTextContent('Honest Greens');

    const list = screen.getByTestId('idea-place-results');
    expect(list).toHaveClass('z-50');
    expect(list.parentElement).toHaveClass('relative', 'z-20');
    // `isolate` keeps Leaflet's layers (z-index 400 to 1000) inside the map box.
    expect(screen.getByTestId('idea-place-map').parentElement).toHaveClass('relative', 'z-0', 'isolate');
    expect(screen.getByTestId('idea-place-search-credit')).toHaveTextContent('© OpenStreetMap contributors');
  });

  it('drops a pin on the picked place and centres the map on it', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await user.click(screen.getByTestId('idea-place-toggle-map'));
    await waitFor(() => expect(leaflet.maps).toHaveLength(1));
    await user.type(screen.getByTestId('idea-place-search'), 'Honest Greens');
    await user.click(await screen.findByTestId('idea-place-result-1'));

    expect(onChange).toHaveBeenLastCalledWith({ label: 'Honest Greens, Barcelona', city: 'Barcelona', lat: 41.3833, lng: 2.1722 });
    expect(screen.getByTestId('idea-place-chosen')).toHaveTextContent('Honest Greens, Barcelona');
    await waitFor(() => expect(leaflet.markers).toHaveLength(1));
    expect(leaflet.markers[0].at).toEqual([41.3833, 2.1722]);
    expect(leaflet.maps[0].view.centre).toEqual([41.3833, 2.1722]);
    expect(leaflet.maps[0].view.zoom).toBeGreaterThanOrEqual(15);
  });

  it('opens the map with the pin when a place is picked while the map is closed', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(screen.getByTestId('idea-place-map').parentElement).toHaveClass('hidden');
    await user.type(screen.getByTestId('idea-place-search'), 'Honest Greens');
    await user.click(await screen.findByTestId('idea-place-result-0'));

    await waitFor(() => expect(leaflet.markers).toHaveLength(1));
    expect(screen.getByTestId('idea-place-map').parentElement).not.toHaveClass('hidden');
    expect(leaflet.markers[0].at).toEqual([41.3888, 2.1675]);
    expect(screen.getByTestId('idea-place-toggle-map')).toHaveTextContent('Hide the map');
  });

  it('builds the map once, however often it is hidden and shown, and removes it when the step closes', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Harness />);
    for (let round = 0; round < 3; round += 1) {
      await user.click(screen.getByTestId('idea-place-toggle-map'));
      await waitFor(() => expect(leaflet.maps).toHaveLength(1));
      await user.click(screen.getByTestId('idea-place-toggle-map'));
    }
    expect(leaflet.L.map).toHaveBeenCalledTimes(1);
    unmount();
    expect(leaflet.maps[0].remove).toHaveBeenCalledTimes(1);
  });

  it('takes the first place on Enter, and never sends the form on to the next screen', async () => {
    const user = userEvent.setup();
    (window as any).submitted = false;
    render(<Harness />);
    // Before any place is found: Enter does nothing (it used to jump a screen).
    await user.type(screen.getByTestId('idea-place-search'), 'Ho{Enter}');
    expect((window as any).submitted).toBe(false);
    await user.type(screen.getByTestId('idea-place-search'), 'nest Greens');
    await screen.findByTestId('idea-place-result-0');
    await user.keyboard('{Enter}');
    expect((window as any).submitted).toBe(false);
    expect(screen.getByTestId('idea-place-chosen')).toHaveTextContent('Honest Greens, Barcelona');
  });

  it('keeps "as written" with no pin, as before', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await user.type(screen.getByTestId('idea-place-search'), 'Online');
    await user.click(screen.getByTestId('idea-place-use-typed'));
    expect(onChange).toHaveBeenLastCalledWith({ label: 'Online', city: null, lat: null, lng: null });
    expect(leaflet.markers).toHaveLength(0);
  });

  it('takes the pin off the map when the place is cleared, and when "as written" replaces it', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByTestId('idea-place-toggle-map'));
    await waitFor(() => expect(leaflet.maps).toHaveLength(1));
    await user.type(screen.getByTestId('idea-place-search'), 'Honest Greens');
    await user.click(await screen.findByTestId('idea-place-result-0'));
    await waitFor(() => expect(leaflet.markers).toHaveLength(1));
    expect(leaflet.markers[0].removed).toBeUndefined();

    await user.click(screen.getByTestId('idea-place-clear'));
    await waitFor(() => expect(leaflet.markers[0].removed).toBe(true));

    // A new pick puts a new pin; "as written" takes it off again.
    await user.type(screen.getByTestId('idea-place-search'), 'Honest Greens');
    await user.click(await screen.findByTestId('idea-place-result-0'));
    await waitFor(() => expect(leaflet.markers).toHaveLength(2));
    expect(leaflet.markers[1].removed).toBeUndefined();
    await user.click(screen.getByTestId('idea-place-clear'));
    await user.type(screen.getByTestId('idea-place-search'), 'Rooftop of Hotel Test');
    await user.click(screen.getByTestId('idea-place-use-typed'));
    await waitFor(() => expect(leaflet.markers[1].removed).toBe(true));
  });
});
