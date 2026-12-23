import { Component, computed, DestroyRef, effect, inject, linkedSignal, resource, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Chip } from '../../base-components/chip/chip';
import { Icon } from '../../icon';
import { CalendarEvent } from '../../models/calendar-event';
import { ApiClient } from '../../services/api-client';
import { FALLBACK_REFRESH_MS, LiveUpdatesService } from '../../services/live-updates.service';
import { AppSettingsService } from '../../services/app-settings.service';
import { CalendarState } from '../../services/calendar-state';
import { ProfileFilter } from '../../services/profile-filter.service';
import { WeatherService } from '../../services/weather.service';
import { isAllDay, parseEventDate, sameDay } from '../../utils/date-utils';
import { deviceTimeZone, timeFormatter } from '../../utils/time-utils';
import { EventFormDialog } from '../event-form-dialog/event-form-dialog';
import { EventPeople } from '../event-people/event-people';

/** How many days get a tile of their own; the eighth tile sums up the days after. */
const DAYS = 7;
/** How many of the following week's events the last tile lists before "+N more". */
const NEXT_WEEK_ROWS = 6;
/** After this long on another week, the panel goes back to this one: Home should show what's coming up. */
const SNAP_BACK_MS = 5 * 60_000;

const WEEKDAY = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const MONTH_DAY = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

interface DayEvent {
  ev: CalendarEvent;
  time: string;
}

const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

/**
 * The week at a glance, for Home: a tile for today and each of the six days after it, and an eighth tile listing
 * what comes in the week after that. The arrows move a week at a time, and Today comes back (as does leaving it alone
 * for a few minutes). Each day shows its forecast while it is within the weather's reach. Tapping an event opens it in
 * the event form; Add event makes a new one. Follows the calendar's profile Filter, and refreshes every minute.
 */
@Component({
  selector: 'hl-week-glance',
  imports: [Chip, EventFormDialog, EventPeople, Icon, RouterLink],
  templateUrl: './week-glance.html',
  styleUrl: './week-glance.scss',
})
export class WeekGlance {
  private readonly api = inject(ApiClient);
  private readonly calendar = inject(CalendarState);
  private readonly filter = inject(ProfileFilter);
  private readonly settings = inject(AppSettingsService);
  protected readonly weather = inject(WeatherService);

  /** How many weeks forward (or back, when negative) from this one the panel shows. */
  protected readonly offset = signal(0);

  protected readonly formOpen = signal(false);
  /** The event open in the form, or null when adding one. */
  protected readonly editing = signal<CalendarEvent | null>(null);
  /** The day a new event starts on. */
  protected readonly formDate = signal<Date | null>(null);

  /** Seven days from today (moved by whole weeks), and the 7 after: the day tiles and the next week's summary. */
  private readonly range = computed(
    () => {
      const start = addDays(this.calendar.today(), this.offset() * DAYS);
      return { start, end: addDays(start, DAYS * 2) };
    },
    { equal: (a, b) => a.start.getTime() === b.start.getTime() },
  );

  private readonly eventsRes = resource({
    params: () => this.range(),
    loader: ({ params, abortSignal }) => {
      const qs = new URLSearchParams({ start: params.start.toISOString(), end: params.end.toISOString() });
      return this.api.get<CalendarEvent[]>(`/api/events?${qs}`, { signal: abortSignal });
    },
  });

  // Keeps the last events on screen while the next load runs, or if it fails: a wall screen shouldn't go blank
  private readonly events = linkedSignal<CalendarEvent[] | undefined, CalendarEvent[]>({
    source: () => (this.eventsRes.hasValue() ? this.eventsRes.value() : undefined),
    computation: (value, previous) => value ?? previous?.value ?? [],
  });

  private readonly visible = computed(() =>
    this.events()
      .filter((ev) => this.filter.isEventVisible(ev))
      .sort(
        (a, b) =>
          Number(isAllDay(b)) - Number(isAllDay(a)) ||
          parseEventDate(a.start).getTime() - parseEventDate(b.start).getTime(),
      ),
  );

