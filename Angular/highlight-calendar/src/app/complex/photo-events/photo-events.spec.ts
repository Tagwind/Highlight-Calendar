import { Component, signal, input, model, output } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { IconService } from '../../services';
import { EventDraft } from '../../models';
import { EventFormDialog } from '../event-form-dialog/event-form-dialog';
import { PhotoEvents } from './photo-events';

/** Stands in for the event form, which loads profiles from the server as soon as it is shown. */
@Component({ selector: 'hl-event-form-dialog', template: '' })
class FakeEventForm {
  readonly open = model(false);
  readonly draft = input<EventDraft | null>(null);
  readonly saved = output<void>();
}

const draft = (changes: Partial<EventDraft> = {}): EventDraft => ({
  title: 'Bake sale',
  date: '2026-03-14',
  end_date: null,
  start_time: '09:00',
  end_time: '13:00',
  location: null,
  notes: null,
  ...changes,
});

describe('PhotoEvents', () => {
  let component: PhotoEvents;
  let fixture: ComponentFixture<PhotoEvents>;
  // `when` is protected: reached through a loose view for the test
  const when = (d: EventDraft) => (component as unknown as { when(d: EventDraft): string }).when(d);

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      // The real one fetches icons/*.svg, which there is no server for in a test
      providers: [{ provide: IconService, useValue: { icons: signal({}) } }],
      imports: [PhotoEvents],
    })
      .overrideComponent(PhotoEvents, { remove: { imports: [EventFormDialog] }, add: { imports: [FakeEventForm] } })
      .compileComponents();

    fixture = TestBed.createComponent(PhotoEvents);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('describes when a found event is', () => {
    const day = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
    const sat = day.format(new Date(2026, 2, 14));
    const sun = day.format(new Date(2026, 2, 15));
    expect(when(draft())).toBe(`${sat} · 9:00 AM – 1:00 PM`);
    expect(when(draft({ end_time: null }))).toBe(`${sat} · 9:00 AM`);
    expect(when(draft({ start_time: null, end_time: null }))).toBe(`${sat} · All day`);
    expect(when(draft({ start_time: null, end_time: null, end_date: '2026-03-15' }))).toBe(`${sat} – ${sun} · All day`);
    expect(when(draft({ start_time: '00:05', end_time: '12:30' }))).toBe(`${sat} · 12:05 AM – 12:30 PM`);
  });
});
