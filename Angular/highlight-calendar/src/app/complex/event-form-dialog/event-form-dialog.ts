import { Component, computed, effect, inject, input, model, output, resource, signal, untracked } from '@angular/core';
import {
  AvatarComponent,
  Checkbox,
  DatePicker,
  DatePickerValue,
  Dialog,
  TimePicker,
  Toggle,
} from '../../base-components';
import { CalendarAccount, SyncedCalendar, CalendarEvent, NewEventInput } from '../../models';
import { EventService, ProfileService } from '../../services';
import { isAllDay, parseEventDate, sameDay, stripTime, toISO } from '../../utils/date-utils';

const DAY_MS = 86_400_000;
const DEFAULT_START_HOUR = 9;
const WRITABLE_ROLES = ['owner', 'writer'];

/** A calendar a profile has, and whether the event can be sent to it. */
interface CalendarChoice {
  id: number;
  name: string;
  account: string;
  writable: boolean;
  /** Why it can't be chosen. */
  reason: string | null;
}

interface ProfileGroup {
  id: number;
  name: string;
  color: string;
  calendars: CalendarChoice[];
}

const pad = (n: number) => String(n).padStart(2, '0');
const toTime = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const addDays = (d: Date, days: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);

/** A day plus an "HH:mm" time, as a local Date. Null while the time is empty. */
function combine(date: Date, time: string): Date | null {
  const match = /^(\d{2}):(\d{2})$/.exec(time);
  if (!match) return null;
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), Number(match[1]), Number(match[2]));
}

/**
 * Dialog for adding or editing an event. When adding, the event can be sent to any of the calendars of the
 * chosen profiles; with no calendar ticked it is saved on this calendar only. When `event` is set the dialog
 * edits that event instead: the form is filled in, and saving changes it (and updates it at Google).
 *   <hl-event-form-dialog [(open)]="open" [date]="day" [event]="selected" (saved)="reload()" />
 */
@Component({
  selector: 'hl-event-form-dialog',
  imports: [AvatarComponent, Checkbox, DatePicker, Dialog, TimePicker, Toggle],
  templateUrl: './event-form-dialog.html',
  styleUrl: './event-form-dialog.scss',
})
export class EventFormDialog {
  readonly open = model(false);
  /** Day the dates start on (the day being viewed). Defaults to today. */
  readonly date = input<Date | null>(null);
  /** The event to edit. Leave empty to add a new one. */
  readonly event = input<CalendarEvent | null>(null);
  /** At least one event was created. */
  readonly saved = output<void>();

  private readonly profileService = inject(ProfileService);
  private readonly eventService = inject(EventService);

  protected readonly profiles = this.profileService.profiles.value;

