export interface CalendarEvent {
  id?: string | number;
  title: string;
  start: string; // ISO strings from Flask
  end: string;
  all_day?: boolean;
  color?: string;
  /** Set when the event's calendar is linked to a profile (color is then the profile's). */
  profile_id?: number | null;
  description?: string | null;
  /** Row id of the synced calendar the event lives on; null for local-only events. */
  synced_calendar_id?: number | null;
  /** False when the event's calendar can't be edited (pull-only account or read-only calendar). */
  editable?: boolean;
  /** A change is waiting to be sent to the provider. */
  sync_pending?: boolean;
  sync_error?: string | null;
}

/** Body for POST /api/events. */
export interface NewEventInput {
  title: string;
  /** ISO with a UTC offset (or Z) for timed events, YYYY-MM-DD for all-day. */
  start: string;
  /** For all-day events the end day is exclusive: a one-day event ends the next day. */
  end: string;
  all_day: boolean;
  description?: string;
  /** Local events only; synced events take their color from the calendar or profile. */
  color?: string;
  /** Row id of the calendar to create the event on (and send to the provider). Omit for a local event. */
  synced_calendar_id?: number;
}

/** Body for PUT /api/events/<id>: only the fields to change. */
export type EventUpdateInput = Partial<Pick<NewEventInput, 'title' | 'start' | 'end' | 'all_day' | 'description'>>;
