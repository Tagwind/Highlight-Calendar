import { computed, inject, Injectable, signal } from '@angular/core';
import { sameDay, stripTime } from '../utils/date-utils';
import { CalendarState } from './calendar-state';

/**
 * Which day the task screen shows. It starts on today and follows today past midnight; the header bar's back and
 * forward buttons and date picker move it to other days.
 */
@Injectable({ providedIn: 'root' })
export class TaskDay {
  private readonly calendar = inject(CalendarState);

  /** A day chosen by the person. Null means today, whichever day that is. */
  private readonly picked = signal<Date | null>(null);

  readonly date = computed(() => this.picked() ?? this.calendar.today());
  readonly isToday = computed(() => this.picked() === null);

  /** One day back (-1) or forward (1). */
  step(dir: 1 | -1) {
    const d = this.date();
    this.set(new Date(d.getFullYear(), d.getMonth(), d.getDate() + dir));
  }

  pick(date: Date) {
    this.set(stripTime(date));
  }

  today() {
    this.picked.set(null);
  }

  private set(date: Date) {
    this.picked.set(sameDay(date, this.calendar.today()) ? null : date);
  }
}
