import { Component, DestroyRef, computed, inject, linkedSignal, resource } from '@angular/core';
import { CalendarState } from '../../services/calendar-state';
import { CalendarEvent } from '../../models/calendar-event';
import { isAllDay, parseEventDate, sameDay, stripTime, weekRange } from '../../utils/date-utils';
import { DayCard } from '../../complex/day-card/day-card';

const HOUR_HEIGHT = 60; // px, must match .time-slot height in the SCSS
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const HOURS = Array.from({ length: 24 }, (_, h) => h);
const HOUR_LABELS = HOURS.map(h => `${h === 0 ? 12 : h > 12 ? h - 12 : h} ${h < 12 ? 'am' : 'pm'}`);

@Component({
  selector: 'hl-calendar',
  imports: [DayCard],
  templateUrl: './calendar.html',
  styleUrl: './calendar.scss',
})
export class Calendar {
  protected state = inject(CalendarState);
  protected readonly dayNames = DAY_NAMES;
  protected readonly hours = HOURS;
  protected readonly hourLabels = HOUR_LABELS;

  // ---- Month grid (same week-count rule as the original) ----
  private monthGrid = computed(() => {
    const d = this.state.date();
    const year = d.getFullYear();
    const month = d.getMonth();
    const startOffset = new Date(year, month, 1).getDay();
    const totalDays = new Date(year, month + 1, 0).getDate();
    const totalCells = startOffset + totalDays;
    const weeks = Math.ceil(totalCells / 7) + (totalCells % 7 === 0 ? 1 : 0);
    return {
      year, month, weeks, startOffset,
      start: new Date(year, month, 1 - startOffset),
      end: new Date(year, month, 1 - startOffset + weeks * 7),
    };
  });

  // ---- Visible range -> drives the fetch ----
  private range = computed(() => {
    const d = this.state.date();
    switch (this.state.view()) {
      case 'day': {
        const start = stripTime(d);
        return { start, end: new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1) };
      }
      case 'week': {
        const start = weekRange(d).start;
        return { start, end: new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7) };
      }
      default: {
        const g = this.monthGrid();
        return { start: g.start, end: g.end };
      }
    }
  }, { equal: (a, b) => a.start.getTime() === b.start.getTime() && a.end.getTime() === b.end.getTime() });

  // ---- Events ----
  private eventsRes = resource({
    params: () => this.range(),
    loader: async ({ params, abortSignal }): Promise<CalendarEvent[]> => {
      const qs = new URLSearchParams({
        start: params.start.toISOString(),
        end: params.end.toISOString(),
      });
      try {
        const res = await fetch(`/api/events?${qs}`, { signal: abortSignal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await res.json();
      } catch (err) {
        if (!abortSignal.aborted) console.error('Failed to load events:', err);
        return [];
      }
    },
  });

  // Keep showing the previous events while the next range loads (no blank flash)
  private events = linkedSignal<CalendarEvent[] | undefined, CalendarEvent[]>({
    source: () => this.eventsRes.value(),
    computation: (value, previous) => value ?? previous?.value ?? [],
  });

  constructor() {
    // Kiosk auto-refresh, same 1-minute cadence as the original
    const timer = setInterval(() => this.eventsRes.reload(), 60_000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  private eventsOn(date: Date): CalendarEvent[] {
    const dayStart = stripTime(date);
    const dayEnd = new Date(dayStart.getFullYear(), dayStart.getMonth(), dayStart.getDate() + 1);
    return this.events().filter(ev =>
      parseEventDate(ev.start) < dayEnd && parseEventDate(ev.end) > dayStart);
  }

  // ---- Template data ----
  protected gridClass = computed(() => `${this.state.view()}-view`);

  protected monthRows = computed(() =>
    this.state.view() === 'month' ? `repeat(${this.monthGrid().weeks}, 1fr)` : null);

  protected monthCells = computed(() => {
    const g = this.monthGrid();
    return Array.from({ length: g.weeks * 7 }, (_, i) => {
      const date = new Date(g.year, g.month, 1 - g.startOffset + i);
      return { date, dim: date.getMonth() !== g.month, events: this.eventsOn(date) };
    });
  });

  protected timeColumns = computed(() => {
    const d = this.state.date();
    const today = this.state.today();
    let days: Date[];
    if (this.state.view() === 'day') {
      days = [stripTime(d)];
    } else {
      const first = weekRange(d).start;
      days = Array.from({ length: 7 }, (_, i) =>
        new Date(first.getFullYear(), first.getMonth(), first.getDate() + i));
    }
    return days.map(date => {
      const events = this.eventsOn(date);
      return {
        date,
        today: sameDay(date, today),
        allDay: events.filter(isAllDay),
        blocks: this.blocksFor(date, events.filter(ev => !isAllDay(ev))),
      };
    });
  });

  protected hasAllDay = computed(() => this.timeColumns().some(c => c.allDay.length > 0));

  private blocksFor(date: Date, events: CalendarEvent[]) {
    const dayStart = stripTime(date).getTime();
    return events.map(ev => {
      const startMin = Math.max(0, (parseEventDate(ev.start).getTime() - dayStart) / 60000);
      const endMin = Math.min(24 * 60, (parseEventDate(ev.end).getTime() - dayStart) / 60000);
      const duration = Math.max(15, endMin - startMin);
      return { ev, top: (startMin / 60) * HOUR_HEIGHT, height: (duration / 60) * HOUR_HEIGHT };
    });
  }
}