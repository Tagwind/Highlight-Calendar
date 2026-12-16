import { computed, DestroyRef, inject, Injectable, resource, signal } from '@angular/core';
import { CalendarEvent } from '../models';
import { CountdownItem } from '../utils/countdown';
import { NotificationService } from './notification.service';

const REFRESH_MS = 5 * 60_000; // also refreshed straight away when the user saves an event
const SHOW_TODAY = 'show-today'; // the notification action that opens the pop-up again

/** A CountdownItem as saved in a notification's action data: JSON, so its dates are strings. */
type SavedItem = Omit<CountdownItem, 'start' | 'end'> & { start: string; end: string };

/**
 * The events that have a countdown, loaded from the backend. What is shown, and for how long, is worked out by the
 * <hl-countdown> in the header (see utils/countdown.ts), so an event disappears the moment it ends without waiting
 * for a refresh.
 */
@Injectable({ providedIn: 'root' })
export class CountdownService {
  private readonly loaded = resource({
    params: () => true,
    loader: async ({ abortSignal }): Promise<CalendarEvent[]> => {
      const res = await fetch('/api/events/countdowns', { signal: abortSignal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
  });

  /** Every event with a countdown that hasn't ended (roughly: see utils/countdown.ts). Empty if it can't be loaded. */
  readonly events = computed(() => (this.loaded.hasValue() ? this.loaded.value() : []));

  /** The events shown in the "Today is the day!" pop-up (<hl-today-popup>), and whether it is open. */
  readonly todayItems = signal<CountdownItem[]>([]);
  readonly todayOpen = signal(false);

  private readonly notifications = inject(NotificationService);

  constructor() {
    const timer = setInterval(() => this.refresh(), REFRESH_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));

    this.notifications.registerAction(SHOW_TODAY, (data) => {
      const saved = (data as { items?: SavedItem[] } | null)?.items ?? [];
      this.showToday(saved.map((i) => ({ ...i, start: new Date(i.start), end: new Date(i.end) })));
    });
  }

  /**
   * The day of these events has come: opens the pop-up, and leaves a notification that opens it again in case it
   * was missed. The notification drops off at midnight.
   */
  announceToday(items: CountdownItem[], now: Date) {
    this.showToday(items);
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    this.notifications
      .notify({
        key: `today:${items.map((i) => i.key).join(',')}`,
        title: 'Today is the day!',
        description: items.map((i) => i.title).join(', '),
        dropOffMinutes: Math.max(1, Math.ceil((midnight.getTime() - now.getTime()) / 60_000)),
        action: { type: SHOW_TODAY, data: { items } },
      })
      .catch((err) => console.error('Failed to save the countdown notification:', err));
  }

  /** Opens the "Today is the day!" pop-up for these events. */
  showToday(items: CountdownItem[]) {
    this.todayItems.set(items);
    this.todayOpen.set(true);
  }

  /** Loads the list again, e.g. after an event was saved or deleted. */
  refresh() {
    this.loaded.reload();
  }
}
