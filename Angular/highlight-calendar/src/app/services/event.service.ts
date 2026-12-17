import { inject, Injectable } from '@angular/core';
import { DeleteScope, EventDraft, EventUpdateInput, NewEventInput } from '../models';
import { shrinkImage } from '../utils/image';
import { ApiClient } from './api-client';

export interface CreatedEvent {
  /** After an edit that took the event off all its calendars this is the new local event's id. */
  id: number;
  /** Only present for events on a synced calendar. */
  sync?: {
    /**
     * synced: it is in Google. pending: queued, the next sync sends it. failed: queued with an error.
     * held: on a pull-only account, kept here until two-way sync is switched on. local: kept here only.
     */
    status: 'synced' | 'pending' | 'failed' | 'held' | 'local';
    error?: string | null;
  };
  /** For a new repeating event: how many events were made now (more are added as time passes). */
  occurrences?: number;
}

@Injectable({ providedIn: 'root' })
export class EventService {
  private readonly api = inject(ApiClient);

  /** Creates an event, on each of the synced_calendar_ids if given (and sent to their providers). */
  async create(input: NewEventInput): Promise<CreatedEvent> {
    return this.api.send<CreatedEvent>('POST', '/api/events', input);
  }

  /**
   * Changes an event on every calendar it is on. synced_calendar_ids is the full list it should be on afterwards;
   * an empty list turns an event on calendars into a local one, which has a new id (see CreatedEvent).
   */
  async update(id: number | string, changes: EventUpdateInput): Promise<CreatedEvent> {
    return this.api.send<CreatedEvent>('PUT', `/api/events/${id}`, changes);
  }

  /**
   * Deletes the event from every calendar it is on, including at the provider. For an event that repeats,
   * `scope` is just this one (the default), this one and every later one, or the whole series.
   */
  async remove(id: number | string, scope: DeleteScope = 'this'): Promise<CreatedEvent> {
    return this.api.send<CreatedEvent>('DELETE', `/api/events/${id}?scope=${scope}`);
  }

  /**
   * Asks the AI which events a photo shows. Nothing is saved: the answer is drafts for the user to check.
   * `today` (YYYY-MM-DD, in the calendar's zone) is used to work out dates like "next Saturday".
   * Can take a while: up to ~30s when the model has to load first.
   */
  async draftsFromImage(photo: Blob, today: string, signal?: AbortSignal): Promise<EventDraft[]> {
    const image = await shrinkImage(photo);
    const { events } = await this.api.send<{ events: EventDraft[] }>(
      'POST',
      '/api/events/from-image',
      { image, today },
      { signal },
    );
    return events;
  }
}
