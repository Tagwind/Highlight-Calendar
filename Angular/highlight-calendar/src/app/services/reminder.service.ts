import { computed, DestroyRef, effect, inject, Injectable, resource, signal, untracked } from '@angular/core';
import { CalendarEvent } from '../models';
import { dueReminders, ReminderItem, reminderItems } from '../utils/reminders';
import { ApiClient } from './api-client';
import { LiveUpdatesService } from './live-updates.service';
import { NotificationService } from './notification.service';

const REFRESH_MS = 5 * 60_000; // also refreshed straight away when the user saves an event
const CHECK_MS = 15_000; // how often to look for a reminder that has gone off
const DISMISSED_KEY = 'hl-reminders-dismissed';
const KEEP_DISMISSED_MS = 7 * 86_400_000;
export const SNOOZE_MINUTES = 5;

/**
 * Event reminders, shown in a dialog (<hl-reminder-dialog>) on any screen when they go off. The events with a
 * reminder come from the backend; when each one is due is worked out here, so it goes off on time between
 * refreshes.
 *
 * A dismissed reminder is remembered on this device, so it doesn't come back after a reload. A snoozed one comes back
 * after SNOOZE_MINUTES. One still showing when its event ends is taken down and left as a notification.
 */
@Injectable({ providedIn: 'root' })
export class ReminderService {
  private readonly api = inject(ApiClient);
  private readonly notifications = inject(NotificationService);

  private readonly loaded = resource({
    params: () => true,
    loader: ({ abortSignal }) => this.api.get<CalendarEvent[]>('/api/events/reminders', { signal: abortSignal }),
  });
  private readonly items = computed(() => reminderItems(this.loaded.hasValue() ? this.loaded.value() : []));

  /** The reminders showing in the dialog, soonest event first. */
  readonly due = signal<ReminderItem[]>([]);
  readonly open = signal(false);
  /** Ticks with each check, so "in 5 minutes" in the dialog stays right. */
  readonly now = signal(new Date());

  /** key -> when it comes back. Kept in memory: after a reload a snoozed reminder simply shows again. */
  private readonly snoozed = new Map<string, number>();

  constructor() {
    inject(LiveUpdatesService).on(['events', 'calendar_accounts', 'pending_events'], () => this.refresh());
    const timer = setInterval(() => this.refresh(), REFRESH_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));

    effect((onCleanup) => {
      const items = this.items();
      const check = () => untracked(() => this.check(items));
      check();
      const tick = setInterval(check, CHECK_MS);
      onCleanup(() => clearInterval(tick));
    });

    // Closing the dialog (Escape, the backdrop) dismisses what it showed, like the Dismiss all button
    effect(() => {
      if (!this.open() && untracked(this.due).length) untracked(() => this.dismissAll());
    });
  }

  /** Loads the list again, e.g. after an event was saved or deleted. */
  refresh() {
    this.loaded.reload();
  }

  dismiss(key: string) {
    this.remember([key]);
    this.drop([key]);
  }

  dismissAll() {
    const keys = this.due().map((i) => i.key);
    this.remember(keys);
    this.drop(keys);
  }

  /** Takes the reminder down for SNOOZE_MINUTES, then shows it again. */
  snooze(key: string) {
    this.snoozed.set(key, Date.now() + SNOOZE_MINUTES * 60_000);
    this.drop([key]);
  }

  private drop(keys: string[]) {
    const gone = new Set(keys);
    this.due.update((list) => list.filter((i) => !gone.has(i.key)));
    if (!this.due().length) this.open.set(false);
  }

  private check(items: ReminderItem[]) {
    const now = new Date();
    this.now.set(now);
    const current = new Map(items.map((i) => [i.key, i]));

    // Showing ones whose event is over, or was changed or deleted since, are taken down
    const showing = this.due();
    const ended = showing.filter((i) => current.has(i.key) && i.end <= now);
    ended.forEach((i) => this.leaveNotification(i));
    if (ended.length) this.remember(ended.map((i) => i.key));
    const kept = showing.filter((i) => current.has(i.key) && i.end > now);

    const dismissed = this.readDismissed();
    const t = now.getTime();
    for (const [key, until] of this.snoozed) if (until <= t || !current.has(key)) this.snoozed.delete(key);
    const showingKeys = new Set(kept.map((i) => i.key));
    const fresh = dueReminders(items, now).filter(
      (i) => !dismissed[i.key] && !this.snoozed.has(i.key) && !showingKeys.has(i.key),
    );

    const next = [...kept, ...fresh].sort((a, b) => a.start.getTime() - b.start.getTime());
    if (next.length !== showing.length || next.some((i, n) => i.key !== showing[n]?.key)) this.due.set(next);
    if (next.length && !this.open()) this.open.set(true);
    else if (!next.length && this.open()) this.open.set(false);
  }

  /** A reminder nobody dismissed before its event ended: left in the notification center so it isn't lost. */
  private leaveNotification(item: ReminderItem) {
    this.notifications
      .notify({
        key: `reminder:${item.key}`,
        title: 'Missed reminder',
        description: item.title,
        dropOffMinutes: 12 * 60,
      })
      .catch((err) => console.error('Failed to save the reminder notification:', err));
  }

  private readDismissed(): Record<string, number> {
    try {
      return JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? '{}');
    } catch {
      return {}; // storage blocked or damaged: at worst a reminder shows again
    }
  }

  /** Remembers dismissed reminders, forgetting ones from more than a week ago. */
  private remember(keys: string[]) {
    if (!keys.length) return;
    const now = Date.now();
    const kept = Object.fromEntries(
      Object.entries(this.readDismissed()).filter(([, when]) => now - when < KEEP_DISMISSED_MS),
    );
    keys.forEach((k) => (kept[k] = now));
    try {
      localStorage.setItem(DISMISSED_KEY, JSON.stringify(kept));
    } catch {
      /* private mode or full: not worth failing over */
    }
  }
}
