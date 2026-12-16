import { TestBed } from '@angular/core/testing';
import { CalendarState } from './calendar-state';

describe('CalendarState selection', () => {
  let state: CalendarState;
  const day = new Date(2026, 11, 9, 15, 30);

  beforeEach(() => {
    state = TestBed.inject(CalendarState);
    state.view.set('month');
    state.date.set(new Date(2026, 11, 1));
    state.selected.set(null);
  });

  it('selects a day without leaving the month view', () => {
    state.select(day);
    expect(state.selected()).toEqual(new Date(2026, 11, 9));
    expect(state.view()).toBe('month');
    expect(state.date()).toEqual(new Date(2026, 11, 1));
  });

  it('clears the selection when moving to another month or picking a date', () => {
    state.select(day);
    state.step(1);
    expect(state.selected()).toBeNull();
    state.select(day);
    state.pick(new Date(2027, 0, 5));
    expect(state.selected()).toBeNull();
  });

  it('goes to the selected day when switching views, then clears it', () => {
    state.select(day);
    state.setView('day');
    expect(state.view()).toBe('day');
    expect(state.date()).toEqual(new Date(2026, 11, 9));
    expect(state.selected()).toBeNull();
  });

  it('opening a day clears the selection', () => {
    state.select(day);
    state.openDay(day);
    expect(state.selected()).toBeNull();
    expect(state.view()).toBe('day');
  });
});
