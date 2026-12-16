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
  /** No longer in the account at the provider (deleted or unshared there). Switched off; can only be removed. */
  remote_missing?: boolean | number;
  /** Why its events couldn't be fetched last time; null when they could. */
  last_error?: string | null;
}

/**
 * 'error': syncing fails and is retried by itself. 'needs_reconnect': the provider refused the sign-in, and only
 * reconnecting the account helps.
 */
export type AccountStatus = 'ok' | 'error' | 'needs_reconnect';

export interface CalendarAccount {
  id: number;
  provider: string;
  email: string;
  sync_direction: 'pull' | 'two_way';
  /** False when the account was connected without edit permission; null when not known yet. */
  can_write: boolean | null;
  calendars: SyncedCalendar[];
  /** Name of the provider to show, e.g. "Google Calendar". */
  provider_label?: string;
  status?: AccountStatus;
  /** Why the last sync failed; null once one works. */
  last_error?: string | null;
  /** The last full sync that worked, as SQLite's UTC "YYYY-MM-DD HH:MM:SS"; null if none yet. */
  last_sync_at?: string | null;
  /** Changes made here that haven't reached the provider yet (lost if the account is disconnected). */
  pending_changes?: number;
}
