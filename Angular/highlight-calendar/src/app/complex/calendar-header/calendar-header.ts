import { Component, computed, inject } from '@angular/core';
import { AvatarComponent, Button, DropDown, DropDownOption, Toggle } from '../../base-components';
import { CalendarState, ViewMode, ZOOM_MAX, ZOOM_MIN } from '../../services/calendar-state';
import { ProfileFilter } from '../../services/profile-filter.service';
import { ProfileService } from '../../services/profile.service';
import { DateLabel } from '../date-label/date-label';

/** The calendar's controls: view, profile filter, zoom,
 * and the date with its back and forward buttons.
 * Shown in the header bar. */
@Component({
  selector: 'hl-calendar-header',
  imports: [AvatarComponent, DropDown, Button, DateLabel, Toggle],
  templateUrl: './calendar-header.html',
  styleUrl: './calendar-header.scss',
})
export class CalendarHeader {
  protected state = inject(CalendarState);
  private profiles = inject(ProfileService);
  private filter = inject(ProfileFilter);

  protected readonly zoomMin = ZOOM_MIN;
  protected readonly zoomMax = ZOOM_MAX;
  /** The zoom as a percentage, on the button that sets it back to 100%. */
  protected readonly zoomPercent = computed(() => `${Math.round(this.state.zoom() * 100)}%`);

  protected viewOptions: DropDownOption[] = [
    { value: 'month', label: 'Month' },
    { value: 'week', label: 'Week' },
    { value: 'day', label: 'Day' },
  ];

  /** One row per profile in the Filter list. */
  protected profileOptions = computed<DropDownOption[]>(() =>
    this.profiles.profiles.value().map((p) => ({ value: String(p.id), label: p.name })),
  );
  /** Each profile by its id as a string (the option values), for its avatar in the Filter. */
  protected profileById = computed(() => new Map(this.profiles.profiles.value().map((p) => [String(p.id), p])));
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
