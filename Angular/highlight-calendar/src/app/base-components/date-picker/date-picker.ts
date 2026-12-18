import {
  afterNextRender,
  booleanAttribute,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  model,
  OnInit,
  Renderer2,
  signal,
  viewChild,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { Icon } from '../../icon';
import { parseISO, sameDay, stripTime, toISO } from '../../utils/date-utils';

export type SelectionMode = 'single' | 'multiple' | 'range';
/** What the picker selects: days (optionally with a time), whole months, whole years, or just a time of day. */
export type PickerView = 'date' | 'month' | 'year' | 'time';
/** single → Date · multiple → Date[] · range → [start, end] (end is null until the second click) */
export type DatePickerValue = Date | Date[] | (Date | null)[] | null;

type TimeKey = 'start' | 'end';
type TimeUnit = 'h' | 'm' | 's' | 'ampm';
interface TimeOfDay {
  h: number;
  m: number;
  s: number;
}

interface Flags {
  selected: boolean;
  inRange: boolean;
  preview: boolean;
  rangeStart: boolean;
  rangeEnd: boolean;
}
interface DayCell extends Partial<Flags> {
  day: number;
  date?: Date; // undefined = ghost cell from the previous/next month
  iso?: string;
  label?: string;
  today?: boolean;
  disabled?: boolean;
  tab?: boolean; // the one day that is reachable with Tab (roving tabindex)
}
interface PeriodCell extends Flags {
  value: number; // month index (0-11) or full year
  label: string;
  date: Date;
  today: boolean;
  disabled: boolean;
}

const NO_FLAGS: Flags = { selected: false, inRange: false, preview: false, rangeStart: false, rangeEnd: false };
const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const YEARS_PER_PAGE = 12;
const pad = (n: number) => String(n).padStart(2, '0');

/**
 * Reads a typed time of day: "11pm", "11:30 PM", "11.30p", "23:30", "2330", "7" (7 AM). Null when it isn't one.
 * Without AM or PM the hour is read as 24-hour.
 */
export function parseTimeText(text: string): { h: number; m: number } | null {
  const t = text
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/([ap])\.?m?\.?$/, '$1')
    .replace(/\./g, ':');
  const match = /^(\d{1,2})(?::?(\d{2}))?([ap])?$/.exec(t);
  if (!match) return null;
  let h = Number(match[1]);
  const m = match[2] ? Number(match[2]) : 0;
  const half = match[3];
  if (m > 59) return null;
  if (half) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (half === 'p' ? 12 : 0);
  } else if (h > 23) {
    return null;
  }
  return { h, m };
}

/** A whole number per day / month / year, so selections compare and order cleanly. */
const ord = (d: Date, g: PickerView) =>
  g === 'year'
    ? d.getFullYear()
    : g === 'month'
      ? d.getFullYear() * 12 + d.getMonth()
      : Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000);

@Component({
  selector: 'hl-date-picker',
  imports: [NgTemplateOutlet, Icon],
  templateUrl: './date-picker.html',
  styleUrl: './date-picker.scss',
  host: {
    '(document:click)': 'onDocumentClick($event)',
    '(window:resize)': 'place()',
    '(keydown.escape)': 'onEscape($event)',
  },
})
export class DatePicker implements OnInit {
  /** Two-way: [(value)]. The shape depends on selectionMode (see DatePickerValue). */
  value = model<DatePickerValue>(null);

  selectionMode = input<SelectionMode>('single');
  /**
   * 'date' picks days · 'month' picks months · 'year' picks years · 'time' picks only a time of day.
   * A time-only value is a Date on today's day (or the day of the value you pass in); read its hours and minutes.
   */
  view = input<PickerView>('date');

  showTime = input(false, { transform: booleanAttribute });
  showSeconds = input(false, { transform: booleanAttribute });
  hourFormat = input<'12' | '24'>('12');
  stepMinute = input(1);

  minDate = input<Date | null>(null);
  maxDate = input<Date | null>(null);
  /** 0 = Sunday (like the rest of the app), 1 = Monday … */
  firstDayOfWeek = input(0);

  /** Show the calendar permanently instead of a popup. */
  inline = input(false, { transform: booleanAttribute });
  /** The little calendar button that shows/hides the popup. */
  showIcon = input(true, { transform: booleanAttribute });
  /** Today / Clear buttons under the calendar. */
  showButtonBar = input(true, { transform: booleanAttribute });
  placeholder = input('');
  disabled = input(false, { transform: booleanAttribute });
  /** Red border, for a value that failed validation. */
  invalid = input(false, { transform: booleanAttribute });
  ariaLabel = input<string | null>(null);

