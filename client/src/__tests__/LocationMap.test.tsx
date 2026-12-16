import '@testing-library/jest-dom/vitest';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { LocationMap, AddressLink, mapTarget } from '../components/LocationMap';

// The event page map looked a place up by its words alone, so a place typed
// "as written" ("Rooftop of Hotel Test") landed in another country.

const embed = () => screen.getByTestId('location-map-frame').getAttribute('src')!;
const link = () => screen.getByTestId('location-map-link').getAttribute('href')!;

describe('LocationMap', () => {
  it('uses the event coordinates for both the embed and the Open in Google Maps link', () => {
    render(<LocationMap address="Rooftop of Hotel Test" city="Barcelona" latitude={41.3888} longitude={2.1675} />);
    expect(embed()).toBe('https://www.google.com/maps?q=41.3888%2C2.1675&output=embed');
    expect(link()).toBe('https://www.google.com/maps/search/?api=1&query=41.3888%2C2.1675');
  });

  it('takes coordinates stored as strings, and a pin on the other side of zero', () => {
    render(<LocationMap address="Somewhere" latitude={"41.3888000" as any} longitude={"-2.5"} />);
    expect(embed()).toContain('q=41.3888%2C-2.5');
  });

  it('adds the city to the words when they do not name it', () => {
    render(<LocationMap address="Rooftop of Hotel Test" city="Barcelona" />);
    expect(embed()).toBe('https://www.google.com/maps?q=Rooftop%20of%20Hotel%20Test%2C%20Barcelona&output=embed');
    expect(link()).toBe('https://www.google.com/maps/search/?api=1&query=Rooftop%20of%20Hotel%20Test%2C%20Barcelona');
  });

  it('does not repeat a city the words already name, whatever the case or accents', () => {
    expect(mapTarget({ name: 'Hotel Test', address: 'Carrer de Pau Claris 1, 08010 Barcelona', city: 'Barcelona' })?.query)
      .toBe('Hotel Test, Carrer de Pau Claris 1, 08010 Barcelona');
    expect(mapTarget({ address: 'Plaza de Málaga, MALAGA', city: 'Malaga' })?.query).toBe('Plaza de Málaga, MALAGA');
  });

  it('keeps the words as they were with no city and no coordinates, and shows nothing with neither words nor pin', () => {
    render(<LocationMap name="Hotel Test" address="Rambla 1" />);
    expect(embed()).toBe('https://www.google.com/maps?q=Hotel%20Test%2C%20Rambla%201&output=embed');
    expect(mapTarget({ city: 'Barcelona' })).toBeNull();
  });

  it('falls back to the words when the pin is blank, half there or out of range', () => {
    for (const pin of [
      { latitude: null, longitude: null },
      { latitude: 41.39, longitude: null },
      { latitude: '', longitude: '' },
      { latitude: 91, longitude: 2 },
    ]) {
      expect(mapTarget({ address: 'Hotel Test', city: 'Barcelona', ...pin })?.term).toBe('Hotel Test, Barcelona');
    }
  });

  it('keeps the keyless embed', () => {
    render(<LocationMap address="Hotel Test" latitude={41.39} longitude={2.17} />);
    expect(embed()).toMatch(/^https:\/\/www\.google\.com\/maps\?q=.*&output=embed$/);
    expect(embed()).not.toContain('key=');
  });
});

describe('AddressLink', () => {
  it('opens the same place as the map', () => {
    render(<AddressLink address="Rooftop of Hotel Test" city="Barcelona" latitude={41.3888} longitude={2.1675} data-testid="a" />);
    expect(screen.getByTestId('a')).toHaveAttribute('href', 'https://www.google.com/maps/search/?api=1&query=41.3888%2C2.1675');
  });

  it('adds the city without a pin', () => {
    render(<AddressLink address="Rooftop of Hotel Test" city="Barcelona" data-testid="a" />);
    expect(screen.getByTestId('a')).toHaveAttribute('href', 'https://www.google.com/maps/search/?api=1&query=Rooftop%20of%20Hotel%20Test%2C%20Barcelona');
  });
});
