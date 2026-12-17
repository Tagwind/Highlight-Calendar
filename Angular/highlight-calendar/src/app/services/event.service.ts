import { inject, Injectable } from '@angular/core';
import { DeleteScope, EventUpdateInput, NewEventInput } from '../models';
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
}
