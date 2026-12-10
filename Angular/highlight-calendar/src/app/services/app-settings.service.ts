import { computed, Injectable, signal } from '@angular/core';

export const DEFAULT_CALENDAR_NAME = 'Highlight';
export const CALENDAR_NAME_MAX = 40;
const SAVE_DELAY_MS = 500;

/** App-wide settings kept in the backend's app_settings table. */
@Injectable({ providedIn: 'root' })
export class AppSettingsService {
  /** What the user typed; '' when never set. Updates on every keystroke so the header follows along. */
  readonly calendarName = signal('');
  /** The name to display: the saved one, or the default when empty. */
  readonly calendarTitle = computed(() => this.calendarName().trim() || DEFAULT_CALENDAR_NAME);
  readonly saveError = signal<string | null>(null);

  private saveTimer?: ReturnType<typeof setTimeout>;
  private edited = false;

  constructor() {
    void this.loadCalendarName();
  }

  /** Shows the name right away and saves it once typing pauses. */
  setCalendarName(name: string) {
    this.edited = true;
    this.calendarName.set(name);
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.saveCalendarName(), SAVE_DELAY_MS);
  }

  private async loadCalendarName() {
    try {
      const res = await fetch('/api/settings/calendar-name');
      if (!res.ok) return;
      const { name } = (await res.json()) as { name: string };
      // Don't overwrite something the user already started typing
      if (!this.edited) this.calendarName.set(name);
    } catch {
      // Backend unreachable: keep the default name
    }
  }

  private async saveCalendarName() {
    try {
      const res = await fetch('/api/settings/calendar-name', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: this.calendarName() }),
      });
      if (res.ok) {
        this.saveError.set(null);
      } else {
        this.saveError.set((await res.json().catch(() => ({}))).error ?? `Save failed (${res.status})`);
      }
    } catch {
      this.saveError.set('Could not reach the server');
    }
  }
}
