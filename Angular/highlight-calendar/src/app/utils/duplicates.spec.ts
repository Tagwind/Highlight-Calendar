import { CalendarEvent, EventDraft } from '../models';
import { findDuplicate, similarTitles } from './duplicates';

const draft = (changes: Partial<EventDraft> = {}): EventDraft => ({
  title: 'Spring Bake Sale',
  date: '2026-03-14',
  end_date: null,
  start_time: '09:00',
  end_time: '13:00',
  location: null,
  notes: null,
  ...changes,
});

/** A timed event, in this device's zone like the drafts. */
const timed = (title: string, start: string, end: string, id = 1): CalendarEvent => ({
  id,
  title,
  start: new Date(start).toISOString(),
  end: new Date(end).toISOString(),
});
const allDay = (title: string, start: string, end: string, id = 1): CalendarEvent => ({
  id,
  title,
  start,
  end,
  all_day: true,
});

describe('similarTitles', () => {
  it('matches the same event written differently', () => {
    expect(similarTitles('Spring Bake Sale', 'spring bake-sale!')).toBe(true);
    expect(similarTitles('Bake Sale', 'Spring Bake Sale')).toBe(true);
    expect(similarTitles('The Spring Bake Sale', 'Spring Bake Sale at the Gym')).toBe(true);
    expect(similarTitles('Café Night', 'cafe night')).toBe(true);
  });

  it('keeps different events apart', () => {
    expect(similarTitles('Bake Sale', 'Soccer Practice')).toBe(false);
    expect(similarTitles('Soccer Practice', 'Soccer Game')).toBe(false);
    expect(similarTitles('Dentist - Emma', 'Dentist - Jack')).toBe(false);
    expect(similarTitles('!!!', 'Bake Sale')).toBe(false);
  });
});

describe('findDuplicate', () => {
  it('finds the same event on the same day at about the same time', () => {
    const same = timed('Bake Sale', '2026-03-14T09:00:00', '2026-03-14T13:00:00', 7);
    expect(findDuplicate(draft(), [same])?.id).toBe(7);
    const halfHourOff = timed('Bake Sale', '2026-03-14T09:30:00', '2026-03-14T12:00:00', 8);
    expect(findDuplicate(draft(), [halfHourOff])?.id).toBe(8);
  });

  it('ignores a similar title on another day or hours apart', () => {
    expect(findDuplicate(draft(), [timed('Spring Bake Sale', '2026-03-15T09:00:00', '2026-03-15T13:00:00')])).toBe(
      null,
    );
    expect(findDuplicate(draft(), [timed('Spring Bake Sale', '2026-03-14T15:00:00', '2026-03-14T17:00:00')])).toBe(
      null,
    );
    expect(findDuplicate(draft(), [timed('Soccer', '2026-03-14T09:00:00', '2026-03-14T10:00:00')])).toBe(null);
  });

  it('matches when either one is all-day', () => {
    const wholeDay = allDay('Spring Bake Sale', '2026-03-14', '2026-03-15', 3);
    expect(findDuplicate(draft(), [wholeDay])?.id).toBe(3);
    const timedOne = timed('Bake Sale', '2026-03-14T16:00:00', '2026-03-14T17:00:00', 4);
    expect(findDuplicate(draft({ start_time: null, end_time: null }), [timedOne])?.id).toBe(4);
  });

  it("doesn't count an all-day event's exclusive end day", () => {
    const dayBefore = allDay('Spring Bake Sale', '2026-03-13', '2026-03-14');
    expect(findDuplicate(draft({ start_time: null, end_time: null }), [dayBefore])).toBe(null);
  });

  it('matches a multi-day draft against any of its days', () => {
    const camp = draft({ title: 'Summer Camp', date: '2026-07-06', end_date: '2026-07-10', start_time: null });
    expect(findDuplicate(camp, [allDay('Summer camp', '2026-07-08', '2026-07-09', 9)])?.id).toBe(9);
    expect(findDuplicate(camp, [allDay('Summer camp', '2026-07-11', '2026-07-12')])).toBe(null);
  });

  it('picks the closest start of several matches', () => {
    const early = timed('Bake Sale', '2026-03-14T08:15:00', '2026-03-14T09:00:00', 1);
    const close = timed('Bake Sale', '2026-03-14T09:05:00', '2026-03-14T12:00:00', 2);
    expect(findDuplicate(draft(), [early, close])?.id).toBe(2);
  });
});
