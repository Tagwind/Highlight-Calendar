import { Component, booleanAttribute, computed, input } from '@angular/core';
import { Card } from '../../base-components/card/card';

@Component({
  selector: 'hl-day-card',
  imports: [Card],
  templateUrl: './day-card.html',
  styleUrl: './day-card.scss',
  host: { '[class.dim]': 'dim()' },
})
export class DayCard {
  date = input<Date | null>(null);
  dim = input(false, { transform: booleanAttribute });

  protected isToday = computed(() => {
    const d = this.date();
    if (!d) return false;
    const t = new Date();
    return d.getDate() === t.getDate()
      && d.getMonth() === t.getMonth()
      && d.getFullYear() === t.getFullYear();
  });
}