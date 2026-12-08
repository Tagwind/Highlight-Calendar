export interface CalendarEvent {
  id?: string | number;
  title: string;
  start: string;   // ISO strings from Flask
  end: string;
  all_day?: boolean;
  color?: string;
  /** Set when the event's calendar is linked to a profile (color is then the profile's). */
  profile_id?: number | null;
}