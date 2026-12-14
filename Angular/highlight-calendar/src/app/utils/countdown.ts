import { CalendarEvent } from '../models';
import { parseEventDate } from './date-utils';

/** An event that is counting down in the header. */
export interface CountdownItem {
  /** Stable for one occurrence, so a popup is only shown once for it. */
  key: string;
  title: string;
  start: Date;
  end: Date;
  allDay: boolean;
}

/**
 * The events to count down to at `now`: the ones that haven't ended, soonest first. A repeating event only counts
 * as its next (or current) occurrence, so the header isn't filled with every date of one series.
 */
export function countdownItems(events: CalendarEvent[], now: Date): CountdownItem[] {
  const seenSeries = new Set<string>();
  return events
    .map((e) => ({
      event: e,
      item: {
        key: `${e.id}|${e.start}`,
        title: e.title,
        start: parseEventDate(e.start),
        end: parseEventDate(e.end),
        allDay: !!e.all_day || /^\d{4}-\d{2}-\d{2}$/.test(e.start),
      } satisfies CountdownItem,
    }))
    .filter(({ item }) => item.end > now)
    .sort((a, b) => a.item.start.getTime() - b.item.start.getTime())
    .filter(({ event }) => {
      if (!event.series_id) return true;
      if (seenSeries.has(event.series_id)) return false;
      seenSeries.add(event.series_id);
      return true;
    })
    .map(({ item }) => item);
}

/** "3d 4h", "4h 12m", "12m 08s" or "45s": how long until `item` starts, or what it is now if it already has. */
export function remainingText(item: CountdownItem, now: Date): string {
  const ms = item.start.getTime() - now.getTime();
  if (ms <= 0) return item.allDay ? 'Today' : 'Happening now';
  const total = Math.ceil(ms / 1000);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (days > 0) return hours ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return `${hours}h ${minutes.toString().padStart(2, '0')}m`;
  if (minutes > 0) return `${minutes}m ${seconds.toString().padStart(2, '0')}s`;
  return `${seconds}s`;
}
