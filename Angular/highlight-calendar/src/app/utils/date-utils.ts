const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export const stripTime = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

export const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate();

export const toISO = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function parseISO(s: string): Date | null {
  if (!s) return null;
  const d = new Date(s + 'T00:00:00');
  return isNaN(d.getTime()) ? null : d;
}

export function weekRange(date: Date) {
  const start = stripTime(date);
  start.setDate(start.getDate() - start.getDay()); // back to Sunday
  const end = new Date(start);
  end.setDate(start.getDate() + 6);
  return { start, end };
}

/** Plain dates (Google all-day events) are local calendar days, not UTC moments */
export function parseEventDate(s: string): Date {
  if (DATE_ONLY.test(s)) {
    const [y, m, d] = s.split('-').map(Number);
    return new Date(y, m - 1, d);
  }
  return new Date(s);
}

export const isAllDay = (ev: { all_day?: boolean; start: string }) =>
  !!ev.all_day || DATE_ONLY.test(ev.start);
