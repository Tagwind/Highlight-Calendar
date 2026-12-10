import { computed, Injectable, signal, WritableSignal } from '@angular/core';
import { canonicalTimeZone, deviceTimeZone, TimeFormat } from '../utils/time-utils';

export const DEFAULT_CALENDAR_NAME = 'High Light';
export const CALENDAR_NAME_MAX = 40;
const SAVE_DELAY_MS = 500;

interface TimeSettings {
  time_zone: string;
  time_format: TimeFormat;
}

/** App-wide settings kept in the backend's app_settings table. */
@Injectable({ providedIn: 'root' })
export class AppSettingsService {
  /** What the user typed; '' when never set. Updates on every keystroke so the header follows along. */
  readonly calendarName = signal('');
  /** The name to display: the saved one, or the default when empty. */
  readonly calendarTitle = computed(() => this.calendarName().trim() || DEFAULT_CALENDAR_NAME);
  readonly saveError = signal<string | null>(null);

  /** The chosen IANA time zone; '' means "use this device's zone". */
  readonly timeZone = signal('');
  readonly timeFormat = signal<TimeFormat>('12');
  /** The zone clocks should use: the chosen one if this browser knows it, otherwise the device's. */
  readonly effectiveTimeZone = computed(() => canonicalTimeZone(this.timeZone()) ?? deviceTimeZone());
  readonly timeSaveError = signal<string | null>(null);

  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private edited = new Set<string>();
  private pendingTime: Partial<TimeSettings> = {};

  constructor() {
    void this.loadCalendarName();
    void this.loadTimeSettings();
  }

  /** Shows the name right away and saves it once typing pauses. */
  setCalendarName(name: string) {
    this.edited.add('calendar_name');
    this.calendarName.set(name);
    this.debounce('calendar_name', () =>
      this.save('/api/settings/calendar-name', 'PUT', { name: this.calendarName() }, this.saveError),
    );
  }

  /** Pass a zone name the browser knows (see canonicalTimeZone), or '' for the device's zone. */
  setTimeZone(zone: string) {
    this.edited.add('time_zone');
    this.timeZone.set(zone);
    this.pendingTime.time_zone = zone;
    this.debounce('time', () => this.saveTime());
  }

  setTimeFormat(format: TimeFormat) {
    this.edited.add('time_format');
    this.timeFormat.set(format);
    this.pendingTime.time_format = format;
    this.debounce('time', () => this.saveTime());
  }

  private debounce(key: string, run: () => Promise<void>) {
    clearTimeout(this.timers.get(key));
    this.timers.set(
      key,
      setTimeout(() => void run(), SAVE_DELAY_MS),
    );
  }

  private saveTime() {
    // Only send what the user changed, so a setting that hasn't loaded yet is never overwritten
    const changes = this.pendingTime;
    this.pendingTime = {};
    return this.save('/api/settings/time', 'PATCH', changes, this.timeSaveError);
  }

  private async loadCalendarName() {
    try {
      const res = await fetch('/api/settings/calendar-name');
      if (!res.ok) return;
      const { name } = (await res.json()) as { name: string };
      // Don't overwrite something the user already started typing
      if (!this.edited.has('calendar_name')) this.calendarName.set(name);
    } catch {
      // Backend unreachable: keep the default name
    }
  }

  private async loadTimeSettings() {
    try {
      const res = await fetch('/api/settings/time');
      if (!res.ok) return;
      const saved = (await res.json()) as TimeSettings;
      if (!this.edited.has('time_zone')) this.timeZone.set(saved.time_zone);
      if (!this.edited.has('time_format')) this.timeFormat.set(saved.time_format === '24' ? '24' : '12');
    } catch {
      // Backend unreachable: use the device's zone and 12-hour time
    }
  }

  private async save(url: string, method: string, body: unknown, error: WritableSignal<string | null>) {
    try {
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (res.ok) {
        error.set(null);
      } else {
        const failure = (await res.json().catch(() => ({}))) as { error?: string };
        error.set(failure.error ?? `Save failed (${res.status})`);
      }
    } catch {
      error.set('Could not reach the server');
    }
  }
}
