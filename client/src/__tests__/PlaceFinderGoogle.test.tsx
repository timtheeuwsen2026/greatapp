import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useState } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import PlaceFinder, { type PlaceValue } from '../components/PlaceFinder';
import AddressAutocomplete from '../components/AddressAutocomplete';

// With a Google Maps key (Tim, 15 Dec: the idea builder's Where uses the same
// Google map and search as the event builder). The key comes from
// /api/public/maps-config at runtime, so the build here has none.

const osmSearch = vi.fn(async () => [
  { name: 'Honest Greens', detail: 'OpenStreetMap', label: 'Honest Greens, Barcelona', city: 'Barcelona', lat: 41.1, lng: 2.1 },
]);
vi.mock('@/lib/placeSearch', () => ({
  searchPlaces: (...args: any[]) => (osmSearch as any)(...args),
  reversePlace: vi.fn(async () => null),
}));

const latLng = (lat: number, lng: number) => ({ lat: () => lat, lng: () => lng });

function fakeGoogle() {
  const maps: any[] = [];
  const markers: any[] = [];
  const place: any = {
    fetchFields: vi.fn(async () => {
      place.displayName = 'Honest Greens';
      place.formattedAddress = 'Rambla de Catalunya, 3, 08007 Barcelona, Spain';
      place.location = latLng(41.3888, 2.1675);
      place.addressComponents = [
        { types: ['route'], longText: 'Rambla de Catalunya' },
        { types: ['locality', 'political'], longText: 'Barcelona' },
      ];
    }),
  };
  const fetchAutocompleteSuggestions = vi.fn(async (_request: any) => ({
    suggestions: [
      {
        placePrediction: {
          placeId: 'place-1',
          text: { text: 'Honest Greens, Rambla de Catalunya, 3, Barcelona, Spain' },
          mainText: { text: 'Honest Greens' },
          secondaryText: { text: 'Rambla de Catalunya, 3, Barcelona, Spain' },
          toPlace: () => place,
        },
      },
    ],
  }));
  class FakeMap {
    options: any;
    center: any;
    zoom: number;
    listeners: Record<string, (event: any) => void> = {};
    constructor(public box: HTMLElement, options: any) {
      this.options = options;
      this.center = options.center;
      this.zoom = options.zoom;
      maps.push(this);
    }
    addListener(name: string, handler: (event: any) => void) { this.listeners[name] = handler; }
    setCenter(centre: any) { this.center = centre; }
    getZoom() { return this.zoom; }
    setZoom(zoom: number) { this.zoom = zoom; }
  }
  class FakeMarker {
    position: any;
    draggable: boolean;
    map: any;
    constructor(options: any) {
      this.position = options.position;
      this.draggable = options.draggable;
      this.map = options.map;
      markers.push(this);
    }
    addListener() {}
    setPosition(position: any) { this.position = position; }
    setMap(map: any) { this.map = map; }
  }
  class FakeGeocoder {
    geocode = vi.fn(async () => ({
      results: [{
        formatted_address: 'Carrer de Pau Claris, 1, 08010 Barcelona, Spain',
        address_components: [{ types: ['locality'], long_name: 'Barcelona' }],
      }],
    }));
  }
  const google = {
    maps: {
      Map: FakeMap,
      Marker: FakeMarker,
      Geocoder: FakeGeocoder,
      event: { trigger: vi.fn(), clearInstanceListeners: vi.fn() },
      places: {
        AutocompleteSuggestion: { fetchAutocompleteSuggestions },
        AutocompleteSessionToken: class {},
      },
    },
  };
  return { google, maps, markers, place, fetchAutocompleteSuggestions };
}

let fake: ReturnType<typeof fakeGoogle>;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fake = fakeGoogle();
  (window as any).google = fake.google;
  osmSearch.mockClear();
  fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ googleMapsKey: 'test-browser-key' }) }));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  delete (window as any).google;
  vi.unstubAllGlobals();
});

function Harness({ onChange }: { onChange?: (next: PlaceValue | null) => void }) {
  const [value, setValue] = useState<PlaceValue | null>(null);
  return <PlaceFinder value={value} cityHint="Barcelona" onChange={(next) => { setValue(next); onChange?.(next); }} testIdPrefix="idea-place" />;
}

