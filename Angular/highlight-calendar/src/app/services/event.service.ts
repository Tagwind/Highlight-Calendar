import { Injectable } from '@angular/core';
import { EventUpdateInput, NewEventInput } from '../models';

export interface CreatedEvent {
  id: number;
  /** Only present for events created on a synced calendar. */
  sync?: {
    /** synced: it is in Google. pending: queued, the next sync sends it. failed: queued with an error. */
    status: 'synced' | 'pending' | 'failed';
    error?: string | null;
  };
}

@Injectable({ providedIn: 'root' })
export class EventService {
  /** Creates one event. With synced_calendar_id it is created on that calendar and sent to the provider. */
  async create(input: NewEventInput): Promise<CreatedEvent> {
    return this.send('/api/events', 'POST', input);
  }

  /** Changes an event. Events on a synced calendar are also updated at the provider. */
  async update(id: number | string, changes: EventUpdateInput): Promise<CreatedEvent> {
    return this.send(`/api/events/${id}`, 'PUT', changes);
  }

  private async send(url: string, method: 'POST' | 'PUT', payload: object): Promise<CreatedEvent> {
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
    return body as CreatedEvent;
  }
}
