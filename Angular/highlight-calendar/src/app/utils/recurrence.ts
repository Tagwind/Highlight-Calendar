import { Recurrence, RepeatFrequency, Weekday } from '../models';

export const WEEKDAYS: { value: Weekday; label: string }[] = [
  { value: 'MO', label: 'Mon' },
  { value: 'TU', label: 'Tue' },
  { value: 'WE', label: 'Wed' },
  { value: 'TH', label: 'Thu' },
  { value: 'FR', label: 'Fri' },
  { value: 'SA', label: 'Sat' },
  { value: 'SU', label: 'Sun' },
];

const UNITS: Record<RepeatFrequency, [string, string]> = {
  daily: ['day', 'days'],
  weekly: ['week', 'weeks'],
  monthly: ['month', 'months'],
  yearly: ['year', 'years'],
};

/** "day" or "days" and so on, for the unit next to "Every 2". */
export function unitLabel(freq: RepeatFrequency, interval: number): string {
  return UNITS[freq][interval === 1 ? 0 : 1];
}

/** The weekday of a date as the API names it. */
export function weekdayOf(date: Date): Weekday {
  return WEEKDAYS[(date.getDay() + 6) % 7].value; // Date counts from Sunday
}

/** "Every week on Mon, Wed, until Jan 12, 2027": what a repeat does, in words. */
export function describeRecurrence(rule: Omit<Recurrence, 'timezone'>): string {
  const interval = rule.interval ?? 1;
  let text = interval === 1 ? `Every ${UNITS[rule.freq][0]}` : `Every ${interval} ${UNITS[rule.freq][1]}`;
  if (rule.freq === 'weekly' && rule.weekdays?.length) {
    const names = WEEKDAYS.filter((d) => rule.weekdays?.includes(d.value)).map((d) => d.label);
    text += ` on ${names.join(', ')}`;
  }
  const ends = rule.ends;
  if (ends?.type === 'after') text += `, ${ends.count} ${ends.count === 1 ? 'time' : 'times'}`;
  if (ends?.type === 'on') {
    const [y, m, d] = ends.date.split('-').map(Number);
    text += `, until ${new Date(y, m - 1, d).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`;
  }
  return text;
}
