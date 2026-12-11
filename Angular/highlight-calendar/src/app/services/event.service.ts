import { Injectable } from '@angular/core';
import { EventUpdateInput, NewEventInput } from '../models';

export interface CreatedEvent {
  /** After an edit that took the event off all its calendars this is the new local event's id. */
  id: number;
  /** Only present for events on a synced calendar. */
  sync?: {
    /** synced: it is in Google. pending: queued, the next sync sends it. failed: queued with an error. */
    status: 'synced' | 'pending' | 'failed';
    error?: string | null;
  };
}

@Injectable({ providedIn: 'root' })
export class EventService {
  /** Creates an event, on each of the synced_calendar_ids if given (and sent to their providers). */
  async create(input: NewEventInput): Promise<CreatedEvent> {
    return this.send('/api/events', 'POST', input);
  }

  /**
   * Changes an event on every calendar it is on. synced_calendar_ids is the full list it should be on afterwards;
   * an empty list turns an event on calendars into a local one, which has a new id (see CreatedEvent).
   */
  async update(id: number | string, changes: EventUpdateInput): Promise<CreatedEvent> {
    return this.send(`/api/events/${id}`, 'PUT', changes);
  }

  /** Deletes the event from every calendar it is on, including at the provider. */
  async remove(id: number | string): Promise<CreatedEvent> {
    return this.send(`/api/events/${id}`, 'DELETE');
  }

  private async send(url: string, method: 'POST' | 'PUT' | 'DELETE', payload?: object): Promise<CreatedEvent> {
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: payload ? JSON.stringify(payload) : undefined,
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
    return body as CreatedEvent;
  }
}
