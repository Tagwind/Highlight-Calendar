import { Injectable, signal } from '@angular/core';
import { sameDay, stripTime, weekRange } from '../utils/date-utils';

export type ViewMode = 'month' | 'week' | 'day';

@Injectable({ providedIn: 'root' })
export class CalendarState {
  readonly view = signal<ViewMode>('month');
  readonly date = signal<Date>(new Date());
  readonly today = signal(stripTime(new Date()), { equal: sameDay });

  constructor() {
    // keeps "today" right on a kiosk that stays open past midnight
    setInterval(() => this.today.set(stripTime(new Date())), 60_000);
  }

  // Switching views snaps to today if we're in the current month,
  // otherwise to the 1st of the browsed month (same rule as the original)
  setView(view: ViewMode) {
    const today = new Date();
    const d = this.date();
    const sameMonth = d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth();
    this.date.set(sameMonth ? today : new Date(d.getFullYear(), d.getMonth(), 1));
    this.view.set(view);
  }

  step(dir: 1 | -1) {
    const d = this.date();
    switch (this.view()) {
      case 'month': {
        // Clamp the day so Jan 31 + 1 month lands on Feb 28, not Mar 3
        const first = new Date(d.getFullYear(), d.getMonth() + dir, 1);
        const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
        this.date.set(new Date(first.getFullYear(), first.getMonth(), Math.min(d.getDate(), last)));
        break;
      }
      case 'week':
        this.date.set(new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7 * dir));
        break;
      case 'day':
        this.date.set(new Date(d.getFullYear(), d.getMonth(), d.getDate() + dir));
        break;
    }
  }

  // A date picked in the date label; in week mode, use the week's Sunday
  pick(d: Date) {
    this.date.set(this.view() === 'week' ? weekRange(d).start : d);
  }

  openDay(date: Date) {
    this.view.set('day');
    this.date.set(stripTime(date));
  }
}
