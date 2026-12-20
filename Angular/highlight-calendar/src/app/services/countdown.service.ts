import { computed, DestroyRef, effect, inject, Injectable, resource, signal, untracked } from '@angular/core';
import { CalendarEvent } from '../models';
import { CountdownItem, countdownItems } from '../utils/countdown';
import { sameDay } from '../utils/date-utils';
import { ApiClient } from './api-client';
import { LiveUpdatesService } from './live-updates.service';
import { AppSettingsService } from './app-settings.service';
import { NotificationService } from './notification.service';

const REFRESH_MS = 5 * 60_000; // also refreshed straight away when the user saves an event
const SHOW_TODAY = 'show-today'; // the notification action that opens the pop-up again
const CHECK_MS = 30_000; // how often to look for an event whose day has come
const SEEN_KEY = 'hl-countdown-seen';

/** A CountdownItem as saved in a notification's action data: JSON, so its dates are strings. */
type SavedItem = Omit<CountdownItem, 'start' | 'end'> & { start: string; end: string };

/**
 * The events that have a countdown, loaded from the backend. What is shown, and for how long, is worked out by the
 * <hl-countdown> in the header (see utils/countdown.ts), so an event disappears the moment it ends without waiting
 * for a refresh.
 *
 * Also the "Today is the day!" pop-up (<hl-today-popup>): on the day of an event it opens once, on any screen, but
 * not before the pop-up time chosen in Settings. If it closes on its own, a notification is left to open it again.
 */
@Injectable({ providedIn: 'root' })
export class CountdownService {
  private readonly api = inject(ApiClient);
  private readonly loaded = resource({
    params: () => true,
    loader: ({ abortSignal }) => this.api.get<CalendarEvent[]>('/api/events/countdowns', { signal: abortSignal }),
  });

  /** Every event with a countdown that hasn't ended (roughly: see utils/countdown.ts). Empty if it can't be loaded. */
  readonly events = computed(() => (this.loaded.hasValue() ? this.loaded.value() : []));

  /** The events shown in the "Today is the day!" pop-up (<hl-today-popup>), and whether it is open. */
  readonly todayItems = signal<CountdownItem[]>([]);
  readonly todayOpen = signal(false);
  /** The pop-up was opened again from its notification, so closing on its own needn't leave another one. */
  private reopened = false;

  private readonly notifications = inject(NotificationService);
  private readonly settings = inject(AppSettingsService);

  constructor() {
    inject(LiveUpdatesService).on(['events', 'calendar_accounts', 'pending_events'], () => this.refresh());
    const timer = setInterval(() => this.refresh(), REFRESH_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));

    this.notifications.registerAction(SHOW_TODAY, (data) => {
      const saved = (data as { items?: SavedItem[] } | null)?.items ?? [];
      this.showToday(
        saved.map((i) => ({ ...i, start: new Date(i.start), end: new Date(i.end) })),
        true,
      );
    });

    // Waits for the settings, or a reload at 7:00 could go off before learning the pop-up time is 8:00
    effect((onCleanup) => {
      const events = this.events();
      const popupTime = this.settings.countdownPopupTime();
      if (!this.settings.countdownSettingsLoaded() || !events.length) return;
      const check = () => untracked(() => this.checkToday(events, popupTime));
      check();
      const timer = setInterval(check, CHECK_MS);
      onCleanup(() => clearInterval(timer));
    });
  }

  /** Opens the "Today is the day!" pop-up for these events. */
  showToday(items: CountdownItem[], fromNotification = false) {
    this.reopened = fromNotification;
    this.todayItems.set(items);
    this.todayOpen.set(true);
  }

  /**
   * The pop-up closed on its own, so it may not have been seen: leaves a notification for each of its events that
   * opens the pop-up again, and drops off when that event is over. Not when the pop-up was opened from one of those
   * notifications: it is already there.
   */
  closedUnseen() {
    const items = this.todayItems();
    this.todayOpen.set(false);
    if (this.reopened) return;
    const now = Date.now();
    for (const item of items) {
      if (item.end.getTime() <= now) continue; // already over
      this.notifications
        .notify({
          // One per event occurrence, so events announced together or separately never replace each other
          key: `today:${item.key}`,
          title: 'Today is the day!',
          description: item.title,
          dropOffMinutes: Math.max(1, Math.ceil((item.end.getTime() - now) / 60_000)),
          action: { type: SHOW_TODAY, data: { items: [item] } },
        })
        .catch((err) => console.error('Failed to save the countdown notification:', err));
    }
  }

  /** Loads the list again, e.g. after an event was saved or deleted. */
  refresh() {
    this.loaded.reload();
  }

  /** Opens the pop-up for events whose day it is, once each, once the pop-up time has passed. */
  private checkToday(events: CalendarEvent[], popupTime: string) {
    if (this.todayOpen()) return;
    const now = new Date();
    const [hours, minutes] = popupTime.split(':').map(Number);
    if (now.getHours() * 60 + now.getMinutes() < hours * 60 + minutes) return;

    const seen = this.readSeen();
    const today = countdownItems(events, now).filter((i) => sameDay(i.start, now) && !seen[i.key]);
    if (!today.length) return;
    today.forEach((i) => (seen[i.key] = now.toDateString()));
    this.writeSeen(seen, now);
    this.showToday(today);
  }

  private readSeen(): Record<string, string> {
    try {
      return JSON.parse(localStorage.getItem(SEEN_KEY) ?? '{}');
    } catch {
      return {}; // storage blocked or damaged: at worst the pop-up shows again
    }
  }

  /** Remembers which events were announced, dropping the ones announced more than a week ago. */
  private writeSeen(seen: Record<string, string>, now: Date) {
    const weekAgo = now.getTime() - 7 * 86_400_000;
    const kept = Object.fromEntries(Object.entries(seen).filter(([, day]) => new Date(day).getTime() > weekAgo));
    try {
      localStorage.setItem(SEEN_KEY, JSON.stringify(kept));
    } catch {
      /* private mode or full: not worth failing over */
    }
  }
}
