import { computed, inject, Injectable, signal } from '@angular/core';
import { CalendarEvent } from '../models/calendar-event';
import { ProfileService } from './profile.service';

const STORAGE_KEY = 'hl-hidden-profiles';

function load(): ReadonlySet<number> {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return new Set(Array.isArray(ids) ? ids.filter(Number.isInteger) : []);
  } catch {
    return new Set();
  }
}

/**
 * Which profiles' events the calendar shows. Hidden events stay in the database, they are just not drawn.
 * It remembers the hidden profiles, not the shown ones, so a new profile starts out visible.
 */
@Injectable({ providedIn: 'root' })
export class ProfileFilter {
  private profiles = inject(ProfileService);
  private hidden = signal<ReadonlySet<number>>(load());

  /** Ids of the profiles that are shown. */
  readonly visibleIds = computed(() =>
    this.profiles.profiles
      .value()
      .map((p) => p.id)
      .filter((id) => !this.hidden().has(id)),
  );

  /** Shows exactly the profiles in `visible`, out of all the profiles there are. */
  showOnly(visible: ReadonlySet<number>, all: readonly number[]) {
    const hidden = new Set(all.filter((id) => !visible.has(id)));
    this.hidden.set(hidden);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify([...hidden]));
    } catch {
      // storage can be blocked; the filter then lasts until the page reloads
    }
  }

  /**
   * An event is shown when any profile it is for is shown. Events that are not for any profile (a local event
   * for nobody, or one on a calendar no profile owns) can't be filtered, so they are always shown.
   */
  isEventVisible(ev: CalendarEvent): boolean {
    const hidden = this.hidden();
    if (hidden.size === 0) return true;
    // An event made for profiles belongs to them, wherever it was sent to
    if (ev.profile_ids?.length) return ev.profile_ids.some((id) => !hidden.has(id));
    const calendars = ev.calendar_ids ?? [];
    const ids = new Set<number>();
    for (const p of this.profiles.profiles.value()) {
      if (p.calendar_ids.some((id) => calendars.includes(id))) ids.add(p.id);
    }
    return ids.size === 0 || [...ids].some((id) => !hidden.has(id));
  }
}
