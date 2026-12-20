import { computed, DestroyRef, effect, inject, Injectable, signal } from '@angular/core';
import { ApiClient } from './api-client';
import { FALLBACK_REFRESH_MS, LiveUpdatesService } from './live-updates.service';

/** What it takes to send a notification. Only the title is required. */
export interface NotificationOptions {
  /** The bold first line. */
  title: string;
  /** Smaller text under the title. */
  description?: string;
  /**
   * Minutes until it drops off the list on its own. 0 means it stays, at the top of the list, until the user
   * dismisses it. Default 60.
   */
  dropOffMinutes?: number;
  /**
   * Makes it clickable: the name of an action registered with registerAction(), and the data it is run with. The
   * data is saved as JSON, so keep it to plain values (a Date comes back as a string).
   */
  action?: NotificationAction;
  /** Sending again with the same key replaces the earlier one instead of adding a second. */
  key?: string;
}

export interface NotificationAction {
  type: string;
  data?: unknown;
}

export interface AppNotification {
  /** Negative for one kept on this screen only (see notifyLocal). */
  id: number;
  key: string | null;
  title: string;
  description: string | null;
  action: NotificationAction | null;
  created: Date;
  /** When it drops off, or null when the user has to dismiss it. */
  expires: Date | null;
}

/** A notification as /api/notifications sends it. */
interface NotificationRow {
  id: number;
  key: string | null;
  title: string;
  description: string | null;
  action: NotificationAction | null;
  created_at: string;
  expires_at: string | null;
}

const API = '/api/notifications';
const SEEN_KEY = 'hl-notifications-seen';

function fromRow(row: NotificationRow): AppNotification {
  return {
    id: row.id,
    key: row.key,
    title: row.title,
    description: row.description,
    action: row.action,
    created: new Date(row.created_at),
    expires: row.expires_at ? new Date(row.expires_at) : null,
  };
}

/**
 * The notification center's list, saved in the database so it survives a reload. Anything can send one:
 *   inject(NotificationService).notify({ title: 'Dinner at 6' });
 *
 * A clickable one names an action instead of holding code, because code can't be saved. Register the action once,
 * e.g. in the constructor of the service that owns it:
 *   notifications.registerAction('open-update-wizard', () => wizard.open());
 *   notifications.notify({ title: 'Update available', dropOffMinutes: 0, action: { type: 'open-update-wizard' } });
 */
@Injectable({ providedIn: 'root' })
export class NotificationService {
  private readonly api = inject(ApiClient);
  private readonly list = signal<AppNotification[]>([]);
  /** Kept on this screen only, not saved (notifyLocal). Loading the saved list leaves these alone. */
  private readonly local = signal<AppNotification[]>([]);
  private nextLocalId = -1;
  private readonly now = signal(new Date());
  private readonly actions = new Map<string, (data: unknown) => void>();
  private readonly lastSeen = signal(this.readSeen());

  /** Notifications that must be dismissed first, then the ones that drop off on their own; newest first in each. */
  readonly items = computed(() => {
    const now = this.now();
    return [...this.list(), ...this.local()]
      .filter((n) => !n.expires || n.expires > now)
      .sort((a, b) => Number(!!a.expires) - Number(!!b.expires) || b.created.getTime() - a.created.getTime());
  });

  /** How many arrived since the center was last opened on this screen, for the badge on the bell. */
  readonly unseenCount = computed(() => this.items().filter((n) => n.created > this.lastSeen()).length);

  /** Whether the notification center (one for the whole app, in app.html) is open: the sidebar's and phone's bells. */
  readonly centerOpen = signal(false);

  constructor() {
    this.load();
    // Sent by the backend or another screen. Besides its own topic, these are what add or take back notifications
    inject(LiveUpdatesService).on(
      ['notifications', 'pending_events', 'pending_recipes', 'rewards', 'calendar_accounts', 'meal_plans', 'events_ai'],
      () => void this.load(),
    );
    const timer = setInterval(() => this.load(), FALLBACK_REFRESH_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));

