import { CalendarEvent } from '../models';
import { describeMinutes, dueReminders, reminderItems, relativeStart } from './reminders';

const at = (h: number, m = 0) => new Date(2026, 11, 20, h, m);

function event(overrides: Partial<CalendarEvent>): CalendarEvent {
  return {
    id: 1,
    title: 'Dentist',
    start: at(10).toISOString(),
    end: at(11).toISOString(),
    reminder_minutes: 15,
    ...overrides,
  };
}

describe('reminderItems', () => {
  it('works out when each reminder goes off, and skips events without one', () => {
    const items = reminderItems([
      event({}),
      event({ id: 2, reminder_minutes: null }),
      event({ id: 3, reminder_minutes: undefined }),
    ]);
    expect(items).toHaveLength(1);
    expect(items[0].at).toEqual(at(9, 45));
    expect(items[0].allDay).toBe(false);
  });

  it('counts an all-day event from local midnight', () => {
    const [item] = reminderItems([
      event({ start: '2026-12-20', end: '2026-12-21', all_day: true, reminder_minutes: 60 }),
    ]);
    expect(item.allDay).toBe(true);
    expect(item.at).toEqual(new Date(2026, 11, 19, 23, 0));
  });

  it('gives a new key when the event moves or the reminder changes, so it goes off again', () => {
    const [a] = reminderItems([event({})]);
    const [moved] = reminderItems([event({ start: at(12).toISOString(), end: at(13).toISOString() })]);
    const [changed] = reminderItems([event({ reminder_minutes: 30 })]);
    expect(new Set([a.key, moved.key, changed.key]).size).toBe(3);
  });
});

describe('dueReminders', () => {
  const items = reminderItems([
    event({ id: 1, title: 'Later', start: at(12).toISOString(), end: at(13).toISOString(), reminder_minutes: 5 }),
    event({ id: 2, title: 'Soon' }),
  ]);

  it('is empty before a reminder goes off', () => {
    expect(dueReminders(items, at(9, 44))).toEqual([]);
  });

  it('includes a reminder from the moment it goes off', () => {
    expect(dueReminders(items, at(9, 45)).map((i) => i.title)).toEqual(['Soon']);
  });

  it('still shows a missed reminder shortly after the start, but not long after', () => {
    expect(dueReminders(items, at(10, 14)).map((i) => i.title)).toEqual(['Soon']);
    expect(dueReminders(items, at(10, 15))).toEqual([]);
  });

  it('lists several at once, soonest event first', () => {
    const both = reminderItems([
      event({ id: 1, title: 'Second', start: at(10, 5).toISOString(), reminder_minutes: 30 }),
      event({ id: 2, title: 'First', start: at(10).toISOString(), reminder_minutes: 30 }),
    ]);
    expect(dueReminders(both, at(9, 50)).map((i) => i.title)).toEqual(['First', 'Second']);
  });

  it('never shows one for an event that is over', () => {
    const short = reminderItems([
      event({ start: at(10).toISOString(), end: at(10, 5).toISOString(), reminder_minutes: 0 }),
    ]);
    expect(dueReminders(short, at(10, 6))).toEqual([]);
  });
});

describe('relativeStart', () => {
  it('describes how far off the start is', () => {
    expect(relativeStart(at(10), at(10))).toBe('now');
    expect(relativeStart(at(10), at(9, 59))).toBe('in 1 minute');
    expect(relativeStart(at(10), at(9, 45))).toBe('in 15 minutes');
    expect(relativeStart(at(10), at(10, 5))).toBe('5 minutes ago');
    expect(relativeStart(at(12), at(10))).toBe('in 2 hours');
    expect(relativeStart(new Date(2026, 11, 23, 10), at(10))).toBe('in 3 days');
  });
});

describe('describeMinutes', () => {
  it('puts a reminder lead time into words', () => {
    expect(describeMinutes(0)).toBe('at the start');
    expect(describeMinutes(1)).toBe('1 minute before');
    expect(describeMinutes(90)).toBe('1 hour 30 minutes before');
    expect(describeMinutes(2 * 1440)).toBe('2 days before');
  });
});