  // Loaded each time the dialog opens, so changes made in Settings show up straight away
  private readonly accounts = resource({
    params: () => (this.open() ? true : undefined),
    loader: async ({ abortSignal }): Promise<CalendarAccount[]> => {
      const res = await fetch('/api/calendar-accounts', { signal: abortSignal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
    defaultValue: [],
  });
  protected readonly calendarsLoading = this.accounts.isLoading;
  protected readonly calendarsFailed = computed(() => this.accounts.status() === 'error');

  // ── Edit mode ─────────────────────────────────────────────────
  protected readonly isEdit = computed(() => !!this.event());
  /** Events on a read-only calendar or a pull-only account are shown, but can't be changed. */
  protected readonly readOnly = computed(() => this.event()?.editable === false);
  /** The calendar the edited event lives on. It can't be moved to another one. */
  protected readonly eventCalendar = computed(() => {
    const id = this.event()?.synced_calendar_id;
    if (id == null) return null;
    for (const account of this.accounts.value()) {
      const cal = account.calendars.find((c) => c.id === id);
      if (cal) return { name: cal.summary || cal.calendar_id, account: account.email };
    }
    return null;
  });

  // ── Form state ────────────────────────────────────────────────
  protected readonly title = signal('');
  protected readonly allDay = signal(false);
  protected readonly startDate = signal<Date | null>(null);
  protected readonly startTime = signal('');
  protected readonly endDate = signal<Date | null>(null);
  protected readonly endTime = signal('');
  protected readonly repeats = signal(false);
  protected readonly countdown = signal(false);
  protected readonly profileIds = signal<number[]>([]);
  protected readonly calendarIds = signal<number[]>([]);
  protected readonly description = signal('');

  protected readonly submitted = signal(false);
  protected readonly saving = signal(false);
  /** Set after some calendars failed: Add now only retries the ones still ticked. */
  protected readonly retrying = signal(false);
  protected readonly problems = signal<string[]>([]);

  constructor() {
    effect(() => {
      if (this.open()) untracked(() => this.reset());
    });
  }

  private reset() {
    const editing = this.event();
    if (editing) this.fill(editing);
    else this.fillDefaults();
    this.repeats.set(false);
    this.countdown.set(false);
    this.profileIds.set([]);
    this.calendarIds.set([]);
    this.submitted.set(false);
    this.saving.set(false);
    this.retrying.set(false);
    this.problems.set([]);
    this.profileService.profiles.reload();
  }

  /** A new event: an hour long, starting at the next full hour today or 9 am on another day. */
  private fillDefaults() {
    const now = new Date();
    const day = stripTime(this.date() ?? now);
    const start = sameDay(day, now)
      ? new Date(day.getFullYear(), day.getMonth(), day.getDate(), now.getHours() + 1)
      : new Date(day.getFullYear(), day.getMonth(), day.getDate(), DEFAULT_START_HOUR);
    const end = new Date(start.getTime() + 60 * 60_000);

    this.title.set('');
    this.allDay.set(false);
    this.startDate.set(stripTime(start));
    this.startTime.set(toTime(start));
    this.endDate.set(stripTime(end));
    this.endTime.set(toTime(end));
    this.description.set('');
  }

  /** An existing event. All-day events store an exclusive end day, so the form shows the day before it. */
  private fill(ev: CalendarEvent) {
    const allDay = isAllDay(ev);
    const start = parseEventDate(ev.start);
    const end = parseEventDate(ev.end);
    const firstDay = stripTime(start);

    this.title.set(ev.title);
    this.description.set(ev.description ?? '');
    this.allDay.set(allDay);
    this.startDate.set(firstDay);
    if (allDay) {
      const lastDay = addDays(stripTime(end), -1);
      this.endDate.set(lastDay < firstDay ? firstDay : lastDay);
      // Times to start from if the event is switched to a timed one
      this.startTime.set(`${pad(DEFAULT_START_HOUR)}:00`);
      this.endTime.set(`${pad(DEFAULT_START_HOUR + 1)}:00`);
    } else {
      this.endDate.set(stripTime(end));
      this.startTime.set(toTime(start));
      this.endTime.set(toTime(end));
    }
  }

  // ── Profiles and their calendars ──────────────────────────────
  protected readonly groups = computed<ProfileGroup[]>(() => {
    const byId = new Map<number, { account: CalendarAccount; cal: SyncedCalendar }>();
    for (const account of this.accounts.value()) {
      for (const cal of account.calendars) byId.set(cal.id, { account, cal });
    }
    return this.profiles()
      .filter((p) => this.profileIds().includes(p.id))
      .map((p) => ({
        id: p.id,
        name: p.name,
        color: p.color,
        calendars: p.calendar_ids.flatMap((id) => {
          const hit = byId.get(id);
          return hit ? [this.choice(hit.account, hit.cal)] : [];
        }),
      }));
  });

  private choice(account: CalendarAccount, cal: SyncedCalendar): CalendarChoice {
    let reason: string | null = null;
    if (!cal.sync_enabled) reason = 'Syncing is switched off for this calendar';
    else if (account.sync_direction !== 'two_way') reason = 'Pull-only account: turn on two-way sync in Settings';
    else if (account.can_write === false) reason = 'Reconnect this account to allow editing';
    else if (cal.access_role && !WRITABLE_ROLES.includes(cal.access_role)) reason = 'Read-only calendar';
    return { id: cal.id, name: cal.summary || cal.calendar_id, account: account.email, writable: !reason, reason };
  }

  protected firstLetter(name: string) {
    return name.trim().charAt(0).toUpperCase();
  }

  protected toggleProfile(id: number) {
    this.profileIds.update((ids) => (ids.includes(id) ? ids.filter((i) => i !== id) : [...ids, id]));
    // Calendars of a profile that is no longer chosen are dropped
    const visible = new Set(this.groups().flatMap((g) => g.calendars.map((c) => c.id)));
    this.calendarIds.update((ids) => ids.filter((i) => visible.has(i)));
  }

  protected setCalendar(id: number, checked: boolean) {
    this.calendarIds.update((ids) => (checked ? [...new Set([...ids, id])] : ids.filter((i) => i !== id)));
  }

  // ── Dates and times ───────────────────────────────────────────
  /** All-day events only have dates; the others combine date and time. */
  private moment(date: Date | null, time: string): Date | null {
    if (!date) return null;
    return this.allDay() ? date : combine(date, time);
  }

  private startMoment() {
    return this.moment(this.startDate(), this.startTime());
  }

  private endMoment() {
    return this.moment(this.endDate(), this.endTime());
  }

  protected onStartDate(value: DatePickerValue) {
    this.moveStart(() => this.startDate.set(value instanceof Date ? stripTime(value) : null));
  }

  protected onStartTime(time: string) {
    this.moveStart(() => this.startTime.set(time));
  }

  protected onEndDate(value: DatePickerValue) {
    this.endDate.set(value instanceof Date ? stripTime(value) : null);
  }

  /** Moving the start carries the end along, so the event keeps its length. */
  private moveStart(change: () => void) {
    const before = this.startMoment();
    const end = this.endMoment();
    const gap = before && end ? end.getTime() - before.getTime() : null;
    change();
    const start = this.startMoment();
    if (!start || gap === null || gap < 0) return;
    const next = this.allDay() ? addDays(start, Math.round(gap / DAY_MS)) : new Date(start.getTime() + gap);
    this.endDate.set(stripTime(next));
    if (!this.allDay()) this.endTime.set(toTime(next));
  }

  // ── Validation ────────────────────────────────────────────────
  protected readonly titleError = computed(() => this.submitted() && !this.title().trim());

  protected readonly timesError = computed<string | null>(() => {
    if (!this.submitted()) return null;
    const startDate = this.startDate();
    const endDate = this.endDate();
    if (!startDate || !endDate) return 'Choose a start and an end date.';
    if (this.allDay()) return endDate < startDate ? 'The end date can’t be before the start date.' : null;
    const start = combine(startDate, this.startTime());
    const end = combine(endDate, this.endTime());
    if (!start || !end) return 'Choose a start and an end time.';
    return end <= start ? 'The end must be after the start.' : null;
  });

  // ── Saving ────────────────────────────────────────────────────
  private chosenCalendars(): CalendarChoice[] {
    return this.groups()
      .flatMap((g) => g.calendars)
      .filter((c) => c.writable && this.calendarIds().includes(c.id));
  }

  /** The event times in the form the API takes. Only called once the times are valid. */
  private payload(): NewEventInput | null {
    const startDate = this.startDate();
    const endDate = this.endDate();
    if (!startDate || !endDate) return null;
    const description = this.description().trim() || undefined;
    const title = this.title().trim();

    if (this.allDay()) {
      // The end day is exclusive in the API, while the form's end date is the last day of the event
      return { title, description, all_day: true, start: toISO(startDate), end: toISO(addDays(endDate, 1)) };
    }
    const start = combine(startDate, this.startTime());
    const end = combine(endDate, this.endTime());
    if (!start || !end) return null;
    return { title, description, all_day: false, start: start.toISOString(), end: end.toISOString() };
  }

  private async saveEdit(editing: CalendarEvent, base: NewEventInput) {
    if (editing.id === undefined) throw new Error('This event has no id, so it can’t be changed.');
    const result = await this.eventService.update(editing.id, {
      title: base.title,
      // Always sent, so an emptied description is cleared rather than left as it was
      description: this.description().trim(),
      all_day: base.all_day,
      start: base.start,
      end: base.end,
    });
    this.saved.emit();
    if (result.sync?.status === 'failed') {
      const where = this.eventCalendar()?.name ?? 'the calendar';
      this.problems.set([
        `Saved here, but not sent to ${where} yet: ${result.sync.error ?? 'unknown error'}. It will be retried.`,
      ]);
      return;
    }
    this.open.set(false);
  }

  protected async onSubmit(event: Event, titleInput: HTMLInputElement) {
    event.preventDefault();
    if (this.saving()) return;
    this.submitted.set(true);
    this.problems.set([]);

    if (!this.title().trim()) {
      titleInput.focus();
      return;
    }
    const base = this.payload();
    if (this.timesError() || !base) return;

    const targets = this.chosenCalendars();
    if (this.retrying() && !targets.length) {
      this.problems.set(['Tick the calendars you want to retry.']);
      return;
    }

    this.saving.set(true);
    try {
      const editing = this.event();
      if (editing) {
        await this.saveEdit(editing, base);
        return;
      }
      if (!targets.length) {
        // No calendar chosen: keep it on this calendar only, in the first chosen profile's color
        const color = this.profiles().find((p) => p.id === this.profileIds()[0])?.color;
        await this.eventService.create({ ...base, color });
        this.saved.emit();
        this.open.set(false);
        return;
      }

      // One at a time: the backend sends each to Google before answering
      const created: number[] = [];
      const problems: string[] = [];
      for (const target of targets) {
        try {
          const result = await this.eventService.create({ ...base, synced_calendar_id: target.id });
          created.push(target.id);
          if (result.sync?.status === 'failed') {
            problems.push(`${target.name}: ${result.sync.error ?? 'not sent yet'}. It is saved and will be retried.`);
          }
        } catch (err) {
          problems.push(`${target.name}: ${err instanceof Error ? err.message : 'could not be saved'}`);
        }
      }

      if (created.length) this.saved.emit();
      if (!problems.length) {
        this.open.set(false);
        return;
      }
      // Stay open so the failures can be retried, without adding the others again
      this.calendarIds.update((ids) => ids.filter((id) => !created.includes(id)));
      this.retrying.set(true);
      this.problems.set(
        created.length ? [`Saved to ${created.length} of ${targets.length} calendars.`, ...problems] : problems,
      );
    } catch (err) {
      this.problems.set([err instanceof Error ? err.message : 'The event could not be saved.']);
    } finally {
      this.saving.set(false);
    }
  }
}
