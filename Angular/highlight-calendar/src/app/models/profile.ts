/** A person who uses the calendar. Mirrors the /api/profiles JSON from Flask. */
export interface Profile {
  id: number;
  name: string;
  /** Icon name from the icon service; null shows the first letter of the name. */
  icon: string | null;
  /** #rrggbb. Events from the linked calendars are shown in this color. */
  color: string;
  /** YYYY-MM-DD */
  birth_date: string | null;
  /** Row ids of the synced calendars linked to this profile (see /api/calendar-accounts). */
  calendar_ids: number[];
  /** A profile for several people, e.g. a family: it can send events to other profiles' calendars. */
  is_multiple: boolean;
  /** Calendars of other profiles a multiple-user profile can send events to. Their events keep their owner's color. */
  shared_calendar_ids: number[];
  /** Linked calendars (own or shared) ticked automatically when this profile is chosen for an event. */
  primary_calendar_ids: number[];
}

export type ProfileInput = Omit<Profile, 'id'>;
