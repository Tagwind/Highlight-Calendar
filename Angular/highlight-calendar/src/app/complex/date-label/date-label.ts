import {
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  model,
  signal,
  viewChild,
} from '@angular/core';
import { sameDay, stripTime, weekRange } from '../../utils/date-utils';

type Mode = 'day' | 'week' | 'month';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const LABEL_PADDING = 2; // px of slack so the widest label never wraps from rounding

interface DayCell {
  day: number;
  date?: Date; // undefined = ghost cell from the previous/next month
  today?: boolean;
  selected?: boolean;
  inWeek?: boolean;
  weekStart?: boolean;
  weekEnd?: boolean;
}

@Component({
  selector: 'hl-date-label',
  templateUrl: './date-label.html',
  styleUrl: './date-label.scss',
  host: {
    '(document:click)': 'onDocumentClick($event)',
    '(keydown.escape)': 'isOpen() && onDropdownEscape()',
  },
})
export class DateLabel {
  value = model<Date>(new Date());
  mode = input<Mode>('day');

  protected readonly weekdays = WEEKDAYS;
  protected isOpen = signal(false);
  protected dropUp = signal(false);

  private today = stripTime(new Date());
  private host = inject<ElementRef<HTMLElement>>(ElementRef);
  private triggerEl = viewChild.required<ElementRef<HTMLElement>>('trigger');
  private dropdownEl = viewChild.required<ElementRef<HTMLElement>>('dropdown');
  private labelEl = viewChild<ElementRef<HTMLElement>>('labelEl');

  /** Width of the widest label this year in any mode, so the trigger never changes size. */
  protected labelWidth = signal<number | null>(null);

  protected selected = computed(() => stripTime(this.value()));
  private year = computed(() => this.selected().getFullYear());

  // First of the month being browsed; resets whenever the value or mode changes
  protected cursor = linkedSignal(() => {
    this.mode();
    const v = this.selected();
    return new Date(v.getFullYear(), v.getMonth(), 1);
  });

  private formatLabel(sel: Date, mode: Mode): string {
    switch (mode) {
      case 'month':
        return sel.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
      case 'week': {
        const { start, end } = weekRange(sel);
        if (start.getMonth() === end.getMonth()) {
          const month = start.toLocaleDateString(undefined, { month: 'short' });
          return `${month} ${start.getDate()}–${end.getDate()}, ${start.getFullYear()}`;
        }
        const s = start.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
        const e = end.toLocaleDateString(undefined, {
          month: 'short',
          day: 'numeric',
          year: 'numeric',
        });
        return `${s} – ${e}`;
      }
      default:
        return sel.toLocaleDateString(undefined, {
          weekday: 'short',
          month: 'short',
          day: 'numeric',
          year: 'numeric',
        });
    }
  }

  protected label = computed(() => this.formatLabel(this.selected(), this.mode()));

  constructor() {
    effect(() => {
      const year = this.year();
      const el = this.labelEl()?.nativeElement;
      const ctx = document.createElement('canvas').getContext('2d');
      if (!el || !ctx) return;
      const cs = getComputedStyle(el);
      ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const measure = (d: Date, mode: Mode) => ctx.measureText(this.formatLabel(d, mode)).width;

      let widest = 0;
      let i = 0;
      for (const d = new Date(year, 0, 1); d.getFullYear() === year; d.setDate(d.getDate() + 1), i++) {
        widest = Math.max(widest, measure(d, 'day'));
        if (i % 7 === 0) widest = Math.max(widest, measure(d, 'week'));
        if (d.getDate() === 1) widest = Math.max(widest, measure(d, 'month'));
      }
      this.labelWidth.set(Math.ceil(widest) + LABEL_PADDING);
    });
  }

  protected navLabel = computed(() =>
    this.mode() === 'month'
      ? String(this.cursor().getFullYear())
      : this.cursor().toLocaleDateString(undefined, { month: 'long', year: 'numeric' }),
  );

  protected monthCells = computed(() => {
    const year = this.cursor().getFullYear();
    const sel = this.selected();
    return MONTHS.map((name, index) => ({
      name,
      index,
      today: this.today.getFullYear() === year && this.today.getMonth() === index,
      selected: sel.getFullYear() === year && sel.getMonth() === index,
    }));
  });

  protected dayCells = computed<DayCell[]>(() => {
    const cur = this.cursor();
    const year = cur.getFullYear();
    const month = cur.getMonth();
    const firstDow = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const daysInPrev = new Date(year, month, 0).getDate();
    const sel = this.selected();
    const week = this.mode() === 'week' ? weekRange(sel) : null;

    const cells: DayCell[] = [];
    for (let i = firstDow - 1; i >= 0; i--) cells.push({ day: daysInPrev - i });

    for (let d = 1; d <= daysInMonth; d++) {
      const date = new Date(year, month, d);
      const inWeek = week ? date >= week.start && date <= week.end : false;
      cells.push({
        day: d,
        date,
        today: sameDay(date, this.today),
        selected: !week && sameDay(date, sel),
        inWeek,
        weekStart: !!week && inWeek && sameDay(date, week.start),
        weekEnd: !!week && inWeek && sameDay(date, week.end),
      });
    }

    const total = firstDow + daysInMonth;
    const remainder = total % 7 === 0 ? 0 : 7 - (total % 7);
    for (let d = 1; d <= remainder; d++) cells.push({ day: d });
    return cells;
  });

  protected pick(date: Date) {
    this.value.set(date);
    this.close();
  }

  protected pickMonth(index: number) {
    const year = this.cursor().getFullYear();
    const day = Math.min(this.selected().getDate(), new Date(year, index + 1, 0).getDate());
    this.pick(new Date(year, index, day));
  }

  protected step(dir: 1 | -1) {
    const c = this.cursor();
    this.cursor.set(
      this.mode() === 'month'
        ? new Date(c.getFullYear() + dir, c.getMonth(), 1)
        : new Date(c.getFullYear(), c.getMonth() + dir, 1),
    );
  }

  protected goToday() {
    this.pick(new Date(this.today));
  }

  protected open() {
    if (this.isOpen()) return;
    const triggerRect = this.triggerEl().nativeElement.getBoundingClientRect();
    const dropHeight = this.dropdownEl().nativeElement.offsetHeight;
    const spaceBelow = window.innerHeight - triggerRect.bottom;
    this.dropUp.set(spaceBelow < dropHeight + 8 && triggerRect.top > dropHeight + 8);
    this.isOpen.set(true);
  }
  protected close() {
    this.isOpen.set(false);
  }
  protected toggle() {
    if (this.isOpen()) {
      this.close();
    } else {
      this.open();
    }
  }

  protected onDocumentClick(e: MouseEvent) {
    if (!this.host.nativeElement.contains(e.target as Node)) this.close();
  }

  protected onTriggerKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      this.toggle();
    }
    if (e.key === 'Escape') this.close();
  }

  protected onDropdownEscape() {
    this.close();
    this.triggerEl().nativeElement.focus();
  }
}
