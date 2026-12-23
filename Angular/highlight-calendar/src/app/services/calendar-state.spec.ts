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

describe('CalendarState zoom', () => {
  let state: CalendarState;

  beforeEach(() => {
    localStorage.removeItem('hl-calendar-zoom');
    TestBed.resetTestingModule();
    state = TestBed.inject(CalendarState);
    state.view.set('month');
  });

  it('starts at normal size and steps in and out within the limits', () => {
    expect(state.zoom()).toBe(1);
    state.zoomBy(1);
    expect(state.zoom()).toBe(1.25);
    for (let i = 0; i < 10; i++) state.zoomBy(1);
    expect(state.zoom()).toBe(2);
    for (let i = 0; i < 10; i++) state.zoomBy(-1);
    expect(state.zoom()).toBe(0.75);
  });

  it('steps from a pinch to the next whole step', () => {
    state.setZoom(1.1);
    expect(state.zoom()).toBe(1.1);
    state.zoomBy(1);
    expect(state.zoom()).toBe(1.25);
    state.setZoom(1.1);
    state.zoomBy(-1);
    expect(state.zoom()).toBe(1);
  });

  it('keeps a zoom for each view, and remembers them', () => {
    state.setZoom(1.5);
    state.setView('day');
    expect(state.zoom()).toBe(1);
    state.setZoom(0.75);
    expect(JSON.parse(localStorage.getItem('hl-calendar-zoom')!)).toEqual({ month: 1.5, week: 1, day: 0.75 });

    TestBed.resetTestingModule();
    const again = TestBed.inject(CalendarState);
    expect(again.zoom()).toBe(1.5); // opens on the month view
    again.view.set('day');
    expect(again.zoom()).toBe(0.75);
    localStorage.removeItem('hl-calendar-zoom');
  });
});

describe('CalendarState zoom reset', () => {
  it('sets only the view showing back to normal size', () => {
    localStorage.removeItem('hl-calendar-zoom');
    TestBed.resetTestingModule();
    const state = TestBed.inject(CalendarState);
    state.view.set('week');
    state.setZoom(1.6);
    state.view.set('day');
    state.setZoom(2);
    state.resetZoom();
    expect(state.zoom()).toBe(1);
    state.view.set('week');
    expect(state.zoom()).toBe(1.6);
    localStorage.removeItem('hl-calendar-zoom');
  });
});
