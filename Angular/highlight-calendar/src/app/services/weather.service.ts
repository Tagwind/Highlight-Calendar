import { computed, effect, inject, Injectable, linkedSignal, resource } from '@angular/core';
import { toISO } from '../utils/date-utils';
import { locationLabel, WeatherLocation } from '../models/weather';
import { describeWeather } from '../utils/weather-codes';
import { AppSettingsService } from './app-settings.service';

// Open-Meteo needs no key or login. Weather data by Open-Meteo.com (CC BY 4.0), which asks for a visible credit link.
const GEOCODING_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
const REFRESH_MS = 15 * 60_000; // Open-Meteo's current conditions come in 15-minute steps
const RETRY_MS = 60_000; // after a failure, e.g. the Pi's network isn't up yet at boot
/** How many days of forecast to fetch, today included (Open-Meteo gives up to 16). */
export const FORECAST_DAYS = 14;

export interface CurrentWeather {
  city: string;
  /** Rounded temperature in the chosen units. */
  temperature: number;
  unit: '°F' | '°C';
  description: string;
  emoji: string;
}

/** One day of the forecast, in the chosen units. */
export interface DailyForecast {
  /** The day, YYYY-MM-DD, in the weather city's time zone. */
  date: string;
  /** Rounded high and low. */
  high: number;
  low: number;
  unit: '°F' | '°C';
  description: string;
  emoji: string;
  /** Highest chance of rain or snow in the day, 0 to 100; null when not given. */
  precipitationChance: number | null;
  /** Local times, as ISO without an offset, e.g. "2026-12-17T07:12". */
  sunrise: string | null;
  sunset: string | null;
}

/** The current weather and the days ahead, from one request. */
interface WeatherReport {
  current: CurrentWeather;
  daily: DailyForecast[];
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
  daily: {
    time: string[];
    weather_code: number[];
    temperature_2m_max: number[];
    temperature_2m_min: number[];
    precipitation_probability_max: (number | null)[];
    sunrise: string[];
    sunset: string[];
  };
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
    loader: async ({ params, abortSignal }): Promise<WeatherReport> => {
      const { location, units } = params;
      const query = new URLSearchParams({
        latitude: String(location.latitude),
        longitude: String(location.longitude),
        current: 'temperature_2m,weather_code,is_day',
        daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset',
        forecast_days: String(FORECAST_DAYS),
        // Days are counted in the city's own time zone
        timezone: location.timezone || 'auto',
        temperature_unit: units === 'imperial' ? 'fahrenheit' : 'celsius',
      });
      const res = await fetch(`${FORECAST_URL}?${query}`, { signal: abortSignal });
      if (!res.ok) throw new Error(`Weather request failed (${res.status})`);
      const { current, daily } = (await res.json()) as ForecastResponse;
      const unit = units === 'imperial' ? '°F' : '°C';
      return {
        current: {
          city: locationLabel(location),
          temperature: Math.round(current.temperature_2m),
          unit,
          ...describeWeather(current.weather_code, current.is_day === 1),
        },
        daily: daily.time.map((date, i) => ({
          date,
          high: Math.round(daily.temperature_2m_max[i]),
          low: Math.round(daily.temperature_2m_min[i]),
          unit,
          ...describeWeather(daily.weather_code[i], true),
          precipitationChance: daily.precipitation_probability_max?.[i] ?? null,
          sunrise: daily.sunrise?.[i] ?? null,
          sunset: daily.sunset?.[i] ?? null,
        })),
      };
    },
  });

  // Keeps showing the last good reading if a refresh fails, and clears it when the city or units change
  private lastGood = linkedSignal<ReturnType<typeof this.request>, WeatherReport | null>({
    source: this.request,
    computation: () => null,
  });

  /** The weather to show in the header, or null when off, not chosen yet, or not loaded. */
  readonly current = computed(() => this.lastGood()?.current ?? null);

  /** Today and the days after it (FORECAST_DAYS in all); empty when off, not chosen yet, or not loaded. */
  readonly daily = computed(() => this.lastGood()?.daily ?? []);

  /** The forecast by day (YYYY-MM-DD). */
  private byDate = computed(() => new Map(this.daily().map((d) => [d.date, d])));

  /** The forecast for one day, or null when it is outside the forecast or there is none. */
  forDay(date: Date): DailyForecast | null {
    return this.byDate().get(toISO(date)) ?? null;
  }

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
