import { computed, effect, inject, Injectable, linkedSignal, resource, signal } from '@angular/core';
import { toISO } from '../utils/date-utils';
import { locationLabel, WeatherLocation, WeatherUnits } from '../models/weather';
import { describeWeather } from '../utils/weather-codes';
import { ApiClient } from './api-client';
import { AppSettingsService } from './app-settings.service';

// The backend fetches from Open-Meteo and caches it (VanillaJs/weather.py), so every screen shares one request.
// Weather data by Open-Meteo.com (CC BY 4.0), which asks for a visible credit link.
const REFRESH_MS = 15 * 60_000; // Open-Meteo's current conditions come in 15-minute steps
const RETRY_MS = 60_000; // after a failure, e.g. the Pi's network isn't up yet at boot
/** How many days of forecast the backend sends, today included (FORECAST_DAYS in VanillaJs/weather.py). */
export const FORECAST_DAYS = 14;

export interface CurrentWeather {
  city: string;
  /** Rounded temperature in the chosen units. */
  temperature: number;
  /** Rounded "feels like" temperature; null when not given. */
  feelsLike: number | null;
  unit: '°F' | '°C';
  description: string;
  emoji: string;
  /** Relative humidity, 0 to 100; null when not given. */
  humidity: number | null;
  /** Rounded, in windUnit; null when not given. */
  windSpeed: number | null;
  windUnit: 'mph' | 'km/h';
  /** When the backend last got it from Open-Meteo. */
  updatedAt: Date;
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
  /** Total rain and melted snow, in precipitationUnit; null when not given. */
  precipitationSum: number | null;
  precipitationUnit: 'in' | 'mm';
  /** Strongest wind of the day, rounded, in windUnit; null when not given. */
  windSpeedMax: number | null;
  windUnit: 'mph' | 'km/h';
  /** Local times, as ISO without an offset, e.g. "2026-12-17T07:12". */
  sunrise: string | null;
  sunset: string | null;
}

/** The current weather and the days ahead, from one request. */
interface WeatherReport {
  current: CurrentWeather;
  daily: DailyForecast[];
}

/** What /api/weather answers (VanillaJs/weather.py). Temperatures, wind and rain come in the units asked for. */
interface ForecastResponse {
  units: WeatherUnits;
  fetched_at: number;
  current: {
    temperature: number;
    apparent_temperature: number | null;
    weather_code: number;
    is_day: boolean;
    humidity: number | null;
    wind_speed: number | null;
  };
  daily: {
    date: string;
    weather_code: number;
    high: number;
    low: number;
    precipitation_chance: number | null;
    precipitation_sum: number | null;
    wind_speed_max: number | null;
    sunrise: string | null;
    sunset: string | null;
  }[];
}

const roundOrNull = (n: number | null | undefined) => (n == null ? null : Math.round(n));

@Injectable({ providedIn: 'root' })
export class WeatherService {
  private settings = inject(AppSettingsService);
  private api = inject(ApiClient);

  /** Whether the 14-day forecast dialog is open; any screen can open it. */
  readonly forecastOpen = signal(false);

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
        units,
      });
      if (location.timezone) query.set('timezone', location.timezone);
      const { current, daily, fetched_at } = await this.api.get<ForecastResponse>(`/api/weather?${query}`, {
        signal: abortSignal,
      });
      const unit = units === 'imperial' ? '°F' : '°C';
      const windUnit = units === 'imperial' ? 'mph' : 'km/h';
      return {
        current: {
          city: locationLabel(location),
          temperature: Math.round(current.temperature),
          feelsLike: roundOrNull(current.apparent_temperature),
          unit,
          ...describeWeather(current.weather_code, current.is_day),
          humidity: roundOrNull(current.humidity),
          windSpeed: roundOrNull(current.wind_speed),
          windUnit,
          updatedAt: new Date(fetched_at * 1000),
        },
        daily: daily.map((d) => ({
          date: d.date,
          high: Math.round(d.high),
          low: Math.round(d.low),
          unit,
          ...describeWeather(d.weather_code, true),
          precipitationChance: d.precipitation_chance,
          precipitationSum: d.precipitation_sum,
          precipitationUnit: units === 'imperial' ? 'in' : 'mm',
          windSpeedMax: roundOrNull(d.wind_speed_max),
          windUnit,
          sunrise: d.sunrise,
          sunset: d.sunset,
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
  searchCities(query: string, signal: AbortSignal): Promise<WeatherLocation[]> {
    return this.api.get<WeatherLocation[]>(`/api/weather/cities?${new URLSearchParams({ q: query })}`, { signal });
  }
}
