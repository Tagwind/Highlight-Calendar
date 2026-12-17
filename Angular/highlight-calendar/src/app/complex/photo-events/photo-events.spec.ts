import { Component, signal, input, model, output } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ApiClient, AppSettingsService, EventService, IconService } from '../../services';
import { CalendarEvent, EventDraft } from '../../models';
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

  // What the fake AI finds in the photo, and what the fake server says is already on the calendar
  let found: EventDraft[];
  let onCalendar: CalendarEvent[];
  const view = () => component as unknown as { formOpen(): boolean; stage(): string };
  const pickPhoto = async () => {
    const input = { files: [new Blob(['x'])] } as unknown as HTMLInputElement;
    await (component as unknown as { onPicked(i: HTMLInputElement): Promise<void> }).onPicked(input);
    fixture.detectChanges();
  };

  beforeAll(() => {
    // jsdom has no modal dialogs
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.open = false;
    };
  });

  beforeEach(async () => {
    found = [draft()];
    onCalendar = [];
    await TestBed.configureTestingModule({
      providers: [
        // The real one fetches icons/*.svg, which there is no server for in a test
        { provide: IconService, useValue: { icons: signal({}) } },
        { provide: EventService, useValue: { draftsFromImage: async () => found } },
        { provide: ApiClient, useValue: { get: async () => onCalendar } },
        // The real one loads its values through ApiClient, which only answers with events here
        { provide: AppSettingsService, useValue: { effectiveTimeZone: () => 'UTC', timeFormat: () => '12' } },
      ],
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

  it('opens a single new event straight in the form', async () => {
    await pickPhoto();
    expect(view().stage()).toBe('review');
    expect(view().formOpen()).toBe(true);
  });

  it('marks an event that is already on the calendar, and lists it instead of opening it', async () => {
    onCalendar = [
      {
        id: 1,
        title: 'Spring Bake Sale',
        start: new Date(2026, 2, 14, 9).toISOString(),
        end: new Date(2026, 2, 14, 13).toISOString(),
      },
    ];
    await pickPhoto();
    expect(view().formOpen()).toBe(false);
    const text = (fixture.nativeElement as HTMLElement).ownerDocument.body.textContent ?? '';
    expect(text).toContain('Already on your calendar?');
    expect(text).toContain('Spring Bake Sale');
  });

  it('marks only the events that match', async () => {
    found = [draft(), draft({ title: 'Book fair' })];
    onCalendar = [{ id: 1, title: 'Bake Sale', start: '2026-03-14', end: '2026-03-15', all_day: true }];
    await pickPhoto();
    const items = [...(fixture.nativeElement as HTMLElement).querySelectorAll('.found__item')];
    expect(items.length).toBe(2);
    expect(items[0].textContent).toContain('Already on your calendar?');
    expect(items[1].textContent).not.toContain('Already on your calendar?');
  });
});
