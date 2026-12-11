import { computed, effect, inject, Injectable, linkedSignal, resource } from '@angular/core';
import { locationLabel, WeatherLocation } from '../models/weather';
import { describeWeather } from '../utils/weather-codes';
import { AppSettingsService } from './app-settings.service';

// Open-Meteo needs no key or login. Weather data by Open-Meteo.com (CC BY 4.0), which asks for a visible credit link.
const GEOCODING_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
const REFRESH_MS = 15 * 60_000; // Open-Meteo's current conditions come in 15-minute steps
const RETRY_MS = 60_000; // after a failure, e.g. the Pi's network isn't up yet at boot

export interface CurrentWeather {
  city: string;
  /** Rounded temperature in the chosen units. */
  temperature: number;
  unit: '°F' | '°C';
  description: string;
  emoji: string;
}

interface GeocodingResult {
  id: number;
  name: string;
  latitude: number;
  longitude: number;
  admin1?: string;
  country?: string;
  timezone?: string;
}

interface ForecastResponse {
  current: { temperature_2m: number; weather_code: number; is_day: number };
}

@Injectable({ providedIn: 'root' })
export class WeatherService {
  private settings = inject(AppSettingsService);

  /** What to fetch, or undefined while weather is off or no city is chosen. */
  private request = computed(() => {
    const location = this.settings.weatherLocation();
    if (!this.settings.weatherEnabled() || !location) return undefined;
    return { location, units: this.settings.weatherUnits() };
  });

  private forecast = resource({
    params: () => this.request(),
    loader: async ({ params, abortSignal }): Promise<CurrentWeather> => {
      const { location, units } = params;
      const query = new URLSearchParams({
        latitude: String(location.latitude),
        longitude: String(location.longitude),
        current: 'temperature_2m,weather_code,is_day',
        temperature_unit: units === 'imperial' ? 'fahrenheit' : 'celsius',
      });
      const res = await fetch(`${FORECAST_URL}?${query}`, { signal: abortSignal });
      if (!res.ok) throw new Error(`Weather request failed (${res.status})`);
      const { current } = (await res.json()) as ForecastResponse;
      const { description, emoji } = describeWeather(current.weather_code, current.is_day === 1);
      return {
        city: locationLabel(location),
        temperature: Math.round(current.temperature_2m),
        unit: units === 'imperial' ? '°F' : '°C',
        description,
        emoji,
      };
    },
  });

  // Keeps showing the last good reading if a refresh fails, and clears it when the city or units change
  private lastGood = linkedSignal<ReturnType<typeof this.request>, CurrentWeather | null>({
    source: this.request,
    computation: () => null,
  });

  /** The weather to show in the header, or null when off, not chosen yet, or not loaded. */
  readonly current = this.lastGood.asReadonly();

  constructor() {
    effect(() => {
      if (this.forecast.hasValue()) this.lastGood.set(this.forecast.value());
    });
    effect((onCleanup) => {
      if (this.forecast.status() !== 'error') return;
      const timer = setTimeout(() => this.forecast.reload(), RETRY_MS);
      onCleanup(() => clearTimeout(timer));
    });
    setInterval(() => this.forecast.reload(), REFRESH_MS);
  }

  /** City autocomplete. Needs at least 2 letters; "Springfield, Illinois" narrows by state or country. */
  async searchCities(query: string, signal: AbortSignal): Promise<WeatherLocation[]> {
    const params = new URLSearchParams({ name: query, count: '8', language: 'en', format: 'json' });
    const res = await fetch(`${GEOCODING_URL}?${params}`, { signal });
    if (!res.ok) throw new Error(`City search failed (${res.status})`);
    // "results" is missing entirely when nothing matches
    const { results = [] } = (await res.json()) as { results?: GeocodingResult[] };
    return results.map((r) => ({
      id: r.id,
      name: r.name,
      admin1: r.admin1,
      country: r.country,
      latitude: r.latitude,
      longitude: r.longitude,
      timezone: r.timezone,
    }));
  }
}
