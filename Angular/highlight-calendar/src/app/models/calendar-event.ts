export type RepeatFrequency = 'daily' | 'weekly' | 'monthly' | 'yearly';
export type Weekday = 'MO' | 'TU' | 'WE' | 'TH' | 'FR' | 'SA' | 'SU';
export type RepeatEnds = { type: 'never' } | { type: 'on'; date: string } | { type: 'after'; count: number };

/** How an event repeats, as the form sends it and the API returns it. */
export interface Recurrence {
  freq: RepeatFrequency;
  /** Every 2 weeks is freq 'weekly' with interval 2. Defaults to 1. */
  interval?: number;
  /** Only for weekly. Defaults to the weekday of the start. */
  weekdays?: Weekday[];
  /** `date` is YYYY-MM-DD, inclusive. */
  ends?: RepeatEnds;
  /** IANA zone the repeat is worked out in, so 9am stays 9am when the clocks change. */
  timezone: string;
}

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
  /** Who the event was made for, in order. Empty for events pulled from a calendar (see profile_id). */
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
  /** Set on every occurrence of a repeating event. */
  series_id?: string | null;
  /** The rule a repeating event follows; null or missing for a single event. */
  recurrence?: Recurrence | null;
  /** Shown in the header's countdown until the event ends. */
  countdown?: boolean;
  /** Minutes before the start that a reminder goes off (a dialog here, and a popup on its calendars). Null for none. */
  reminder_minutes?: number | null;
}

/** What an edit changes for an event that repeats: just this one, or every one in the series. */
export type EditScope = 'this' | 'all';
/** What a delete removes for an event that repeats. */
export type DeleteScope = 'this' | 'following' | 'all';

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
  /** Who the event is for, in order. Their colors are used, so a family event stays in the family's color. */
  profile_ids?: number[];
  /** Makes the event repeat. It is created as a run of events, a few months ahead and topped up over time. */
  recurrence?: Recurrence;
  /** Show the event in the header's countdown until it ends. */
  countdown?: boolean;
  /** Remind this many minutes before the start (0 to 40320). Null or left out for no reminder. */
  reminder_minutes?: number | null;
}

/** Body for PUT /api/events/<id>: only the fields to change. */
export type EventUpdateInput = Partial<
  Pick<
    NewEventInput,
    | 'title'
    | 'start'
    | 'end'
    | 'all_day'
    | 'description'
    | 'synced_calendar_ids'
    | 'profile_ids'
    | 'countdown'
    | 'reminder_minutes'
  >
> & {
  /** For an event that repeats. 'all' changes the title, description, time of day, calendars and profiles of all. */
  scope?: EditScope;
};

/**
 * An event the AI read from a photo (POST /api/events/from-image). Only a suggestion: it is opened in the event
 * form to be checked and saved. Dates are YYYY-MM-DD and times HH:MM, local to the calendar.
 */
export interface EventDraft {
  title: string;
  date: string;
  /** Only for an event over several days. */
  end_date: string | null;
  /** No start time means an all-day event. */
  start_time: string | null;
  end_time: string | null;
  location: string | null;
  notes: string | null;
  /** Who it is for (profile ids), when that was said, e.g. names in an email's subject. */
  profile_ids?: number[];
}

/**
 * An event the AI found, saved and waiting to be checked (GET /api/pending-events). Adding it to the calendar or
 * dismissing it removes it. Events found together (one photo, one email) share a batch_id.
 */
export interface PendingEvent extends EventDraft {
  id: number;
  batch_id: string;
  /** Where it was found: 'photo', later 'email'. */
  source: string;
  /** More about where it came from, e.g. who sent the email. */
  source_detail: string | null;
  /** Who it is for; empty when not said. */
  profile_ids: number[];
  /** ISO, UTC. */
  created_at: string;
}
