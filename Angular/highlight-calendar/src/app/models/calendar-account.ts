/** One calendar of a connected account. Mirrors GET /api/calendar-accounts. */
export interface SyncedCalendar {
  /** Row id: what profiles link to and what POST /api/events takes as synced_calendar_id. */
  id: number;
  calendar_id: string;
  summary?: string | null;
  color?: string | null;
  sync_enabled: boolean | number;
  /** 'owner' | 'writer' | 'reader' | ... (null until the first two-way sync). */
  access_role?: string | null;
  profile_id?: number | null;
}

export interface CalendarAccount {
  id: number;
  provider: string;
  email: string;
  sync_direction: 'pull' | 'two_way';
  /** False when the account was connected without edit permission; null when not known yet. */
  can_write: boolean | null;
  calendars: SyncedCalendar[];
}
