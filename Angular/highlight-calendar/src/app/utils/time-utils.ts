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

/** "today at 3:00 PM", "yesterday at 3:00 PM" or "on Dec 14 at 3:00 PM", in this device's time zone. */
export function formatWhen(at: Date, format: TimeFormat): string {
  const time = timeFormatter(deviceTimeZone(), format).format(at);
  const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startOf(new Date()) - startOf(at)) / 86_400_000);
  if (days === 0) return `today at ${time}`;
  if (days === 1) return `yesterday at ${time}`;
  return `on ${at.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} at ${time}`;
}