    // Wake up when the next notification is due to drop off, so it leaves the list on time
    effect((onCleanup) => {
      const next = Math.min(...[...this.list(), ...this.local()].map((n) => n.expires?.getTime() ?? Infinity));
      if (next === Infinity) return;
      const timeout = setTimeout(() => this.now.set(new Date()), Math.max(0, next - Date.now()) + 50);
      onCleanup(() => clearTimeout(timeout));
    });
  }

  /** Loads the saved list again now, for a change made elsewhere that the server notified about. */
  refresh(): Promise<void> {
    return this.load();
  }

  /** Saves a notification and adds it to the list. Resolves to it as saved. */
  async notify(options: NotificationOptions): Promise<AppNotification> {
    const row = await this.api.send<NotificationRow>('POST', API, {
      title: options.title,
      description: options.description,
      drop_off_minutes: options.dropOffMinutes,
      action: options.action,
      key: options.key,
    });
    const added = fromRow(row);
    this.now.set(new Date());
    this.list.update((list) => [
      ...list.filter((n) => n.id !== added.id && (!added.key || n.key !== added.key)),
      added,
    ]);
    return added;
  }

  /**
   * Adds a notification to this screen's list without saving it: it is gone after a reload and other screens don't
   * see it. For news about this screen itself, such as a request of its own that failed (see ErrorReporter), which
   * may not be possible to save anyway. A key replaces the earlier one with the same key, as with notify().
   */
  notifyLocal(options: NotificationOptions): AppNotification {
    const now = new Date();
    const minutes = options.dropOffMinutes ?? 60;
    const added: AppNotification = {
      id: this.nextLocalId--,
      key: options.key ?? null,
      title: options.title,
      description: options.description ?? null,
      action: options.action ?? null,
      created: now,
      expires: minutes ? new Date(now.getTime() + minutes * 60_000) : null,
    };
    this.now.set(now);
    this.local.update((list) => [...list.filter((n) => !added.key || n.key !== added.key), added]);
    return added;
  }

  /** Removes the local notification (notifyLocal) with this key, if there is one. */
  dismissLocalKey(key: string) {
    this.local.update((list) => list.filter((n) => n.key !== key));
  }

  /** What clicking a notification with this action type does. Without one, such notifications aren't clickable. */
  registerAction(type: string, handler: (data: unknown) => void) {
    this.actions.set(type, handler);
  }

  canRun(n: AppNotification): boolean {
    return !!n.action && this.actions.has(n.action.type);
  }

  run(n: AppNotification) {
    if (n.action) this.actions.get(n.action.type)?.(n.action.data);
  }

  /**
   * Runs a registered action without a notification, for another way into the same place: e.g. the header's review
   * chip opens the review list as its notification does. False when no action of that type is registered.
   */
  runAction(type: string, data: unknown = null): boolean {
    const handler = this.actions.get(type);
    handler?.(data);
    return !!handler;
  }

  async dismiss(id: number) {
    if (id < 0) {
      this.local.update((list) => list.filter((n) => n.id !== id));
      return;
    }
    this.list.update((list) => list.filter((n) => n.id !== id));
    try {
      await this.api.send('DELETE', `${API}/${id}`);
    } catch (err) {
      console.error('Failed to dismiss notification:', err);
      this.load(); // puts it back, so the list matches what is saved
    }
  }

  async clear() {
    this.list.set([]);
    this.local.set([]);
    try {
      await this.api.send('DELETE', API);
    } catch (err) {
      console.error('Failed to clear notifications:', err);
      this.load();
    }
  }

  /** Called when the center opens, so the badge resets. */
  markSeen() {
    const now = new Date();
    this.lastSeen.set(now);
    try {
      localStorage.setItem(SEEN_KEY, now.toISOString());
    } catch {
      /* storage blocked: the badge just resets on reload */
    }
  }

  private async load() {
    try {
      const rows = await this.api.get<NotificationRow[]>(API);
      this.now.set(new Date());
      this.list.set(rows.map(fromRow));
    } catch (err) {
      console.error('Failed to load notifications:', err);
    }
  }

  /** When the center was last opened on this screen; never opened counts everything as new. */
  private readSeen(): Date {
    try {
      const saved = localStorage.getItem(SEEN_KEY);
      if (saved) return new Date(saved);
    } catch {}
    return new Date(0);
  }
}
