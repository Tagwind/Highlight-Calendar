import { Injectable } from '@angular/core';
import { NewEventInput } from '../models/calendar-event';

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
    const res = await fetch('/api/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
    return body as CreatedEvent;
  }
}
