import { Component, computed, effect, inject, resource, signal } from '@angular/core';
import { DropDown, DropDownOption, Toggle } from '../../../base-components';
import { locationKey, locationLabel, WeatherLocation } from '../../../models/weather';
import { AppSettingsService } from '../../../services';
import { WeatherService } from '../../../services/weather.service';

const MIN_CITY_LETTERS = 2; // Open-Meteo returns nothing for shorter searches
const CITY_SEARCH_DELAY_MS = 300;

function toCityOption(city: WeatherLocation): DropDownOption {
  return { value: locationKey(city), label: locationLabel(city) };
}

/** The weather in the header: on or off, the city and the units. Settings › General, and the setup wizard. */
@Component({
  selector: 'hl-weather-panel',
  imports: [DropDown, Toggle],
  templateUrl: './weather-panel.html',
  styleUrl: './weather-panel.scss',
})
export class WeatherPanel {
  protected readonly appSettings = inject(AppSettingsService);
  private readonly weather = inject(WeatherService);

  // City search: [(query)] is what's typed in the drop-down; the lookup waits for a pause in typing
  protected cityQuery = signal('');
  private debouncedQuery = signal('');
  private lastResults = signal<WeatherLocation[]>([]);
  private cityResults = resource({
    params: () => (this.debouncedQuery().length >= MIN_CITY_LETTERS ? this.debouncedQuery() : undefined),
    loader: ({ params, abortSignal }) => this.weather.searchCities(params, abortSignal),
  });

  protected readonly unitOptions: DropDownOption[] = [
    { value: 'imperial', label: 'Imperial (°F)' },
    { value: 'metric', label: 'Metric (°C)' },
  ];

  protected cityValue = computed(() => {
    const saved = this.appSettings.weatherLocation();
    return saved ? locationKey(saved) : null;
  });

  protected cityOptions = computed<DropDownOption[]>(() => {
    const typed = this.cityQuery().trim();
    if (typed.length >= MIN_CITY_LETTERS) return this.lastResults().map(toCityOption);
    // Nothing typed yet: the list holds the current city so it shows as selected
    const saved = this.appSettings.weatherLocation();
    return saved && !typed ? [toCityOption(saved)] : [];
  });

  protected cityLoading = computed(() => {
    const typed = this.cityQuery().trim();
    return typed.length >= MIN_CITY_LETTERS && (typed !== this.debouncedQuery() || this.cityResults.isLoading());
  });

  protected cityEmptyText = computed(() => {
    if (this.cityQuery().trim().length < MIN_CITY_LETTERS) return 'Type at least 2 letters';
    return this.cityResults.error() ? 'Couldn’t reach the city search' : 'No cities found';
  });

  constructor() {
    effect((onCleanup) => {
      const typed = this.cityQuery().trim();
      const timer = setTimeout(() => this.debouncedQuery.set(typed), typed ? CITY_SEARCH_DELAY_MS : 0);
      onCleanup(() => clearTimeout(timer));
    });
    // Keep the previous results on screen while the next lookup runs
    effect(() => {
      if (this.debouncedQuery().length < MIN_CITY_LETTERS) this.lastResults.set([]);
      else if (this.cityResults.hasValue()) this.lastResults.set(this.cityResults.value());
    });
  }

  protected onCity(value: string | string[] | null) {
    if (typeof value !== 'string') return;
    const city = this.lastResults().find((c) => locationKey(c) === value);
    if (city) this.appSettings.setWeatherLocation(city);
  }

  protected onUnits(value: string | string[] | null) {
    if (value === 'imperial' || value === 'metric') this.appSettings.setWeatherUnits(value);
  }
}
