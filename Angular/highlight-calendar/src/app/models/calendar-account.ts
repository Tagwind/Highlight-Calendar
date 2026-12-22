/**
 * One calendar of a connected account. Mirrors GET /api/calendar-accounts, which lists only the calendars picked in
 * the connect wizard (?all=1 lists every one).
 */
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
  /** The other account this same calendar is synced through (it is shared with both); null if none. */
  synced_via?: string | null;
  /** Picked in the connect wizard. Only these are listed, unless every calendar is asked for. */
  chosen?: boolean | number;
}

/**
 * 'error': syncing fails and is retried by itself. 'needs_reconnect': the provider refused the sign-in, and only
 * reconnecting the account helps.
 */
export type AccountStatus = 'ok' | 'error' | 'needs_reconnect';

/** A form field a provider asks for when connecting (auth_type 'form'). */
export interface ProviderField {
  name: string;
  label: string;
  type: 'text' | 'password' | 'url';
  help?: string;
}

/** A calendar service that can be connected here. Mirrors GET /api/calendar-accounts/providers. */
export interface CalendarProviderInfo {
  key: string;
  label: string;
  /** Icon name; '' for none. */
  icon: string;
  /** 'oauth': signs in at the provider's own page. 'form': the wizard asks for `fields`. */
  auth_type: 'oauth' | 'form';
  /** False for read-only providers: only one-way sync is offered. */
  supports_write: boolean;
  fields: ProviderField[];
  /** Always true now (kept for older screens): every provider can be connected from any browser. */
  connects_here: boolean;
  /**
   * OAuth providers: how a sign-in from this browser comes back. 'here': this is the device the calendar runs on, so
   * straight back in the same tab. 'forward': from another device, through the forwarding page (GitHub Pages).
   * 'paste': from another device whose Google key doesn't list the forwarding page yet, so the address the sign-in
   * ends on is pasted into the wizard.
   */
  connect_via?: 'here' | 'forward' | 'paste';
}

export interface CalendarAccount {
  id: number;
  provider: string;
  /** The account's name: an email address for most providers. */
  email: string;
  auth_type?: 'oauth' | 'form';
  /** False when the provider is read-only, so two-way sync isn't possible. */
  supports_write?: boolean;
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

/** Google Calendar's setup on this server (GET /api/calendar-accounts/google/setup): the Google Cloud client. */
export interface GoogleSetupStatus {
  configured: boolean;
  /** Where the client comes from: saved by the setup wizard, or .env; null before it's set up. */
  source: 'settings' | 'env' | null;
  client_id: string | null;
  /** What the client in Google Cloud must have as its redirect URI, exactly. */
  redirect_uri: string;
  /** The second redirect URI, for connecting from phones and computers: the forwarding page. */
  forward_uri: string;
  /** Whether the client lists forward_uri yet (asked of Google). */
  forward_ready: boolean;
  /** Always true now: a Google account can be connected from any browser. */
  connects_here: boolean;
  /** After saving: Google couldn't be reached to check it. */
  warning?: string | null;
}