  private readonly formatter = computed(() => timeFormatter(deviceTimeZone(), this.settings.timeFormat()));

  /** "Dec 17 – 23", or "Dec 28 – Jan 3" across a month. */
  protected readonly rangeLabel = computed(() => this.label(this.range().start, addDays(this.range().start, DAYS - 1)));

  protected readonly days = computed(() => {
    const first = this.range().start;
    const today = this.calendar.today();
    return Array.from({ length: DAYS }, (_, i) => {
      const date = addDays(first, i);
      const events: DayEvent[] = this.on(date, addDays(date, 1)).map((ev) => ({ ev, time: this.timeOn(ev, date) }));
      return {
        date,
        name: WEEKDAY.format(date),
        today: sameDay(date, today),
        events,
        weather: this.weather.forDay(date),
      };
    });
  });

  /** The week after the tiles: each event once, on the first of its days that falls in that week. */
  protected readonly nextWeek = computed(() => {
    const start = addDays(this.range().start, DAYS);
    const end = addDays(start, DAYS);
    const rows = this.on(start, end).map((ev) => {
      const begins = parseEventDate(ev.start);
      return { ev, day: WEEKDAY.format(begins < start ? start : begins) };
    });
    return {
      label: this.label(start, addDays(end, -1)),
      count: rows.length,
      rows: rows.slice(0, NEXT_WEEK_ROWS),
      more: Math.max(0, rows.length - NEXT_WEEK_ROWS),
    };
  });

  constructor() {
    inject(LiveUpdatesService).on(['events', 'calendar_accounts', 'profiles', 'pending_events'], () =>
      this.eventsRes.reload(),
    );
    const timer = setInterval(() => this.eventsRes.reload(), FALLBACK_REFRESH_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));

    // Each move starts the wait over; the form being open holds it
    effect((onCleanup) => {
      if (this.offset() === 0 || this.formOpen()) return;
      const snap = setTimeout(() => this.offset.set(0), SNAP_BACK_MS);
      onCleanup(() => clearTimeout(snap));
    });
  }

  protected step(dir: 1 | -1) {
    this.offset.update((n) => n + dir);
  }

  protected add() {
    this.editing.set(null);
    this.formDate.set(this.calendar.today());
    this.formOpen.set(true);
  }

  protected edit(ev: CalendarEvent) {
    this.editing.set(ev);
    this.formOpen.set(true);
  }

  protected onSaved() {
    this.eventsRes.reload();
  }

  /** The event's own color, softened for the card behind its title. */
  protected tone(ev: CalendarEvent): string | null {
    return ev.colors?.[0] ?? ev.color ?? null;
  }

  private on(start: Date, end: Date): CalendarEvent[] {
    return this.visible().filter((ev) => parseEventDate(ev.start) < end && parseEventDate(ev.end) > start);
  }

  private label(start: Date, end: Date): string {
    return start.getMonth() === end.getMonth()
      ? `${MONTH_DAY.format(start)} – ${end.getDate()}`
      : `${MONTH_DAY.format(start)} – ${MONTH_DAY.format(end)}`;
  }

  /** "4:00 PM – 5:00 PM" on a one-day event; an event over several days shows where it starts or ends. */
  private timeOn(ev: CalendarEvent, day: Date): string {
    if (isAllDay(ev)) return 'All day';
    const start = parseEventDate(ev.start);
    const end = parseEventDate(ev.end);
    const f = this.formatter();
    // An event ending exactly at midnight belongs to the day before
    const lastDay = new Date(Math.max(start.getTime(), end.getTime() - 1));
    const startsToday = sameDay(start, day);
    const endsToday = sameDay(lastDay, day);
    if (startsToday && endsToday) return `${f.format(start)} – ${f.format(end)}`;
    if (startsToday) return `From ${f.format(start)}`;
    if (endsToday) return `Until ${f.format(end)}`;
    return 'All day';
  }
}
