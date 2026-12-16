import { computed, DestroyRef, effect, inject, Injectable, signal } from '@angular/core';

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
const REFRESH_MS = 60_000; // picks up notifications sent by the backend or another screen
const SEEN_KEY = 'hl-notifications-seen';

/** fetch wrapper that turns Flask's {"error": "..."} responses into thrown errors. */
async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      message = (await res.json()).error ?? message;
    } catch {}
    throw new Error(message);
  }
  return res.json() as Promise<T>;
}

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
  private readonly list = signal<AppNotification[]>([]);
  private readonly now = signal(new Date());
  private readonly actions = new Map<string, (data: unknown) => void>();
  private readonly lastSeen = signal(this.readSeen());

  /** Notifications that must be dismissed first, then the ones that drop off on their own; newest first in each. */
  readonly items = computed(() => {
    const now = this.now();
    return this.list()
      .filter((n) => !n.expires || n.expires > now)
      .sort((a, b) => Number(!!a.expires) - Number(!!b.expires) || b.created.getTime() - a.created.getTime());
  });

  /** How many arrived since the center was last opened on this screen, for the badge on the bell. */
  readonly unseenCount = computed(() => this.items().filter((n) => n.created > this.lastSeen()).length);

  constructor() {
    this.load();
    const timer = setInterval(() => this.load(), REFRESH_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));

    // Wake up when the next notification is due to drop off, so it leaves the list on time
    effect((onCleanup) => {
      const next = Math.min(...this.list().map((n) => n.expires?.getTime() ?? Infinity));
      if (next === Infinity) return;
      const timeout = setTimeout(() => this.now.set(new Date()), Math.max(0, next - Date.now()) + 50);
      onCleanup(() => clearTimeout(timeout));
    });
  }

  /** Saves a notification and adds it to the list. Resolves to it as saved. */
  async notify(options: NotificationOptions): Promise<AppNotification> {
    const row = await request<NotificationRow>(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: options.title,
        description: options.description,
        drop_off_minutes: options.dropOffMinutes,
        action: options.action,
        key: options.key,
      }),
    });
    const added = fromRow(row);
    this.now.set(new Date());
    this.list.update((list) => [
      ...list.filter((n) => n.id !== added.id && (!added.key || n.key !== added.key)),
      added,
    ]);
    return added;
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

  async dismiss(id: number) {
    this.list.update((list) => list.filter((n) => n.id !== id));
    try {
      await request(`${API}/${id}`, { method: 'DELETE' });
    } catch (err) {
      console.error('Failed to dismiss notification:', err);
      this.load(); // puts it back, so the list matches what is saved
    }
  }

  async clear() {
    this.list.set([]);
    try {
      await request(API, { method: 'DELETE' });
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
      const rows = await request<NotificationRow[]>(API);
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
