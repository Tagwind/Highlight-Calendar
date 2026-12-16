import { CalendarEvent } from '../models';
import { isAllDay, parseEventDate } from './date-utils';

/** The longest reminder: 4 weeks, as Google allows (the backend checks the same). */
export const MAX_REMINDER_MINUTES = 40_320;

/**
 * A reminder missed while the screen was off still shows until this long after the event started. Later than that
 * it would only be noise.
 */
export const LATE_GRACE_MS = 15 * 60_000;

/** An event's reminder that has gone off. */
export interface ReminderItem {
  /**
   * One occurrence's reminder. It includes the start and the minutes, so moving the event or changing its reminder
   * makes it go off again.
   */
  key: string;
  eventId: string | number | undefined;
  title: string;
  start: Date;
  end: Date;
  allDay: boolean;
  minutes: number;
  /** When it goes off. */
  at: Date;
}

/** Every event's reminder, whether it is due yet or not. Events without a reminder are left out. */
export function reminderItems(events: CalendarEvent[]): ReminderItem[] {
  return events.flatMap((e) => {
    const minutes = e.reminder_minutes;
    if (minutes === null || minutes === undefined || minutes < 0) return [];
    const start = parseEventDate(e.start);
    return [
      {
        key: `${e.id}|${e.start}|${minutes}`,
        eventId: e.id,
        title: e.title,
        start,
        end: parseEventDate(e.end),
        allDay: isAllDay(e),
        minutes,
        at: new Date(start.getTime() - minutes * 60_000),
      },
    ];
  });
}

/**
 * The reminders to show at `now`: gone off, and the event neither over nor started more than LATE_GRACE_MS ago.
 * Soonest event first.
 */
export function dueReminders(items: ReminderItem[], now: Date): ReminderItem[] {
  const t = now.getTime();
  return items
    .filter((i) => i.at.getTime() <= t && t < i.end.getTime() && t < i.start.getTime() + LATE_GRACE_MS)
    .sort((a, b) => a.start.getTime() - b.start.getTime());
}

/** "in 15 minutes", "now", "5 minutes ago", "in 2 hours", "in 3 days": how far the event's start is from `now`. */
export function relativeStart(start: Date, now: Date): string {
  const minutes = Math.round((start.getTime() - now.getTime()) / 60_000);
  if (minutes === 0) return 'now';
  const ago = minutes < 0;
  const n = Math.abs(minutes);
  const [count, unit] =
    n < 60 ? [n, 'minute'] : n < 48 * 60 ? [Math.round(n / 60), 'hour'] : [Math.round(n / 1440), 'day'];
  const phrase = `${count} ${unit}${count === 1 ? '' : 's'}`;
  return ago ? `${phrase} ago` : `in ${phrase}`;
}

/** "15 minutes", "1 hour", "1 hour 30 minutes", "2 days": a reminder's lead time, for the form's hint. */
export function describeMinutes(total: number): string {
  if (total === 0) return 'at the start';
  const days = Math.floor(total / 1440);
  const hours = Math.floor((total % 1440) / 60);
  const minutes = total % 60;
  const part = (n: number, unit: string) => (n ? [`${n} ${unit}${n === 1 ? '' : 's'}`] : []);
  return [...part(days, 'day'), ...part(hours, 'hour'), ...part(minutes, 'minute')].join(' ') + ' before';
}
