import { Component, computed, inject, signal, viewChild } from '@angular/core';
import { FloatingActionButton } from '../../base-components';
import { Agenda } from '../../complex/agenda/agenda';
import { EventFormDialog } from '../../complex/event-form-dialog/event-form-dialog';
import { Icon } from '../../icon';
import { CalendarEvent } from '../../models';
import { CalendarState } from '../../services';
import { sameDay, weekRange } from '../../utils/date-utils';

const MONTH_DAY = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

/**
 * The companion app's calendar: a week as a list, a day under the next, moved a week at a time. Tapping an event
 * opens it in the event form, to change or delete; + adds one (on today, or the first day of another week).
 */
@Component({
  imports: [Agenda, EventFormDialog, FloatingActionButton, Icon],
  selector: 'hl-companion-calendar',
  styleUrl: './companion-calendar.scss',
  templateUrl: './companion-calendar.html',
})
export class CompanionCalendar {
  private readonly calendar = inject(CalendarState);

  /** The Sunday the week shown starts on. */
  protected readonly weekStart = signal(weekRange(new Date()).start);
  protected readonly isThisWeek = computed(() => sameDay(this.weekStart(), weekRange(this.calendar.today()).start));

  protected readonly weekLabel = computed(() => {
    const start = this.weekStart();
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6);
    return start.getMonth() === end.getMonth()
      ? `${MONTH_DAY.format(start)} – ${end.getDate()}`
      : `${MONTH_DAY.format(start)} – ${MONTH_DAY.format(end)}`;
  });

  protected readonly formOpen = signal(false);
  /** The event open in the form, or null when adding one. */
  protected readonly editing = signal<CalendarEvent | null>(null);
  protected readonly formDate = signal<Date | null>(null);

  private readonly agenda = viewChild.required(Agenda);

  protected moveWeek(weeks: number) {
    const s = this.weekStart();
    this.weekStart.set(new Date(s.getFullYear(), s.getMonth(), s.getDate() + weeks * 7));
  }

  protected thisWeek() {
    this.weekStart.set(weekRange(this.calendar.today()).start);
  }

  protected add() {
    this.editing.set(null);
    this.formDate.set(this.isThisWeek() ? this.calendar.today() : this.weekStart());
    this.formOpen.set(true);
  }

  protected edit(ev: CalendarEvent) {
    this.editing.set(ev);
    this.formOpen.set(true);
  }

  protected onSaved() {
    this.agenda().reload();
  }
}
