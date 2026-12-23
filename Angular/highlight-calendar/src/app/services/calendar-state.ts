import { computed, Injectable, signal } from '@angular/core';
import { sameDay, stripTime, weekRange } from '../utils/date-utils';

export type ViewMode = 'month' | 'week' | 'day';

/** How far the calendar zooms: 1 is the normal size. */
export const ZOOM_MIN = 0.75;
export const ZOOM_MAX = 2;
/** One press of the zoom buttons. A pinch zooms smoothly in between. */
export const ZOOM_STEP = 0.25;
/** Kept on this screen only: the wall display and a phone each keep their own. */
const ZOOM_KEY = 'hl-calendar-zoom';

type Zooms = Record<ViewMode, number>;

@Injectable({ providedIn: 'root' })
export class CalendarState {
  readonly view = signal<ViewMode>('month');
  /** Each view's zoom: bigger text and events, and taller hours (day, week) or weeks (month). */
  private readonly zooms = signal<Zooms>(loadZooms());
  /** The zoom of the view showing. */
  readonly zoom = computed(() => this.zooms()[this.view()]);
  readonly date = signal<Date>(new Date());
  readonly today = signal(stripTime(new Date()), { equal: sameDay });
  /**
   * The day clicked in the month grid, or null. New events start on it, and switching to the day or week view goes
   * to it. Moving to another month, or switching views, clears it.
   */
  readonly selected = signal<Date | null>(null);

  constructor() {
    // keeps "today" right on a kiosk that stays open past midnight
    setInterval(() => this.today.set(stripTime(new Date())), 60_000);
  }

  // Switching views snaps to today if we're in the current month,
  // otherwise to the 1st of the browsed month (same rule as the original)
  // (a day selected in the month grid goes first)
  setView(view: ViewMode) {
    const today = new Date();
    const d = this.date();
    const sameMonth = d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth();
    const selected = this.selected();
    this.date.set(selected ?? (sameMonth ? today : new Date(d.getFullYear(), d.getMonth(), 1)));
    this.selected.set(null);
    this.view.set(view);
  }

  /** Selects a day in the month grid. */
  select(date: Date) {
    this.selected.set(stripTime(date));
  }

  step(dir: 1 | -1) {
    this.selected.set(null);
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
    this.selected.set(null);
    this.date.set(this.view() === 'week' ? weekRange(d).start : d);
  }

  openDay(date: Date) {
    this.selected.set(null);
    this.view.set('day');
    this.date.set(stripTime(date));
  }

  /** Zooms the view showing to this level (kept within the limits), and remembers it on this screen. */
  setZoom(level: number) {
    const zoom = Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, level)) * 100) / 100;
    if (zoom === this.zoom()) return;
    this.zooms.update((z) => ({ ...z, [this.view()]: zoom }));
    try {
      localStorage.setItem(ZOOM_KEY, JSON.stringify(this.zooms()));
    } catch {
      // private browsing or full storage: the zoom just isn't remembered
    }
  }

  /** Back to the normal size, for the view showing. */
  resetZoom() {
    this.setZoom(1);
  }

  /** One step in (1) or out (-1), to the next whole step: after a pinch to 1.1, in goes to 1.25 and out to 1. */
  zoomBy(dir: 1 | -1) {
    const steps = this.zoom() / ZOOM_STEP;
    const next = dir > 0 ? Math.floor(steps + 1e-6) + 1 : Math.ceil(steps - 1e-6) - 1;
    this.setZoom(next * ZOOM_STEP);
  }
}

function loadZooms(): Zooms {
  const zooms: Zooms = { month: 1, week: 1, day: 1 };
  try {
    const saved = JSON.parse(localStorage.getItem(ZOOM_KEY) ?? '{}') as Partial<Record<string, unknown>>;
    for (const view of Object.keys(zooms) as ViewMode[]) {
      const z = saved[view];
      if (typeof z === 'number' && z >= ZOOM_MIN && z <= ZOOM_MAX) zooms[view] = z;
    }
  } catch {
    // nothing saved, or not readable: normal size
  }
  return zooms;
}