  protected readonly panelLabel = computed(() => this.ariaLabel() ?? (this.view() === 'time' ? 'Time' : 'Calendar'));
  protected readonly iconLabel = computed(() =>
    this.view() === 'time' ? 'Show or hide time picker' : 'Show or hide calendar',
  );

  protected readonly isOpen = signal(false);
  /** A time picker's field takes typing (dates are picked only: typed dates are too easy to read wrongly). */
  protected readonly typable = computed(() => this.view() === 'time' && !this.inline());
  /** What is being typed in the field, until it is read (Enter or leaving the field); null when not typing. */
  protected readonly draft = signal<string | null>(null);
  /** What the grid is showing right now. Header clicks navigate between date → month → year. */
  protected readonly activeView = signal<PickerView>('date');
  /** First day of the month being browsed. */
  protected readonly cursor = signal(new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  protected readonly hover = signal<Date | null>(null);
  protected readonly startTime = signal<TimeOfDay>(this.now());
  protected readonly endTime = signal<TimeOfDay>(this.now());

  private host = inject<ElementRef<HTMLElement>>(ElementRef);
  private injector = inject(Injector);
  private groupEl = viewChild<ElementRef<HTMLElement>>('group');
  private fieldEl = viewChild<ElementRef<HTMLInputElement>>('field');
  private popupEl = viewChild<ElementRef<HTMLElement>>('popup');
  private renderer = inject(Renderer2);
  private destroyRef = inject(DestroyRef);
  private gridEl = viewChild<ElementRef<HTMLElement>>('grid');
  private readonly onScroll = () => this.place();

  constructor() {
    this.destroyRef.onDestroy(() => document.removeEventListener('scroll', this.onScroll, true));

    // The grid only exists while the popup is open on the day view, so attach
    // the listeners whenever it appears and clean them up when it goes away.
    effect((onCleanup) => {
      const el = this.gridEl()?.nativeElement;
      if (!el) return;
      const off = [
        this.renderer.listen(el, 'keydown', (e: KeyboardEvent) => this.onGridKeydown(e)),
        this.renderer.listen(el, 'mouseleave', () => this.hover.set(null)),
      ];
      onCleanup(() => off.forEach((fn) => fn()));
    });
  }

  ngOnInit() {
    this.syncFromValue();
  }

  // ── Value helpers ─────────────────────────────────────────────
  private readonly list = computed<Date[]>(() => {
    const v = this.value();
    if (!v) return [];
    return (Array.isArray(v) ? v : [v]).filter((d): d is Date => d instanceof Date && !isNaN(d.getTime()));
  });

  protected readonly range = computed(() => {
    const l = this.list();
    return { start: l[0] ?? null, end: l[1] ?? null };
  });

  protected readonly displayText = computed(() => {
    const list = this.list();
    if (!list.length) return '';
    if (this.selectionMode() === 'range') {
      return list.length > 1 ? `${this.format(list[0])} – ${this.format(list[1])}` : `${this.format(list[0])} –`;
    }
    return list.map((d) => this.format(d)).join(', ');
  });

  private format(d: Date): string {
    const g = this.view();
    if (g === 'year') return String(d.getFullYear());
    if (g === 'month') return d.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    if (g === 'time') return this.formatTime(d);
    let text = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    if (this.showTime()) text += ' ' + this.formatTime(d);
    return text;
  }

  private formatTime(d: Date): string {
    return d.toLocaleTimeString(undefined, {
      hour: 'numeric',
      minute: '2-digit',
      second: this.showSeconds() ? '2-digit' : undefined,
      // hourCycle rather than hour12: hour12 false can print midnight as "24:05"
      hourCycle: this.hourFormat() === '24' ? 'h23' : 'h12',
    });
  }

  private now(): TimeOfDay {
    const n = new Date();
    return { h: n.getHours(), m: n.getMinutes(), s: 0 };
  }

  /** Browse the month of the selection (or today) and pick up its time. Runs each time the picker opens. */
  private syncFromValue() {
    const [first, second] = this.list();
    const anchor = first ?? new Date();
    this.cursor.set(new Date(anchor.getFullYear(), anchor.getMonth(), 1));
    this.activeView.set(this.view());
    if (first) this.startTime.set({ h: first.getHours(), m: first.getMinutes(), s: first.getSeconds() });
    if (second) this.endTime.set({ h: second.getHours(), m: second.getMinutes(), s: second.getSeconds() });
    // Nothing chosen yet: start the spinners at the current time
    if (!first && this.view() === 'time') this.startTime.set(this.now());
    this.hover.set(null);
  }

  // ── Cells ─────────────────────────────────────────────────────
  protected readonly weekdays = computed(() => {
    const f = ((this.firstDayOfWeek() % 7) + 7) % 7;
    return [...WEEKDAYS.slice(f), ...WEEKDAYS.slice(0, f)];
  });

  protected readonly dayCells = computed<DayCell[]>(() => {
    const cur = this.cursor();
    const year = cur.getFullYear();
    const month = cur.getMonth();
    const lead = (new Date(year, month, 1).getDay() - this.firstDayOfWeek() + 7) % 7;
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const daysInPrev = new Date(year, month, 0).getDate();
    const today = stripTime(new Date());

    const cells: DayCell[] = [];
    for (let i = lead - 1; i >= 0; i--) cells.push({ day: daysInPrev - i });
    for (let d = 1; d <= daysInMonth; d++) {
      const date = new Date(year, month, d);
      cells.push({
        day: d,
        date,
        iso: toISO(date),
        label: date.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }),
        today: sameDay(date, today),
        disabled: this.outOfRange(date, 'date'),
        ...this.flags(date, 'date', true),
      });
    }
    const trailing = (7 - ((lead + daysInMonth) % 7)) % 7;
    for (let d = 1; d <= trailing; d++) cells.push({ day: d });

    const usable = cells.filter((c) => c.date && !c.disabled);
    const stop = usable.find((c) => c.selected) ?? usable.find((c) => c.today) ?? usable[0];
    if (stop) stop.tab = true;
    return cells;
  });

  protected readonly monthCells = computed<PeriodCell[]>(() => {
    const year = this.cursor().getFullYear();
    const thisMonth = ord(new Date(), 'month');
    const picksMonths = this.view() === 'month';
    return Array.from({ length: 12 }, (_, i) => {
      const date = new Date(year, i, 1);
      return {
        value: i,
        label: date.toLocaleDateString(undefined, { month: 'short' }),
        date,
        today: ord(date, 'month') === thisMonth,
        disabled: this.outOfRange(date, 'month'),
        ...(picksMonths ? this.flags(date, 'month') : this.containsSelection(date, 'month')),
      };
    });
  });

  protected readonly yearStart = computed(
    () => Math.floor(this.cursor().getFullYear() / YEARS_PER_PAGE) * YEARS_PER_PAGE,
  );

  protected readonly yearCells = computed<PeriodCell[]>(() => {
    const start = this.yearStart();
    const thisYear = new Date().getFullYear();
    const picksYears = this.view() === 'year';
    return Array.from({ length: YEARS_PER_PAGE }, (_, i) => {
      const year = start + i;
      const date = new Date(year, 0, 1);
      return {
        value: year,
        label: String(year),
        date,
        today: year === thisYear,
        disabled: this.outOfRange(date, 'year'),
        ...(picksYears ? this.flags(date, 'year') : this.containsSelection(date, 'year')),
      };
    });
  });

  /** Highlight flags for one cell, following the selection mode. `preview` shades the range while hovering its end. */
  private flags(date: Date, g: PickerView, preview = false): Flags {
    const o = ord(date, g);
    if (this.selectionMode() !== 'range') {
      return { ...NO_FLAGS, selected: this.list().some((d) => ord(d, g) === o) };
    }
    const { start, end } = this.range();
    const s = start ? ord(start, g) : null;
    const e = end ? ord(end, g) : null;
    let lo = s;
    let hi = e;
    let previewing = false;
    const hov = preview ? this.hover() : null;
    if (s !== null && e === null && hov) {
      const h = ord(hov, g);
      lo = Math.min(s, h);
      hi = Math.max(s, h);
      previewing = true;
    }
    const inside = lo !== null && hi !== null && o >= lo && o <= hi;
    return {
      selected: o === s || o === e,
      inRange: inside && !previewing,
      preview: inside && previewing,
      rangeStart: inside && o === lo,
      rangeEnd: inside && o === hi,
    };
  }

  /** For the month/year grids when they are only used to navigate: mark periods that contain a selection. */
  private containsSelection(date: Date, g: PickerView): Flags {
    const o = ord(date, g);
    return { ...NO_FLAGS, selected: this.list().some((d) => ord(d, g) === o) };
  }

  private outOfRange(date: Date, g: PickerView): boolean {
    const o = ord(date, g);
    const min = this.minDate();
    const max = this.maxDate();
    return (min !== null && o < ord(min, g)) || (max !== null && o > ord(max, g));
  }

  // ── Header ────────────────────────────────────────────────────
  protected readonly monthTitle = computed(() => this.cursor().toLocaleDateString(undefined, { month: 'long' }));
  protected readonly yearTitle = computed(() => String(this.cursor().getFullYear()));
  protected readonly yearRangeTitle = computed(() => `${this.yearStart()} – ${this.yearStart() + YEARS_PER_PAGE - 1}`);
  protected readonly stepLabel = computed(
    () => (({ date: 'month', month: 'year', year: 'years', time: 'minute' }) as const)[this.activeView()],
  );

  protected step(dir: 1 | -1) {
    const c = this.cursor();
    const view = this.activeView();
    this.cursor.set(
      view === 'date'
        ? new Date(c.getFullYear(), c.getMonth() + dir, 1)
        : view === 'month'
          ? new Date(c.getFullYear() + dir, c.getMonth(), 1)
          : new Date(c.getFullYear() + dir * YEARS_PER_PAGE, c.getMonth(), 1),
    );
  }

  protected showMonths() {
    this.activeView.set('month');
  }
  protected showYears() {
    this.activeView.set('year');
  }

  // ── Selecting ─────────────────────────────────────────────────
  protected selectDay(date: Date) {
    this.choose(date);
  }

  protected selectMonth(cell: PeriodCell) {
    if (cell.disabled) return;
    if (this.view() === 'month') return this.choose(cell.date);
    this.cursor.set(new Date(cell.date.getFullYear(), cell.value, 1)); // just navigating
    this.activeView.set('date');
  }

  protected selectYear(cell: PeriodCell) {
    if (cell.disabled) return;
    if (this.view() === 'year') return this.choose(cell.date);
    this.cursor.set(new Date(cell.value, this.cursor().getMonth(), 1));
    this.activeView.set('month');
  }

  /** `picked` is already at the picker's granularity: a day, the 1st of a month, or Jan 1. */
  private choose(picked: Date) {
    const g = this.view();
    if (this.outOfRange(picked, g)) return;
    const o = ord(picked, g);

    switch (this.selectionMode()) {
      case 'single':
        this.value.set(this.compose(picked, 'start'));
        this.afterPick();
        break;

      case 'multiple': {
        const list = this.list();
        const next = list.some((d) => ord(d, g) === o)
          ? list.filter((d) => ord(d, g) !== o)
          : [...list, this.compose(picked, 'start')];
        this.value.set(next.sort((a, b) => a.getTime() - b.getTime()));
        break;
      }

      case 'range': {
        const { start, end } = this.range();
        if (!start || end) {
          // first click (or starting over)
          this.value.set([this.compose(picked, 'start'), null]);
          this.hover.set(null);
        } else if (o < ord(start, g)) {
          // clicked before the start: swap them
          this.value.set([this.compose(picked, 'start'), this.compose(start, 'end')]);
          this.afterPick();
        } else {
          // second click
          let last = this.compose(picked, 'end');
          if (last < start) last = new Date(start); // same day, end time before start time
          this.value.set([start, last]);
          this.afterPick();
        }
        break;
      }
    }
  }

  /** Popups close once the choice is complete, unless there is a time to adjust. */
  private afterPick() {
    if (this.inline()) return;
    if (this.showTime() && this.view() === 'date') return;
    this.close();
    this.fieldEl()?.nativeElement.focus();
  }

  protected goToday() {
    const now = new Date();
    const g = this.view();
    if (g === 'time') {
      this.startTime.set(this.now());
      this.value.set(this.compose(now, 'start'));
      return;
    }
    this.cursor.set(new Date(now.getFullYear(), now.getMonth(), 1));
    this.activeView.set(g);
    this.choose(
      g === 'year'
        ? new Date(now.getFullYear(), 0, 1)
        : g === 'month'
          ? new Date(now.getFullYear(), now.getMonth(), 1)
          : stripTime(now),
    );
  }

  protected clear() {
    this.value.set(null);
    this.hover.set(null);
    if (!this.inline()) {
      this.close();
      this.fieldEl()?.nativeElement.focus();
    }
  }

  // ── Time ──────────────────────────────────────────────────────
  protected readonly timeVisible = computed(
    () => this.view() === 'time' || (this.showTime() && this.view() === 'date' && this.activeView() === 'date'),
  );

  protected readonly timeRows = computed<{ key: TimeKey; label: string }[]>(() =>
    this.selectionMode() === 'range' && this.view() !== 'time'
      ? [
          { key: 'start', label: 'Start' },
          { key: 'end', label: 'End' },
        ]
      : [{ key: 'start', label: '' }],
  );

  protected readonly timeUnits = computed<TimeUnit[]>(() => [
    'h',
    'm',
    ...(this.showSeconds() ? ['s' as const] : []),
    ...(this.hourFormat() === '12' ? ['ampm' as const] : []),
  ]);

  private timeOf(key: TimeKey) {
    return key === 'start' ? this.startTime() : this.endTime();
  }

  protected unitName(unit: TimeUnit) {
    return { h: 'hours', m: 'minutes', s: 'seconds', ampm: 'AM or PM' }[unit];
  }

  protected unitText(key: TimeKey, unit: TimeUnit): string {
    const t = this.timeOf(key);
    switch (unit) {
      case 'h':
        return this.hourFormat() === '12' ? String(t.h % 12 || 12) : pad(t.h);
      case 'm':
        return pad(t.m);
      case 's':
        return pad(t.s);
      default:
        return t.h >= 12 ? 'PM' : 'AM';
    }
  }

  protected bump(key: TimeKey, unit: TimeUnit, dir: 1 | -1) {
    const t = { ...this.timeOf(key) };
    switch (unit) {
      case 'h':
        if (this.hourFormat() === '24') t.h = (t.h + dir + 24) % 24;
        else t.h = (((t.h % 12) + dir + 12) % 12) + (t.h >= 12 ? 12 : 0); // wraps inside AM or PM
        break;
      case 'm': {
        // Land on the step's grid (10:43 with 5-minute steps goes up to 10:45 and down to 10:40), so a time that
        // started from "now" doesn't stay off it (:48, :53, :58, :03...)
        const step = Math.max(1, this.stepMinute());
        const m = dir > 0 ? Math.floor(t.m / step) * step + step : Math.ceil(t.m / step) * step - step;
        t.m = ((m % 60) + 60) % 60;
        break;
      }
      case 's':
        t.s = (t.s + dir + 60) % 60;
        break;
      default:
        t.h = (t.h + 12) % 24;
    }
    (key === 'start' ? this.startTime : this.endTime).set(t);
    this.applyTimes();
  }

  /** Reads what was typed into the field. Something that isn't a time goes back to the time it had; empty clears. */
  protected commitTyped() {
    const text = this.draft();
    if (text === null) return;
    this.draft.set(null);
    if (!text.trim()) {
      this.value.set(null);
      return;
    }
    const time = parseTimeText(text);
    if (!time) {
      // The value didn't change, so the binding won't redraw the field: put the time back by hand
      const field = this.fieldEl()?.nativeElement;
      if (field) field.value = this.displayText();
      return;
    }
    this.startTime.set({ h: time.h, m: time.m, s: 0 });
    this.applyTimes();
  }

  /** Re-stamp the current selection with the times shown in the spinners. */
  private applyTimes() {
    this.draft.set(null);
    if (this.view() === 'time') {
      // A time on its own has no day to pick, so use the one already chosen, or today
      this.value.set(this.compose(this.list()[0] ?? new Date(), 'start'));
      return;
    }
    const list = this.list();
    if (!list.length) return;
    if (this.selectionMode() === 'range') {
      const [start, end] = list;
      const s = this.compose(start, 'start');
      let e = end ? this.compose(end, 'end') : null;
      if (e && e < s) e = new Date(s);
      this.value.set([s, e]);
    } else if (this.selectionMode() === 'multiple') {
      this.value.set(list.map((d) => this.compose(d, 'start')));
    } else {
      this.value.set(this.compose(list[0], 'start'));
    }
  }

  /** The day (or month / year) of `d` at the right time: the spinner time when showing time, otherwise midnight. */
  private compose(d: Date, key: TimeKey): Date {
    const withTime = this.view() === 'time' || (this.showTime() && this.view() === 'date');
    if (!withTime) return new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const t = this.timeOf(key);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate(), t.h, t.m, this.showSeconds() ? t.s : 0);
  }

  // ── Popup ─────────────────────────────────────────────────────
  /** `focusPanel` false keeps the focus where it is: a time field opened by a click, so it can still be typed in. */
  protected open(focusPanel = true) {
    if (this.isOpen() || this.disabled() || this.inline()) return;
    this.syncFromValue();
    this.isOpen.set(true);
    // Wait for the panel to render with the right view, then show it in the top layer and place it.
    afterNextRender(
      () => {
        const popup = this.popupEl()?.nativeElement;
        if (!popup || !this.isOpen()) return;
        popup.showPopover();
        this.place();
        document.addEventListener('scroll', this.onScroll, true);
        if (focusPanel) this.focusDay();
      },
      { injector: this.injector },
    );
  }

  protected close() {
    if (!this.isOpen()) return;
    this.isOpen.set(false);
    this.hover.set(null);
    document.removeEventListener('scroll', this.onScroll, true);
    try {
      this.popupEl()?.nativeElement.hidePopover();
    } catch {
      /* already hidden */
    }
  }

  protected toggle() {
    if (this.isOpen()) {
      this.close();
    } else {
      this.open();
    }
  }

  /** Anchors the popup under the input, or above it when there is no room.
   * It lives in the top layer, so dialogs can't clip it. */
  protected place() {
    if (!this.isOpen()) return;
    const popup = this.popupEl()?.nativeElement;
    const group = this.groupEl()?.nativeElement;
    if (!popup || !group) return;
    const anchor = group.getBoundingClientRect();
    const roomBelow = window.innerHeight - anchor.bottom;
    const up = roomBelow < popup.offsetHeight + 12 && anchor.top > roomBelow;
    popup.style.left = `${Math.max(8, Math.min(anchor.left, window.innerWidth - popup.offsetWidth - 8))}px`;
    popup.style.top = up ? 'auto' : `${anchor.bottom + 4}px`;
    popup.style.bottom = up ? `${window.innerHeight - anchor.top + 4}px` : 'auto';
  }

  protected onDocumentClick(e: MouseEvent) {
    // composedPath is captured at click time, so it still works
    // when the click removed its own target (e.g. switching views)
    if (this.isOpen() && !e.composedPath().includes(this.host.nativeElement)) this.close();
  }

  protected onEscape(e: Event) {
    this.draft.set(null); // a time being typed goes back to what it was
    if (!this.isOpen()) return;
    e.preventDefault();
    e.stopPropagation(); // don't also close a dialog the picker is inside
    this.close();
    this.fieldEl()?.nativeElement.focus();
  }

  protected onInputKeydown(e: KeyboardEvent) {
    if (this.typable()) {
      // Space and letters are typing ("11 pm"); Enter reads the time, Down opens the spinners
      if (e.key === 'Enter') {
        e.preventDefault();
        this.commitTyped();
        this.close();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        this.open();
      }
      return;
    }
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
      e.preventDefault();
      this.open();
    }
  }

  // ── Keyboard in the day grid ──────────────────────────────────
  protected onGridKeydown(e: KeyboardEvent) {
    const delta = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 } as Record<string, number>)[e.key];
    const current = (document.activeElement as HTMLElement | null)?.dataset['date'];
    if (!delta || !current) return;
    const from = parseISO(current);
    if (!from) return;
    e.preventDefault();
    const target = new Date(from.getFullYear(), from.getMonth(), from.getDate() + delta);
    if (target.getMonth() !== this.cursor().getMonth() || target.getFullYear() !== this.cursor().getFullYear()) {
      this.cursor.set(new Date(target.getFullYear(), target.getMonth(), 1));
    }
    afterNextRender(
      () => this.host.nativeElement.querySelector<HTMLElement>(`[data-date="${toISO(target)}"]`)?.focus(),
      { injector: this.injector },
    );
  }

  private focusDay() {
    this.host.nativeElement
      .querySelector<HTMLElement>('.hdp__day[tabindex="0"], .hdp__cell:not(:disabled), .hdp__spin-btn')
      ?.focus();
  }
}
