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