describe('Place finder with Google', () => {
  it('reads the key at runtime and suggests Google places, above the map', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByTestId('idea-place-toggle-map'));
    await waitFor(() => expect(fake.maps).toHaveLength(1));
    await user.type(screen.getByTestId('idea-place-search'), 'Honest Greens');

    expect(await screen.findByTestId('idea-place-result-0')).toHaveTextContent('Honest Greens');
    expect(screen.getByTestId('idea-place-result-0')).toHaveTextContent('Rambla de Catalunya, 3, Barcelona, Spain');
    expect(fetchMock).toHaveBeenCalledWith('/api/public/maps-config', expect.anything());
    const request = fake.fetchAutocompleteSuggestions.mock.calls.at(-1)![0];
    expect(request.input).toBe('Honest Greens');
    expect(request.locationBias.center).toEqual({ lat: 41.3874, lng: 2.1686 });
    expect(request.sessionToken).toBeDefined();
    expect(osmSearch).not.toHaveBeenCalled();

    expect(screen.getByTestId('idea-place-results')).toHaveClass('z-50');
    expect(screen.getByTestId('idea-place-map').parentElement).toHaveClass('isolate');
    expect(screen.getByTestId('idea-place-search-credit')).toHaveTextContent('powered by Google');
    // Google's map carries its own credit; the OpenStreetMap line is not shown.
    expect(screen.queryByTestId('idea-place-map-credit')).toBeNull();
  });

  it('drops a draggable Google pin on the picked place, centres on it, and keeps the city', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await user.type(screen.getByTestId('idea-place-search'), 'Honest Greens');
    await user.click(await screen.findByTestId('idea-place-result-0'));

    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(fake.place.fetchFields).toHaveBeenCalledWith({ fields: ['displayName', 'formattedAddress', 'location', 'addressComponents'] });
    expect(onChange).toHaveBeenLastCalledWith({ label: 'Honest Greens, Barcelona', city: 'Barcelona', lat: 41.3888, lng: 2.1675 });

    // The map opens by itself with the pin on the place.
    await waitFor(() => expect(fake.markers).toHaveLength(1));
    expect(fake.maps).toHaveLength(1);
    expect(fake.markers[0].position).toEqual({ lat: 41.3888, lng: 2.1675 });
    expect(fake.markers[0].draggable).toBe(true);
    expect(fake.maps[0].center).toEqual({ lat: 41.3888, lng: 2.1675 });
    expect(fake.maps[0].zoom).toBeGreaterThanOrEqual(15);
  });

  it('takes the Google pin off the map when the place is cleared or typed as written', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(screen.getByTestId('idea-place-search'), 'Honest Greens');
    await user.click(await screen.findByTestId('idea-place-result-0'));
    await waitFor(() => expect(fake.markers).toHaveLength(1));
    expect(fake.markers[0].map).toBe(fake.maps[0]);

    await user.click(screen.getByTestId('idea-place-clear'));
    await waitFor(() => expect(fake.markers[0].map).toBeNull());

    await user.type(screen.getByTestId('idea-place-search'), 'Honest Greens');
    await user.click(await screen.findByTestId('idea-place-result-0'));
    await waitFor(() => expect(fake.markers).toHaveLength(2));
    expect(fake.markers[1].map).toBe(fake.maps[0]);
    await user.click(screen.getByTestId('idea-place-clear'));
    await user.type(screen.getByTestId('idea-place-search'), 'Rooftop of Hotel Test');
    await user.click(screen.getByTestId('idea-place-use-typed'));
    await waitFor(() => expect(fake.markers[1].map).toBeNull());
  });

  it('names a pin dropped on the map from Google', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await user.click(screen.getByTestId('idea-place-toggle-map'));
    await waitFor(() => expect(fake.maps).toHaveLength(1));

    await act(async () => {
      fake.maps[0].listeners.click({ latLng: latLng(41.39, 2.17) });
    });
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(onChange).toHaveBeenLastCalledWith({ label: 'Carrer de Pau Claris, Barcelona', city: 'Barcelona', lat: 41.39, lng: 2.17 });
    expect(fake.markers[0].position).toEqual({ lat: 41.39, lng: 2.17 });
  });

  it('falls back to OpenStreetMap search when Google refuses the search', async () => {
    fake.fetchAutocompleteSuggestions.mockRejectedValueOnce(new Error('PERMISSION_DENIED'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(screen.getByTestId('idea-place-search'), 'Honest Greens');
    expect(await screen.findByTestId('idea-place-result-0')).toHaveTextContent('OpenStreetMap');
    expect(osmSearch).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('gives the event builder address field the same Google suggestions', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    function Field() {
      const [value, setValue] = useState('');
      return <AddressAutocomplete value={value} onChange={(next) => { setValue(next); onChange(next); }} data-testid="input-manual-venue-address" />;
    }
    render(<Field />);
    // The key (asked once per visit, so already known here), then Google.
    await act(async () => {});
    await user.type(screen.getByTestId('input-manual-venue-address'), 'Honest Greens');
    await user.click(await screen.findByTestId('address-suggestion-place-1'));
    expect(onChange).toHaveBeenLastCalledWith('Honest Greens, Rambla de Catalunya, 3, Barcelona, Spain');
  });

  // Last: a refused key stays refused for the rest of the page.
  it('swaps a refused Google map for OpenStreetMap', async () => {
    const leafletMap: any = { setView: vi.fn(() => leafletMap), on: vi.fn(), getZoom: () => 13, invalidateSize: vi.fn(), remove: vi.fn() };
    (window as any).L = {
      Icon: { Default: {} },
      map: vi.fn(() => leafletMap),
      tileLayer: vi.fn(() => ({ addTo: vi.fn() })),
      marker: vi.fn(),
    };
    const css = document.createElement('link');
    css.setAttribute('data-leaflet', 'css');
    document.head.appendChild(css);

    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByTestId('idea-place-toggle-map'));
    await waitFor(() => expect(fake.maps).toHaveLength(1));

    await act(async () => {
      (window as any).gm_authFailure();
    });
    await waitFor(() => expect((window as any).L.map).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('idea-place-map-credit')).toHaveTextContent('© OpenStreetMap contributors');

    delete (window as any).L;
    css.remove();
  });
});
