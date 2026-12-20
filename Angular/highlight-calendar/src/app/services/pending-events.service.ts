import { computed, inject, Injectable, signal } from '@angular/core';
import { PendingEvent } from '../models';
import { shrinkImage } from '../utils/image';
import { ApiClient, ApiError } from './api-client';
import { LiveUpdatesService } from './live-updates.service';

/**
 * Events the AI found, waiting to be checked. They are kept by the server, so they survive the app being closed
 * (even mid-scan) and can be reviewed on any device. Listed newest batch first.
 */
@Injectable({ providedIn: 'root' })
export class PendingEventsService {
  private readonly api = inject(ApiClient);

  readonly items = signal<PendingEvent[]>([]);
  readonly count = computed(() => this.items().length);
  /** The list has come back from the server at least once. */
  readonly loaded = signal(false);

  constructor() {
    // Only once something has shown the list: until then nothing needs it
    inject(LiveUpdatesService).on(['pending_events', 'events_ai'], () => {
      if (this.loaded()) void this.load();
    });
  }

  async load(): Promise<void> {
    try {
      this.items.set(await this.api.get<PendingEvent[]>('/api/pending-events'));
      this.loaded.set(true);
    } catch {
      // Keeps what it had; the failure is reported by ApiClient when it is the server's fault
    }
  }

  /**
   * Has the AI look for events in a photo. What it finds is saved as pending events and returned (an empty list
   * when it found none). `today` (YYYY-MM-DD, in the calendar's zone) is used to work out dates like "next
   * Saturday". Can take a while: up to ~30s when the model has to load first.
   */
  async scanPhoto(photo: Blob, today: string, signal?: AbortSignal): Promise<PendingEvent[]> {
    const image = await shrinkImage(photo);
    const { events } = await this.api.send<{ events: PendingEvent[] }>(
      'POST',
      '/api/events/from-image',
      { image, today },
      { signal },
    );
    // Newest first, as the server lists them
    if (events.length)
      this.items.update((list) => [...events, ...list.filter((p) => !events.some((e) => e.id === p.id))]);
    return events;
  }

  /** Takes one off the list: it was added to the calendar, or dismissed. Already gone counts as done. */
  async remove(id: number): Promise<void> {
    try {
      await this.api.send('DELETE', `/api/pending-events/${id}`);
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 404)) throw err;
    }
    this.items.update((list) => list.filter((p) => p.id !== id));
  }
}
