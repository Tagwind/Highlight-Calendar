import { Component, inject } from '@angular/core';
import { AppSettingsService } from '../../services/app-settings.service';
import { CalendarState, ViewMode } from '../../services/calendar-state';
import { DropDown, DropDownOption, Button } from '../../base-components';
import { DateLabel } from '../date-label/date-label';

@Component({
  selector: 'hl-header-bar',
  imports: [DropDown, Button, DateLabel],
  templateUrl: './header-bar.html',
  styleUrl: './header-bar.scss',
})
export class HeaderBar {
  protected state = inject(CalendarState);
  protected settings = inject(AppSettingsService);

  protected viewOptions: DropDownOption[] = [
    { value: 'month', label: 'Month' },
    { value: 'week', label: 'Week' },
    { value: 'day', label: 'Day' },
  ];

  protected onViewChange(v: string | string[] | null) {
    if (typeof v === 'string') this.state.setView(v as ViewMode);
  }
}
