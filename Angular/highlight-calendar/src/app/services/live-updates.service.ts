import { DestroyRef, inject, Injectable, signal } from '@angular/core';

/**
 * What the server says changed (VanillaJs/changes.py): the name of the backend blueprint that changed it. The sync
 * announces calendar_accounts (and events when any came in), and backend notifications announce notifications.
 */
export type ChangeTopic =
  | 'calendar_accounts'
  | 'events'
  | 'events_ai'
  | 'pending_events'
  | 'settings'
  | 'profiles'
  | 'tasks'
  | 'rewards'
  | 'lists'
  | 'meals'
  | 'meal_plans'
  | 'pending_recipes'
  | 'recipe_pictures'
  | 'major_events'
  | 'notifications'
  | 'slideshow'
  | 'weather'
  | 'word_game'
  | 'smart_home'
  | 'ai_settings'
  | 'backups'
  | 'updates';

/**
 * How often screens still load their data again by themselves. Live updates normally bring changes within a
 * second; this only catches what a dropped connection could miss.
 */
export const FALLBACK_REFRESH_MS = 5 * 60_000;

/**
 * This tab, as told to the server with every request (X-Client-Id, see ApiClient). The server repeats it with the
 * change, so the tab that made a change, which already shows it, doesn't load it again. Not crypto.randomUUID:
 * that only exists on https and localhost, and the app is opened over plain http on the home network.
 */
export const CLIENT_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

const STREAM_URL = '/api/changes/stream';
/** Changes arriving this close together are loaded once: one save can touch several topics. */
const BATCH_MS = 250;
/** Trying again after the browser gave up on the stream (the server refused it, e.g. while restarting). */
const RETRY_MS = 15_000;

interface Listener {
  topics: ReadonlySet<string>;
  reload: () => void;
}

/**
 * Live updates: keeps one connection to the server open (Server-Sent Events) and, when something changes on another
 * screen (a phone, Hermes, the sync), reloads the data that depends on it, so the change shows within a second.
 *
 * A service or component says what it depends on, in its constructor:
 *
 *     inject(LiveUpdatesService).on(['tasks', 'rewards'], () => this.boards.reload());
 *
 * It stops listening when it is destroyed. After the connection drops (the server restarted, the phone slept),
 * everything loads again once it is back, since changes made meanwhile weren't heard.
 */
@Injectable({ providedIn: 'root' })
export class LiveUpdatesService {
  /** The connection is open, so changes arrive as they happen. */
  readonly connected = signal(false);

  private readonly listeners = new Set<Listener>();
  private source: EventSource | null = null;
  private wasOpen = false;
  private readonly queued = new Set<string>();
  private batchTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  /** Opens the connection (app.config.ts, at startup). Does nothing where the browser has no EventSource (tests). */
  start(): void {
    if (typeof EventSource === 'undefined' || this.source) return;
    this.connect();
    // A phone that slept may have had the connection closed for good: open it again when the app is looked at
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && this.source?.readyState === EventSource.CLOSED) this.connect();
    });
  }

  /** Calls `reload` when any of `topics` changes on another screen. Call it in a constructor (injection context). */
  on(topics: readonly ChangeTopic[], reload: () => void): void {
    const listener: Listener = { topics: new Set(topics), reload };
    this.listeners.add(listener);
    inject(DestroyRef).onDestroy(() => this.listeners.delete(listener));
  }

  private connect() {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.source?.close();
    const source = new EventSource(STREAM_URL);
    this.source = source;
    source.onopen = () => {
      this.connected.set(true);
      // Back after a drop: what changed meanwhile wasn't heard
      if (this.wasOpen) this.queue(['*']);
      this.wasOpen = true;
    };
    source.onmessage = (message: MessageEvent<string>) => this.receive(message.data);
    source.onerror = () => {
      this.connected.set(false);
      // The browser reconnects by itself after a dropped connection, but gives up when the server refuses (503)
      if (source.readyState === EventSource.CLOSED && source === this.source && !this.retryTimer) {
        this.retryTimer = setTimeout(() => this.connect(), RETRY_MS);
      }
    };
  }

  private receive(data: string) {
    let change: { topics?: unknown; by?: unknown };
    try {
      change = JSON.parse(data) as { topics?: unknown; by?: unknown };
    } catch {
      return;
    }
    if (change.by === CLIENT_ID || !Array.isArray(change.topics)) return;
    this.queue(change.topics.filter((t): t is string => typeof t === 'string'));
  }

  private queue(topics: string[]) {
    for (const topic of topics) this.queued.add(topic);
    this.batchTimer ??= setTimeout(() => this.flush(), BATCH_MS);
  }

  private flush() {
    this.batchTimer = null;
    const changed = new Set(this.queued);
    this.queued.clear();
    const everything = changed.has('*');
    for (const listener of this.listeners) {
      if (!everything && ![...listener.topics].some((t) => changed.has(t))) continue;
      try {
        listener.reload();
      } catch (err) {
        console.error('Live update: reloading failed', err);
      }
    }
  }
}
