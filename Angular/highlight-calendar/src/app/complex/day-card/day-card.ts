import { Component, booleanAttribute, computed, inject, input } from '@angular/core';
import { Card } from '../../base-components/card/card';
import { CalendarState } from '../../services/calendar-state';
import { sameDay } from '../../utils/date-utils';

@Component({
  selector: 'hl-day-card',
  imports: [Card],
  templateUrl: './day-card.html',
  styleUrl: './day-card.scss',
  host: { '[class.dim]': 'dim()', '[class.selected]': 'selected()', '[attr.aria-selected]': 'selected()' },
})
export class DayCard {
  date = input<Date | null>(null);
  dim = input(false, { transform: booleanAttribute });
  /** The day picked in the month grid: outlined. */
  selected = input(false, { transform: booleanAttribute });

  private state = inject(CalendarState);

  protected isToday = computed(() => {
    const d = this.date();
    return !!d && sameDay(d, this.state.today());
  });
}
