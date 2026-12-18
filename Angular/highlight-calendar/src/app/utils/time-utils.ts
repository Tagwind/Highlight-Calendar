export type TimeFormat = '12' | '24';

/** The IANA zone this device is set to, e.g. "America/Chicago". */
export function deviceTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

/** The browser's own name for a zone ("america/chicago" becomes "America/Chicago"), or null if it doesn't know it. */
export function canonicalTimeZone(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return null;
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: trimmed }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

/** Browsers still list some zones under their old names; these are the names people search for instead. */
export const TIME_ZONE_SEARCH_NAMES: Record<string, string> = {
  'Asia/Calcutta': 'Kolkata',
  'Asia/Saigon': 'Ho Chi Minh City',
  'Asia/Katmandu': 'Kathmandu',
  'Asia/Rangoon': 'Yangon',
  'Europe/Kiev': 'Kyiv',
  'America/Buenos_Aires': 'Argentina',
  'America/Godthab': 'Nuuk Greenland',
  'Atlantic/Faeroe': 'Faroe',
  'Pacific/Ponape': 'Pohnpei',
  'Pacific/Truk': 'Chuuk',
};

/** Every zone this browser knows, for autocomplete. */
export function timeZoneList(): string[] {
  try {
    return [...new Set([...Intl.supportedValuesOf('timeZone'), 'UTC'])];
  } catch {
    return [deviceTimeZone(), 'UTC'];
  }
}

/** Formats a moment as a clock time such as "3:07 PM" or "15:07" in the given zone. */
export function timeFormatter(timeZone: string, format: TimeFormat): Intl.DateTimeFormat {
  // hourCycle rather than hour12: hour12 false can print midnight as "24:05"
  return new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
    hourCycle: format === '24' ? 'h23' : 'h12',
    timeZone,
  });
}

/** Today's date in the given zone, as YYYY-MM-DD. */
export function todayIn(timeZone: string): string {
  // en-CA writes dates as YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    new Date(),
  );
}

/** The time of day in the given zone, as minutes since midnight. */
export function minutesNowIn(timeZone: string, now = new Date()): number {
  const parts = new Intl.DateTimeFormat('en-GB', { hour: 'numeric', minute: 'numeric', hourCycle: 'h23', timeZone })
    .formatToParts(now);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return part('hour') * 60 + part('minute');
}

/**
 * True when `minutes` (since midnight) falls in the daily window from `start` to `end` (HH:MM), which may run past
 * midnight (23:00 to 06:00). The start is in the window and the end isn't. An empty start or end means no window.
 */
export function inTimeWindow(minutes: number, start: string, end: string): boolean {
  if (!start || !end) return false;
  const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
  const from = toMinutes(start);
  const to = toMinutes(end);
  if (from === to) return false;
  return from < to ? minutes >= from && minutes < to : minutes >= from || minutes < to;
}
