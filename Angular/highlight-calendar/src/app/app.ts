import { Component, inject, signal } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { ThemeService } from './services/theme.service';
import { Card } from './base-components/card/card';
import { Button } from './base-components/button/button';
import { DropDownOption, DropDown } from './base-components/drop-down/drop-down'
import { Dialog } from './base-components/dialog/dialog';
import { DayCard } from './complex/day-card/day-card';
import { DateLabel } from './complex/date-label/date-label';
import { HeaderBar } from './complex/header-bar/header-bar';
import { CalendarState } from './services/calendar-state';


@Component({
  imports: [RouterOutlet, Button, Card, DropDown, Dialog, DayCard, DateLabel, HeaderBar],
  selector: 'app-root',
  styleUrl: './app.scss',
  templateUrl: './app.html',
})
export class App {
  protected readonly title = signal('highlight-calendar');
  private theme = inject(ThemeService);
  count = signal(0);



  //drop down test
  views: DropDownOption[] = [
    { value: 'month', label: 'Month' }, { value: 'week', label: 'Week' }, { value: 'day', label: 'Day' },
  ];
  fruits: DropDownOption[] = [
    { value: '1', label: 'Apple', icon: '🍎' }, { value: '2', label: 'Banana', icon: '🍌' },
    { value: '3', label: 'Grapes', icon: '🍇', disabled: true }, { value: '4', label: 'Pear' },
  ];
  view = signal<string | string[] | null>('month');
  picked = signal<string | string[] | null>(null);

  dialogOpen = signal(false);

  today = new Date();
  otherDay = new Date(2026, 11, 25);


  dateValue = signal(new Date());

  state = inject(CalendarState);
}
