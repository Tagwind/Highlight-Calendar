export interface CalendarEvent {
  id?: string | number;
  title: string;
  start: string;   // ISO strings from Flask
  end: string;
  all_day?: boolean;
  color?: string;
}