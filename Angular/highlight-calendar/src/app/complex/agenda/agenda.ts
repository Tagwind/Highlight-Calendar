import {
  booleanAttribute,
  Component,
  computed,
  DestroyRef,
  inject,
  input,
  linkedSignal,
  output,
  resource,
  signal,
} from '@angular/core';
import { Icon } from '../../icon';
import { CalendarEvent } from '../../models/calendar-event';
import { ApiClient } from '../../services/api-client';
import { LiveUpdatesService } from '../../services/live-updates.service';
import { AppSettingsService } from '../../services/app-settings.service';
import { CalendarState } from '../../services/calendar-state';
import { isAllDay, parseEventDate, sameDay } from '../../utils/date-utils';
import { deviceTimeZone, timeFormatter } from '../../utils/time-utils';

const REFRESH_MS = 60_000;
const DAY_LABEL = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

interface AgendaRow {
  ev: CalendarEvent;
  time: string;
}

interface AgendaDay {
  date: Date;
  label: string;
  today: boolean;
  rows: AgendaRow[];
}

/**
 * The calendar as a list, a day under the next, for a phone: each day's events in order with their times, all-day
 * ones first. An event over several days is listed on each of them. Loads its own events and refreshes every minute.
 *
 *   A week:          <hl-agenda [start]="sunday" [days]="7" showEmpty (picked)="edit($event)" />
 *   What's next:     <hl-agenda [start]="today" [days]="2" [limit]="3" upcoming (picked)="edit($event)" />
 */
@Component({
  selector: 'hl-agenda',
  imports: [Icon],
  templateUrl: './agenda.html',
  styleUrl: './agenda.scss',
})
export class Agenda {
  private readonly api = inject(ApiClient);
  private readonly calendar = inject(CalendarState);
  private readonly settings = inject(AppSettingsService);

  /** The first day listed. */
  readonly start = input.required<Date>();
  /** How many days are listed. */
  readonly days = input(7);
  /** At most this many events in all, the first ones; null for every one. */
  readonly limit = input<number | null>(null);
  /** Leaves off events that are already over, for a look at what comes next. */
  readonly upcoming = input(false, { transform: booleanAttribute });
  /** Lists days with nothing on them too, as "Nothing planned"; without it they are left out. */
  readonly showEmpty = input(false, { transform: booleanAttribute });
  /** Shown when there is nothing to list at all. */
  readonly emptyText = input('Nothing planned.');
  /** An event tapped. */
  readonly picked = output<CalendarEvent>();

  /** The time now, to the minute: what `upcoming` leaves off moves on with it. */
  private readonly now = signal(new Date());

  private readonly range = computed(
    () => {
      const start = this.start();
      return { start, end: addDays(start, this.days()) };
    },
    { equal: (a, b) => a.start.getTime() === b.start.getTime() && a.end.getTime() === b.end.getTime() },
  );

  private readonly eventsRes = resource({
    params: () => this.range(),
    loader: ({ params, abortSignal }) => {
      const qs = new URLSearchParams({ start: params.start.toISOString(), end: params.end.toISOString() });
      return this.api.get<CalendarEvent[]>(`/api/events?${qs}`, { signal: abortSignal });
    },
  });

  /** The last events loaded for these days, kept while the next load runs, so the list doesn't blink. */
  private readonly events = linkedSignal<{ range: unknown; value: CalendarEvent[] | undefined }, CalendarEvent[]>({
    source: () => ({ range: this.range(), value: this.eventsRes.hasValue() ? this.eventsRes.value() : undefined }),
    computation: (src, previous) =>
      src.value ?? (previous && previous.source.range === src.range ? previous.value : []),
  });

  protected readonly loaded = computed(() => this.eventsRes.hasValue() || this.eventsRes.status() === 'error');
  protected readonly failed = computed(() => this.eventsRes.status() === 'error' && !this.eventsRes.hasValue());

  private readonly formatter = computed(() => timeFormatter(deviceTimeZone(), this.settings.timeFormat()));

  private readonly sorted = computed(() =>
    [...this.events()].sort(
      (a, b) =>
        Number(isAllDay(b)) - Number(isAllDay(a)) ||
        parseEventDate(a.start).getTime() - parseEventDate(b.start).getTime(),
    ),
  );

  protected readonly list = computed<AgendaDay[]>(() => {
    const today = this.calendar.today();
    const now = this.now();
    const limit = this.limit();
    let left = limit ?? Infinity;
    const days: AgendaDay[] = [];
    for (let i = 0; i < this.days(); i++) {
      const date = addDays(this.range().start, i);
      const next = addDays(date, 1);
      const rows = this.sorted()
        .filter((ev) => parseEventDate(ev.start) < next && parseEventDate(ev.end) > date)
        .filter((ev) => !this.upcoming() || parseEventDate(ev.end) > now)
        .slice(0, Math.max(0, left))
        .map((ev) => ({ ev, time: this.timeOn(ev, date) }));
      left -= rows.length;
      if (!rows.length && !this.showEmpty()) continue;
      days.push({ date, label: this.dayLabel(date, today), today: sameDay(date, today), rows });
    }
    return days;
  });

  protected readonly nothing = computed(() => this.list().every((d) => !d.rows.length));

  constructor() {
    inject(LiveUpdatesService).on(['events', 'calendar_accounts', 'profiles', 'pending_events'], () => this.reload());
    const timer = setInterval(() => {
      this.now.set(new Date());
      this.eventsRes.reload();
    }, REFRESH_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  /** Loads the events again, e.g. after one was added or changed. */
  reload() {
    this.now.set(new Date());
    this.eventsRes.reload();
  }

  /** The event's color, for the bar beside it; none for an event without one (outlined). */
  protected tone(ev: CalendarEvent): string | null {
    return ev.colors?.[0] ?? ev.color ?? null;
  }

  private dayLabel(date: Date, today: Date): string {
    if (sameDay(date, today)) return 'Today';
    if (sameDay(date, addDays(today, 1))) return 'Tomorrow';
    return DAY_LABEL.format(date);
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
