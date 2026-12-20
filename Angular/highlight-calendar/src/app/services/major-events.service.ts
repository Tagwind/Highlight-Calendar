import { computed, inject, Injectable, resource } from '@angular/core';
import { MajorEvent, NewMajorEventInput } from '../models';
import { parseISO, toISO } from '../utils/date-utils';
import { ApiClient } from './api-client';
import { LiveUpdatesService } from './live-updates.service';
import { CalendarState } from './calendar-state';

const DAY_MS = 86_400_000;

/** The next major event, and how far off it is. */
export interface UpcomingMajorEvent {
  event: MajorEvent;
  /** 0 is today. */
  days: number;
}

/**
 * Holidays, birthdays and the user's own dates that Home counts down to (Settings › Major events). Loaded for the
 * screen's own day, and again when the day changes, so each event's next date is right after midnight.
 */
@Injectable({ providedIn: 'root' })
export class MajorEventsService {
  private readonly api = inject(ApiClient);
  private readonly calendar = inject(CalendarState);

  /** Every major event, removed ones too, soonest first. */
  readonly events = resource({
    params: () => toISO(this.calendar.today()),
    loader: ({ params, abortSignal }) =>
      this.api.get<MajorEvent[]>(`/api/major-events?today=${params}`, { signal: abortSignal }),
    defaultValue: [],
  });

  /** The soonest event that isn't removed, or null when there is none to come. */
  readonly upcoming = computed<UpcomingMajorEvent | null>(() => {
    const event = this.events.value().find((e) => !e.hidden && e.next);
    const next = event?.next ? parseISO(event.next) : null;
    if (!event || !next) return null;
    return { event, days: Math.round((next.getTime() - this.calendar.today().getTime()) / DAY_MS) };
  });

  constructor() {
    // Birthdays come from the profiles
    inject(LiveUpdatesService).on(['major_events', 'profiles'], () => this.events.reload());
  }

  async create(input: NewMajorEventInput): Promise<void> {
    await this.api.send('POST', `/api/major-events?today=${this.today()}`, input);
    this.events.reload();
  }

  /** Deletes a custom event; hides a holiday or birthday, which can be restored. */
  async remove(event: MajorEvent): Promise<void> {
    await this.api.send('DELETE', `/api/major-events/${event.id}`);
    this.events.reload();
  }

  async restore(event: MajorEvent): Promise<void> {
    await this.api.send('POST', `/api/major-events/${event.id}/restore`);
    this.events.reload();
  }

  private today() {
    return toISO(this.calendar.today());
  }
}
