import { Component, computed, inject } from '@angular/core';
import { Button, Dialog } from '../../base-components';
import { AppSettingsService } from '../../services/app-settings.service';
import { DailyForecast, WeatherService } from '../../services/weather.service';
import { parseISO } from '../../utils/date-utils';
import { timeFormatter } from '../../utils/time-utils';

/** One row of the list, with where its low-to-high bar sits on the shared scale (percentages of the track). */
interface ForecastRow {
  day: DailyForecast;
  name: string;
  date: string;
  today: boolean;
  barLeft: number;
  barWidth: number;
  /** Where the bar's colors start, so every bar shows its own slice of the one cold-to-hot gradient. */
  barOffset: number;
  /** Today's row only: where the current temperature falls on the track. */
  nowAt: number | null;
  details: string;
}

const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const monthDay = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

/**
 * The current weather and the 14-day forecast, in a dialog. Opened with WeatherService.forecastOpen, e.g. by the
 * header's weather chip. Each day's bar runs from its low to its high on one scale shared by all the days, so a
 * cold snap or a warm spell stands out at a glance.
 *   <hl-weather-forecast />
 */
@Component({
  selector: 'hl-weather-forecast',
  imports: [Button, Dialog],
  templateUrl: './weather-forecast.html',
  styleUrl: './weather-forecast.scss',
})
export class WeatherForecast {
  protected readonly weather = inject(WeatherService);
  private readonly settings = inject(AppSettingsService);

  private readonly clock = computed(() => timeFormatter(this.settings.effectiveTimeZone(), this.settings.timeFormat()));
  // Sunrise and sunset come as the city's own wall-clock time, so they are formatted as UTC to keep them as given
  private readonly wallClock = computed(() => timeFormatter('UTC', this.settings.timeFormat()));

  protected readonly today = computed(() => this.weather.daily()[0] ?? null);

  protected readonly updated = computed(() => {
    const current = this.weather.current();
    return current ? this.clock().format(current.updatedAt) : null;
  });

  protected readonly rows = computed<ForecastRow[]>(() => {
    const days = this.weather.daily();
    const current = this.weather.current();
    if (!days.length) return [];
    const temps = days.flatMap((d) => [d.low, d.high]);
    if (current) temps.push(current.temperature);
    const min = Math.min(...temps);
    const span = Math.max(Math.max(...temps) - min, 1);
    const at = (t: number) => ((t - min) / span) * 100;

    return days.map((day, i) => {
      const barLeft = at(day.low);
      const barWidth = Math.max(at(day.high) - barLeft, 2);
      const date = parseISO(day.date);
      return {
        day,
        name: i === 0 ? 'Today' : date ? weekday.format(date) : day.date,
        date: date ? monthDay.format(date) : '',
        today: i === 0,
        barLeft,
        barWidth,
        barOffset: barWidth >= 100 ? 0 : (barLeft / (100 - barWidth)) * 100,
        nowAt: i === 0 && current ? Math.min(Math.max(at(current.temperature), barLeft), barLeft + barWidth) : null,
        details: this.details(day),
      };
    });
  });

  /** A wall-clock time such as "2026-12-17T07:12" shown in the clock style chosen in Settings. */
  protected time(iso: string | null): string | null {
    const match = iso?.match(/T(\d{2}):(\d{2})/);
    if (!match) return null;
    return this.wallClock().format(new Date(Date.UTC(2000, 0, 1, Number(match[1]), Number(match[2]))));
  }

  private details(day: DailyForecast): string {
    const parts = [`${day.description}, high ${day.high}${day.unit}, low ${day.low}${day.unit}`];
    if (day.precipitationChance != null) parts.push(`${day.precipitationChance}% chance of rain or snow`);
    if (day.precipitationSum) parts.push(`${day.precipitationSum} ${day.precipitationUnit} expected`);
    if (day.windSpeedMax != null) parts.push(`wind up to ${day.windSpeedMax} ${day.windUnit}`);
    return parts.join(', ');
  }
}
