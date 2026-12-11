import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { AppSettingsService } from '../../services/app-settings.service';
import { WeatherService } from '../../services/weather.service';
import { CalendarState, ViewMode } from '../../services/calendar-state';
import { DropDown, DropDownOption, Button, Toggle } from '../../base-components';
import { ProfileFilter } from '../../services/profile-filter.service';
import { ProfileService } from '../../services/profile.service';
import { DateLabel } from '../date-label/date-label';
import { timeFormatter } from '../../utils/time-utils';

@Component({
  selector: 'hl-header-bar',
  imports: [DropDown, Button, DateLabel, Toggle],
  templateUrl: './header-bar.html',
  styleUrl: './header-bar.scss',
})
export class HeaderBar {
  protected state = inject(CalendarState);
  protected settings = inject(AppSettingsService);
  protected weather = inject(WeatherService);
  private profiles = inject(ProfileService);
  private filter = inject(ProfileFilter);

  private now = signal(new Date());
  private formatter = computed(() => timeFormatter(this.settings.effectiveTimeZone(), this.settings.timeFormat()));
  /** The clock text, in the zone and 12/24-hour style chosen in Settings. */
  protected time = computed(() => this.formatter().format(this.now()));

  protected viewOptions: DropDownOption[] = [
    { value: 'month', label: 'Month' },
    { value: 'week', label: 'Week' },
    { value: 'day', label: 'Day' },
  ];

  /** One row per profile in the Filter list. */
  protected profileOptions = computed<DropDownOption[]>(() =>
    this.profiles.profiles.value().map((p) => ({ value: String(p.id), label: p.name })),
  );
  protected visibleProfileIds = computed(() => this.filter.visibleIds().map(String));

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

  protected onFilterChange(v: string | string[] | null) {
    if (!Array.isArray(v)) return;
    this.filter.showOnly(
      new Set(v.map(Number)),
      this.profiles.profiles.value().map((p) => p.id),
    );
  }

  protected onViewChange(v: string | string[] | null) {
    if (typeof v === 'string') this.state.setView(v as ViewMode);
  }
}
