import { Component, computed, inject } from '@angular/core';
import { Button, DropDown, DropDownOption, Toggle } from '../../base-components';
import { CalendarState, ViewMode } from '../../services/calendar-state';
import { ProfileFilter } from '../../services/profile-filter.service';
import { ProfileService } from '../../services/profile.service';
import { Countdown } from '../countdown/countdown';
import { DateLabel } from '../date-label/date-label';

/** The calendar's controls: view, profile filter, and the date with its back and forward buttons. */
@Component({
  selector: 'hl-calendar-header',
  imports: [DropDown, Button, DateLabel, Toggle, Countdown],
  templateUrl: './calendar-header.html',
  styleUrl: './calendar-header.scss',
})
export class CalendarHeader {
  protected state = inject(CalendarState);
  private profiles = inject(ProfileService);
  private filter = inject(ProfileFilter);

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
