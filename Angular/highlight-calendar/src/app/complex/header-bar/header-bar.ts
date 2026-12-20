import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { filter, map } from 'rxjs';
import { AvatarComponent, Button, Chip, DropDown, DropDownOption, Toggle } from '../../base-components';
import { AppSettingsService } from '../../services/app-settings.service';
import { ProfileService } from '../../services/profile.service';
import { TaskDay } from '../../services/task-day';
import { TaskProfileFilter } from '../../services/task-profile-filter';
import { WeatherService } from '../../services/weather.service';
import { timeFormatter } from '../../utils/time-utils';
import { CalendarHeader } from '../calendar-header/calendar-header';
import { DateLabel } from '../date-label/date-label';
import { MajorEventChip } from '../major-event-chip/major-event-chip';
import { ReviewChip } from '../review-chip/review-chip';
import { TimerChips } from '../timer-chips/timer-chips';
import { WeatherForecast } from '../weather-forecast/weather-forecast';

@Component({
  selector: 'hl-header-bar',
  imports: [
    AvatarComponent,
    Button,
    CalendarHeader,
    Chip,
    DateLabel,
    DropDown,
    MajorEventChip,
    ReviewChip,
    TimerChips,
    Toggle,
    WeatherForecast,
  ],
  templateUrl: './header-bar.html',
  styleUrl: './header-bar.scss',
})
export class HeaderBar {
  protected settings = inject(AppSettingsService);
  protected weather = inject(WeatherService);
  protected taskDay = inject(TaskDay);
  private profiles = inject(ProfileService);
  private taskFilter = inject(TaskProfileFilter);
  private router = inject(Router);

  /** The current route's path, without query or hash. */
  private path = toSignal(
    this.router.events.pipe(
      filter((e) => e instanceof NavigationEnd),
      map(() => this.pathOf(this.router.url)),
    ),
    { initialValue: this.pathOf(this.router.url) },
  );
  /** On the task screen the right side has back and forward buttons for its day. */
  protected onTasks = computed(() => this.path() === '/tasks');
  /** On the calendar screen the right side has the calendar's controls. */
  protected onCalendar = computed(() => this.path() === '/calendar');
  /** On Home the right side counts down to the next major event. */
  protected onHome = computed(() => this.path() === '/home');

  private now = signal(new Date());
  private formatter = computed(() => timeFormatter(this.settings.effectiveTimeZone(), this.settings.timeFormat()));
  /** The clock text, in the zone and 12/24-hour style chosen in Settings. */
  protected time = computed(() => this.formatter().format(this.now()));

  /** One row per profile in the task screen's Filter list. */
  protected profileOptions = computed<DropDownOption[]>(() =>
    this.profiles.profiles.value().map((p) => ({ value: String(p.id), label: p.name })),
  );
  protected visibleProfileIds = computed(() => this.taskFilter.visibleIds().map(String));

  protected profileFor(value: unknown) {
    return this.profiles.profiles.value().find((p) => String(p.id) === String(value));
  }

  protected firstLetter(name: string) {
    return name.trim().charAt(0).toUpperCase();
  }

  protected onFilterChange(v: string | string[] | null) {
    if (!Array.isArray(v)) return;
    this.taskFilter.showOnly(
      new Set(v.map(Number)),
      this.profiles.profiles.value().map((p) => p.id),
    );
  }

  private pathOf(url: string) {
    return url.split(/[?#]/)[0];
  }

  constructor() {
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      this.now.set(new Date());
      // Wake up just after the minute changes, so the clock is never a minute behind
      timer = setTimeout(tick, 60_000 - (Date.now() % 60_000) + 50);
    };
    tick();
    inject(DestroyRef).onDestroy(() => clearTimeout(timer));
  }
}
