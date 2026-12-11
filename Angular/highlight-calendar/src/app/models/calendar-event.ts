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
  /** The colors of every profile the event is for, in order. Two or more are shown split; empty when it has none. */
  colors?: string[];
  /** Who a local event is for, first one sets its color. Empty for events on a calendar (see profile_id). */
  profile_ids?: number[];
  /** Row id of the synced calendar the event lives on; null for local-only events. */
  synced_calendar_id?: number | null;
  /** Events on several calendars are one copy per calendar; copies of one event share a group_id. */
  group_id?: string | null;
  /** Every calendar (row id) the event is on, across all its copies. */
  calendar_ids?: number[];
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
  /** Local events only; synced events take their color from the calendar or profile. Omit for none (outlined). */
  color?: string;
  /** Row ids of the calendars to create the event on (and send to their providers). Omit for a local event. */
  synced_calendar_ids?: number[];
  /** Who a local event is for, in order: the first one's color is used. Ignored when it is put on a calendar. */
  profile_ids?: number[];
}

/** Body for PUT /api/events/<id>: only the fields to change. */
export type EventUpdateInput = Partial<
  Pick<NewEventInput, 'title' | 'start' | 'end' | 'all_day' | 'description' | 'synced_calendar_ids' | 'profile_ids'>
>;
