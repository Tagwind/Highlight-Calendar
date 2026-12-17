import { CalendarEvent, EventDraft } from '../models';
import { isAllDay, parseEventDate, parseISO } from './date-utils';

/** Timed events whose starts are further apart than this are two events (two practices on one day). */
const MAX_START_GAP_MS = 60 * 60_000;
const DAY_MS = 86_400_000;
/** Words that say nothing about which event it is. */
const FILLER = new Set(['a', 'an', 'the', 'and', '&', 'of', 'at', 'for', 'to', 'in', 'on', 'with']);

/** A title as a set of meaningful words: "The Spring Bake-Sale!" and "spring bake sale" come out the same. */
function words(title: string): Set<string> {
  return new Set(
    title
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '') // accents
      .split(/[^a-z0-9]+/)
      .filter((w) => w && !FILLER.has(w)),
  );
}

/**
 * Whether two titles name the same thing, allowing for how differently the same event gets written:
 * every word of the shorter one is in the longer ("Bake Sale" / "Spring Bake Sale"), or most words are shared.
 */
export function similarTitles(a: string, b: string): boolean {
  const [x, y] = [words(a), words(b)];
  if (!x.size || !y.size) return false;
  const shared = [...x].filter((w) => y.has(w)).length;
  return shared === Math.min(x.size, y.size) || shared / new Set([...x, ...y]).size >= 0.6;
}

/** First and last day an event is on, as local midnights. All-day events store an exclusive end. */
function eventDays(ev: CalendarEvent): [number, number] {
  const start = parseEventDate(ev.start);
  const end = parseEventDate(ev.end);
  const first = new Date(start.getFullYear(), start.getMonth(), start.getDate()).getTime();
  // An end at midnight (or an all-day event's exclusive end) belongs to the day before
  const lastMoment = new Date(Math.max(start.getTime(), end.getTime() - 1));
  const last = new Date(lastMoment.getFullYear(), lastMoment.getMonth(), lastMoment.getDate()).getTime();
  return [first, Math.max(first, last)];
}

/**
 * The existing event a draft most likely repeats, or null. A match is on a day the draft is on, with a similar
 * title, and, when both have a time, starting within an hour of it. Of several matches the one starting closest
 * to the draft is given.
 */
export function findDuplicate(draft: EventDraft, events: readonly CalendarEvent[]): CalendarEvent | null {
  const first = parseISO(draft.date);
  if (!first) return null;
  const last = (draft.end_date && parseISO(draft.end_date)) || first;
  const draftStart = draft.start_time ? new Date(`${draft.date}T${draft.start_time}:00`).getTime() : null;

  let best: CalendarEvent | null = null;
  let bestGap = Infinity;
  for (const ev of events) {
    const [evFirst, evLast] = eventDays(ev);
    if (evFirst > last.getTime() || evLast < first.getTime()) continue;
    if (!similarTitles(draft.title, ev.title)) continue;
    let gap = DAY_MS; // an all-day one on either side: any time that day counts, after a timed match
    if (draftStart !== null && !isAllDay(ev)) {
      gap = Math.abs(parseEventDate(ev.start).getTime() - draftStart);
      if (gap > MAX_START_GAP_MS) continue;
    }
    if (gap < bestGap) {
      best = ev;
      bestGap = gap;
    }
  }
  return best;
}
