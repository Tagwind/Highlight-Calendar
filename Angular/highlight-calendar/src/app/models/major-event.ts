/**
 * A date Home counts down to. Mirrors /api/major-events.
 *   holiday: one of the holidays the calendar starts with; its date comes from a rule (`rule` says it in words).
 *   birthday: a profile's birthday, added by itself; name and date follow the profile.
 *   custom: one the user added, once or every year.
 */
export type MajorEventKind = 'holiday' | 'birthday' | 'custom';

export interface MajorEvent {
  id: number;
  kind: MajorEventKind;
  name: string;
  emoji: string;
  /** YYYY-MM-DD: a custom event's date, or the birth date; null for a holiday. */
  date: string | null;
  /** Comes back every year (always for holidays and birthdays). */
  yearly: boolean;
  /** When a holiday falls, in words, e.g. "4th Thursday of November"; null for others. */
  rule: string | null;
  /** The next day it falls on, today included, as YYYY-MM-DD; null for a one-off that has passed. */
  next: string | null;
  /** The age a birthday's profile turns on `next`; null for others. */
  turning: number | null;
  /** Set on a birthday. */
  profile_id: number | null;
  /** Removed: a holiday or birthday that is kept so it can be restored. Not counted down to. */
  hidden: boolean;
}

/** Body for POST /api/major-events. */
export interface NewMajorEventInput {
  name: string;
  /** YYYY-MM-DD */
  date: string;
  yearly: boolean;
  emoji?: string;
}
