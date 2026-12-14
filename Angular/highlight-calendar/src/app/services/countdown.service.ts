import { computed, DestroyRef, inject, Injectable, resource } from '@angular/core';
import { CalendarEvent } from '../models';

const REFRESH_MS = 5 * 60_000; // also refreshed straight away when the user saves an event

/**
 * The events that have a countdown, loaded from the backend. What is shown, and for how long, is worked out by the
 * <hl-countdown> in the header (see utils/countdown.ts), so an event disappears the moment it ends without waiting
 * for a refresh.
 */
@Injectable({ providedIn: 'root' })
export class CountdownService {
  private readonly loaded = resource({
    params: () => true,
    loader: async ({ abortSignal }): Promise<CalendarEvent[]> => {
      const res = await fetch('/api/events/countdowns', { signal: abortSignal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
  });

  /** Every event with a countdown that hasn't ended (roughly: see utils/countdown.ts). Empty if it can't be loaded. */
  readonly events = computed(() => (this.loaded.hasValue() ? this.loaded.value() : []));

  constructor() {
    const timer = setInterval(() => this.refresh(), REFRESH_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  /** Loads the list again, e.g. after an event was saved or deleted. */
  refresh() {
    this.loaded.reload();
  }
}
