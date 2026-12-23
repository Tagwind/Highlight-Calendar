import {
  Component,
  DestroyRef,
  afterRenderEffect,
  ElementRef,
  computed,
  effect,
  inject,
  linkedSignal,
  resource,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { ApiClient } from '../../services/api-client';
import { FALLBACK_REFRESH_MS, LiveUpdatesService } from '../../services/live-updates.service';
import { CalendarState } from '../../services/calendar-state';
import { ProfileFilter } from '../../services/profile-filter.service';
import { CalendarEvent } from '../../models/calendar-event';
import { isAllDay, parseEventDate, sameDay, stripTime, weekRange } from '../../utils/date-utils';
import { DayCard, EventFormDialog, EventPeople } from '../../complex';
import { Countdown } from '../../complex/countdown/countdown';
import { MajorEventChip } from '../../complex/major-event-chip/major-event-chip';
import { FloatingActionButton } from '../../base-components';

const HOUR_HEIGHT = 60; // px at normal zoom; the SCSS sizes the hour rows from --hour-height
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const HOURS = Array.from({ length: 24 }, (_, h) => h);
const HOUR_LABELS = HOURS.map((h) => `${h === 0 ? 12 : h > 12 ? h - 12 : h} ${h < 12 ? 'am' : 'pm'}`);
const TIME_FORMAT = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const GRID_GAP = 8; // must match .calendar-grid gap
const CELL_CHROME = 62; // day card padding + date header + spacing, in px at normal zoom
const CHIP_HEIGHT = 22; // one event chip including its margin, in px at normal zoom
const MIN_BLOCK_MIN = 15; // shortest a block is drawn, in minutes
const PHONE_QUERY = '(max-width: 600px)'; // at or below this width the month grid opens the day instead
const RECENTER_IDLE_MS = 3 * 60_000; // the day and week views scroll back to the current time after this long untouched

@Component({
  selector: 'hl-calendar',
  imports: [Countdown, DayCard, EventFormDialog, EventPeople, FloatingActionButton, MajorEventChip],
  templateUrl: './calendar.html',
  styleUrl: './calendar.scss',
})
export class Calendar {
  protected state = inject(CalendarState);
  protected readonly addOpen = signal(false);
  /** The event open in the form, or null when adding a new one. */
  protected readonly editing = signal<CalendarEvent | null>(null);
  /** The day a new event starts on: the one selected in the month grid, else the day being viewed. */
  protected readonly formDate = signal<Date | null>(null);
  /** True on phone-sized screens, where month events are not clickable and a tap opens the day. */
  protected readonly isPhone = signal(window.matchMedia(PHONE_QUERY).matches);
  protected readonly dayNames = DAY_NAMES;
  protected readonly hours = HOURS;
  protected readonly hourLabels = HOUR_LABELS;
  /** The current time, ticking so the now line in the day and week views keeps moving. */
  private readonly now = signal(new Date());
  /**
   * How much bigger the text is drawn. Day and week zoom into the time only: the hours (and the events in them) grow
   * or shrink, the text stays its normal size. In the month the text grows, but less than the weeks do, so a
   * zoomed-in month shows more events a day, not just the same ones bigger.
   */
  protected readonly textZoom = computed(() => (this.state.view() === 'month' ? Math.sqrt(this.state.zoom()) : 1));
  /** One hour of the day and week views, in px: taller as the calendar zooms in. */
  protected readonly hourHeight = computed(() => HOUR_HEIGHT * this.state.zoom());
  /** How far down the time grid the now line sits, in px. */
  protected readonly nowTop = computed(() => {
    const n = this.now();
    return ((n.getHours() * 60 + n.getMinutes() + n.getSeconds() / 60) / 60) * this.hourHeight();
  });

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
      year,
      month,
      weeks,
      startOffset,
      start: new Date(year, month, 1 - startOffset),
      end: new Date(year, month, 1 - startOffset + weeks * 7),
    };
  });

  // ---- Visible range -> drives the fetch ----
  private range = computed(
    () => {
      const d = this.state.date();
      switch (this.state.view()) {
        case 'day': {
          const start = stripTime(d);
          return {
            start,
            end: new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1),
          };
        }
        case 'week': {
          const start = weekRange(d).start;
          return {
            start,
            end: new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7),
          };
        }
        default: {
          const g = this.monthGrid();
          return { start: g.start, end: g.end };
        }
      }
    },
    {
      equal: (a, b) => a.start.getTime() === b.start.getTime() && a.end.getTime() === b.end.getTime(),
    },
  );
  private view = viewChild<ElementRef<HTMLElement>>('view');
  private grid = viewChild<ElementRef<HTMLElement>>('grid');
  private gridHeight = signal(0);
  private timeBody = viewChild<ElementRef<HTMLElement>>('timeBody');
  /** When someone last touched the time grid (scrolled, tapped, clicked), for the idle re-centre. */
  private lastGridTouch = 0;
  /** The time of day in the middle of the time grid, in hours: kept there when zooming. */
  private gridMiddle = 12;
  /** What the time grid last showed, so a zoom (and only a zoom) keeps the same time in the middle. */
  private shown = { el: null as HTMLElement | null, view: '', date: 0 };
  /**
   * A month week's height in px when zoomed in, so the weeks grow and the month scrolls; null at normal size or
   * below, where the weeks share the room.
   */
  private monthRowHeight = computed(() => {
    const zoom = this.state.zoom();
    if (zoom <= 1 || !this.gridHeight()) return null;
    const weeks = this.monthGrid().weeks;
    return ((this.gridHeight() - (weeks - 1) * GRID_GAP) / weeks) * zoom;
  });
  protected maxChips = computed(() => {
    if (!this.gridHeight()) return 99; // until the first measurement
    const text = this.textZoom();
    const weeks = this.monthGrid().weeks;
    const rowHeight = this.monthRowHeight() ?? (this.gridHeight() - (weeks - 1) * GRID_GAP) / weeks;
    return Math.max(1, Math.floor((rowHeight - CELL_CHROME * text) / (CHIP_HEIGHT * text)));
  });

  // ---- Events ----
  private api = inject(ApiClient);
  private eventsRes = resource({
    params: () => this.range(),
    loader: ({ params, abortSignal }) => {
      const qs = new URLSearchParams({
        start: params.start.toISOString(),
        end: params.end.toISOString(),
      });
      // A failure is reported by ApiClient, and the resource goes into its error state (see `events`)
      return this.api.get<CalendarEvent[]>(`/api/events?${qs}`, { signal: abortSignal });
    },
  });

  // Keep showing the previous events while the next range loads (no blank flash), and when a load fails: a kiosk
  // shouldn't go blank over one missed refresh. The failure itself is shown as a toast.
  private events = linkedSignal<CalendarEvent[] | undefined, CalendarEvent[]>({
    source: () => (this.eventsRes.hasValue() ? this.eventsRes.value() : undefined),
    computation: (value, previous) => value ?? previous?.value ?? [],
  });

  // What the Filter in the header lets through. Hidden events are still loaded, they just aren't drawn.
  private filter = inject(ProfileFilter);
  private visibleEvents = computed(() => this.events().filter((ev) => this.filter.isEventVisible(ev)));

  /** Who each event is for, as avatars on it: day and week always, the month only once zoomed in (room). */
  protected showFaces = computed(() => this.state.view() !== 'month' || this.state.zoom() > 1);
  /** The size of a profile's icon on an event, following the zoom of its text. */
  protected faceIconPx = computed(() => Math.round(11 * this.textZoom()));

  constructor() {
    // Added or changed on another screen, synced from Google, or recolored with a profile: shown within a second.
    // The timed reload only catches what a dropped live connection missed
    inject(LiveUpdatesService).on(['events', 'calendar_accounts', 'profiles', 'pending_events'], () =>
      this.eventsRes.reload(),
    );
    const timer = setInterval(() => this.eventsRes.reload(), FALLBACK_REFRESH_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));

    // Move the now line; 30s keeps it within half a pixel of the real time (60px per hour)
    // and once the grid has been left alone for a while, bring the current time back to the middle
    const nowTimer = setInterval(() => {
      this.now.set(new Date());
      if (Date.now() - this.lastGridTouch >= RECENTER_IDLE_MS) this.centerOnNow('smooth');
    }, 30_000);
    inject(DestroyRef).onDestroy(() => clearInterval(nowTimer));

    const phone = window.matchMedia(PHONE_QUERY);
    const onPhoneChange = (e: MediaQueryListEvent) => this.isPhone.set(e.matches);
    phone.addEventListener('change', onPhoneChange);
    inject(DestroyRef).onDestroy(() => phone.removeEventListener('change', onPhoneChange));
    // Day and week views: scroll so the current time is in the middle (the browser stops at the top or bottom).
    // Runs when the time grid appears and on each move to another day or week, but not on the clock's tick, so it
    // never yanks the grid back while someone is scrolling it.
    // A zoom alone keeps the time that was in the middle there instead.
    afterRenderEffect(() => {
      const el = this.timeBody()?.nativeElement ?? null;
      const view = this.state.view();
      const date = this.state.date().getTime();
      const hour = this.hourHeight();
      if (!el) return;
      untracked(() => {
        const moved = el !== this.shown.el || view !== this.shown.view || date !== this.shown.date;
        this.shown = { el, view, date };
        if (moved) this.centerOnNow('instant');
        else el.scrollTop = this.gridMiddle * hour - el.clientHeight / 2;
      });
    });

    // Where the time grid is, for the zoom above. Any scroll counts here, the grid's own re-centring too.
    effect((onCleanup) => {
      const el = this.timeBody()?.nativeElement;
      if (!el) return;
      const note = () => (this.gridMiddle = (el.scrollTop + el.clientHeight / 2) / this.hourHeight());
      el.addEventListener('scroll', note, { passive: true });
      onCleanup(() => el.removeEventListener('scroll', note));
    });

    // Zoom by pinching on a touch screen, or with Ctrl and the mouse wheel (a laptop's touchpad pinch, too)
    effect((onCleanup) => {
      const el = this.view()?.nativeElement;
      if (!el) return;
      let startDistance = 0;
      let startZoom = 1;
      const distance = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
      const onStart = (e: TouchEvent) => {
        if (e.touches.length !== 2) return;
        startDistance = distance(e.touches);
        startZoom = this.state.zoom();
      };
      const onMove = (e: TouchEvent) => {
        if (e.touches.length !== 2 || !startDistance) return;
        if (e.cancelable) e.preventDefault(); // the pinch zooms the calendar, not the page
        this.state.setZoom((startZoom * distance(e.touches)) / startDistance);
      };
      const onEnd = (e: TouchEvent) => {
        if (e.touches.length < 2) startDistance = 0;
      };
      const onWheel = (e: WheelEvent) => {
        if (!e.ctrlKey) return;
        e.preventDefault(); // not the browser's own zoom
        this.state.setZoom(this.state.zoom() * Math.exp(-e.deltaY / 300));
      };
      el.addEventListener('touchstart', onStart, { passive: true });
      el.addEventListener('touchmove', onMove, { passive: false });
      el.addEventListener('touchend', onEnd, { passive: true });
      el.addEventListener('touchcancel', onEnd, { passive: true });
      el.addEventListener('wheel', onWheel, { passive: false });
      onCleanup(() => {
        el.removeEventListener('touchstart', onStart);
        el.removeEventListener('touchmove', onMove);
        el.removeEventListener('touchend', onEnd);
        el.removeEventListener('touchcancel', onEnd);
        el.removeEventListener('wheel', onWheel);
      });
    });

    // Note when someone uses the time grid, so the idle re-centre leaves them alone. These are the user's own
    // actions only: listening for `scroll` would also catch the grid's own re-centring.
    effect((onCleanup) => {
      const el = this.timeBody()?.nativeElement;
      if (!el) return;
      const touched = () => (this.lastGridTouch = Date.now());
      const kinds = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
      for (const kind of kinds) el.addEventListener(kind, touched, { passive: true });
      onCleanup(() => kinds.forEach((kind) => el.removeEventListener(kind, touched)));
    });

    effect((onCleanup) => {
      const el = this.grid()?.nativeElement;
      if (!el) return;
      const observer = new ResizeObserver(([entry]) => this.gridHeight.set(entry.contentRect.height));
      observer.observe(el);
      onCleanup(() => observer.disconnect());
    });
  }

  /** Scrolls the time grid so the current time is in the middle; the browser stops it at the top or bottom. */
  private centerOnNow(behavior: ScrollBehavior) {
    const el = this.timeBody()?.nativeElement;
    if (!el) return;
    el.scrollTo({ top: this.nowTop() - el.clientHeight / 2, behavior });
  }

  protected addEvent() {
    this.editing.set(null);
    this.formDate.set(this.state.selected() ?? this.state.date());
    this.addOpen.set(true);
  }

  /**
   * A month cell: selects its day (the plus button then adds an event on it). On a phone, where the event chips
   * can't be tapped, tapping the selected day again opens it, so its events can still be seen.
   */
  protected onCellClick(date: Date, selected: boolean) {
    if (selected && this.isPhone()) this.state.openDay(date);
    else this.state.select(date);
  }

  protected editEvent(ev: CalendarEvent) {
    this.editing.set(ev);
    this.addOpen.set(true);
  }

  /** Background for an event for several profiles: their colors in equal bands meeting at 45°. Null = one color. */
  protected splitColor(ev: CalendarEvent): string | null {
    const colors = ev.colors ?? [];
    if (colors.length < 2) return null;
    const step = 100 / colors.length;
    // Each band is the same soft tint as a one-color event
    const stops = colors.map(
      (c, i) =>
        `color-mix(in srgb, ${c} 28%, var(--bg-surface)) ${+(i * step).toFixed(2)}% ${+((i + 1) * step).toFixed(2)}%`,
    );
    // 135deg makes the bands meet along a / line
    return `linear-gradient(135deg, ${stops.join(', ')})`;
  }

  /** Month chip click: open the event, and keep the click from also selecting the day behind it. */
  protected onChipClick(event: Event, ev: CalendarEvent) {
    event.stopPropagation();
    this.editEvent(ev);
  }

  protected onEventSaved() {
    this.eventsRes.reload();
  }

  private eventsOn(date: Date): CalendarEvent[] {
    const dayStart = stripTime(date);
    const dayEnd = new Date(dayStart.getFullYear(), dayStart.getMonth(), dayStart.getDate() + 1);
    return this.visibleEvents().filter((ev) => parseEventDate(ev.start) < dayEnd && parseEventDate(ev.end) > dayStart);
  }

  // ---- Template data ----
  protected gridClass = computed(() => `${this.state.view()}-view`);

  protected monthRows = computed(() => {
    if (this.state.view() !== 'month') return null;
    const row = this.monthRowHeight();
    return `repeat(${this.monthGrid().weeks}, ${row ? `${row}px` : 'minmax(0, 1fr)'})`;
  });

  protected monthCells = computed(() => {
    const g = this.monthGrid();
    const max = this.maxChips();
    const selected = this.state.selected();
    return Array.from({ length: g.weeks * 7 }, (_, i) => {
      const date = new Date(g.year, g.month, 1 - g.startOffset + i);
      const items = this.eventsOn(date)
        .map((ev) => ({ ev, time: this.chipTime(ev, date) }))
        .sort(
          (a, b) =>
            Number(isAllDay(b.ev)) - Number(isAllDay(a.ev)) ||
            parseEventDate(a.ev.start).getTime() - parseEventDate(b.ev.start).getTime(),
        );

      // When there's overflow, one row is given up to the "+N more" label
      const visible = items.length > max ? items.slice(0, Math.max(1, max - 1)) : items;
      return {
        date,
        dim: date.getMonth() !== g.month,
        selected: !!selected && sameDay(selected, date),
        events: visible,
        more: items.length - visible.length,
      };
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
      days = Array.from({ length: 7 }, (_, i) => new Date(first.getFullYear(), first.getMonth(), first.getDate() + i));
    }
    return days.map((date) => {
      const events = this.eventsOn(date);
      return {
        date,
        today: sameDay(date, today),
        allDay: events.filter(isAllDay),
        blocks: this.blocksFor(
          date,
          events.filter((ev) => !isAllDay(ev)),
        ),
      };
    });
  });

  protected hasAllDay = computed(() => this.timeColumns().some((c) => c.allDay.length > 0));

  private blocksFor(date: Date, events: CalendarEvent[]) {
    const dayStart = stripTime(date).getTime();

    const items = events
      .map((ev) => {
        const startMin = Math.max(0, (parseEventDate(ev.start).getTime() - dayStart) / 60000);
        const endMin = Math.min(24 * 60, (parseEventDate(ev.end).getTime() - dayStart) / 60000);
        // Overlap is judged on the drawn size, so a 5-minute event drawn at 15 minutes still counts
        const drawnEnd = Math.min(24 * 60, startMin + Math.max(MIN_BLOCK_MIN, endMin - startMin));
        return { ev, startMin, endMin: drawnEnd, col: 0, cols: 1 };
      })
      .sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin);

    // Group events that overlap, directly or through a chain of overlaps
    let cluster: typeof items = [];
    let clusterEnd = -1;

    const layoutCluster = () => {
      const columnEnds: number[] = []; // when each sub-column becomes free
      for (const item of cluster) {
        let col = columnEnds.findIndex((end) => end <= item.startMin);
        if (col === -1) col = columnEnds.length;
        columnEnds[col] = item.endMin;
        item.col = col;
      }
      for (const item of cluster) item.cols = columnEnds.length;
    };

    for (const item of items) {
      if (cluster.length && item.startMin >= clusterEnd) {
        layoutCluster();
        cluster = [];
        clusterEnd = -1;
      }
      cluster.push(item);
      clusterEnd = Math.max(clusterEnd, item.endMin);
    }
    if (cluster.length) layoutCluster();

    const hour = this.hourHeight();
    return items.map(({ ev, startMin, endMin, col, cols }) => ({
      ev,
      top: (startMin / 60) * hour,
      height: ((endMin - startMin) / 60) * hour,
      left: (col / cols) * 100,
      width: 100 / cols,
    }));
  }

  private clock(d: Date) {
    const parts = TIME_FORMAT.formatToParts(d);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
    const period = get('dayPeriod').toLowerCase(); // '' on 24-hour clocks
    const hour = get('hour');
    const minute = get('minute');
    return { text: period && minute === '00' ? hour : `${hour}:${minute}`, period };
  }

  // "9–10am" when both ends share am/pm, otherwise "11am–1pm"
  private formatRange(start: Date, end: Date): string {
    const s = this.clock(start);
    const e = this.clock(end);
    const first = s.period && s.period === e.period ? s.text : s.text + s.period;
    return `${first}–${e.text}${e.period}`;
  }
  private chipTime(ev: CalendarEvent, day: Date): string | null {
    if (isAllDay(ev)) return 'All day';
    const start = parseEventDate(ev.start);
    const end = parseEventDate(ev.end);

    // An event ending exactly at midnight belongs to the day before, so "8pm–12am" stays a one-day event
    const lastDay = stripTime(new Date(Math.max(start.getTime(), end.getTime() - 1)));
    const startsToday = sameDay(start, day);
    const endsToday = sameDay(lastDay, day);

    if (startsToday && endsToday) return this.formatRange(start, end); // single day
    if (startsToday) {
      // first day
      const s = this.clock(start);
      return `${s.text}${s.period}–`;
    }
    if (endsToday) {
      // last day
      const e = this.clock(end);
      return `–${e.text}${e.period}`;
    }
    return '–'; // days in between
  }
}
