import { Component, computed, effect, inject, input, model, output, resource, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  AvatarComponent,
  Button,
  Checkbox,
  DatePicker,
  DatePickerValue,
  Dialog,
  DropDown,
  DropDownOption,
  Toggle,
} from '../../base-components';
import { Icon } from '../../icon';
import {
  CalendarAccount,
  CalendarEvent,
  DeleteScope,
  EventDraft,
  EditScope,
  NewEventInput,
  Recurrence,
  RepeatFrequency,
  SyncedCalendar,
  Weekday,
} from '../../models';
import {
  ApiClient,
  AppSettingsService,
  ConfirmService,
  CountdownService,
  EventService,
  ProfileService,
  ReminderService,
} from '../../services';
import { isAllDay, parseEventDate, parseISO, sameDay, stripTime, toISO } from '../../utils/date-utils';
import { describeRecurrence, unitLabel, WEEKDAYS, weekdayOf } from '../../utils/recurrence';
import { describeMinutes, MAX_REMINDER_MINUTES } from '../../utils/reminders';

const DAY_MS = 86_400_000;
const DEFAULT_START_HOUR = 9;
const WRITABLE_ROLES = ['owner', 'writer'];
const DEFAULT_REMINDER_MINUTES = 10;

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
  /** A multiple-user profile: it also has other profiles' calendars, but only the ones an event can go to. */
  multiple: boolean;
  /** Some of the calendars it shares are listed under another chosen profile, so they aren't repeated here. */
  coveredByOthers: boolean;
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
 * Dialog for adding or editing an event. The event can be on any of the calendars of the chosen profiles;
 * with none ticked a new event is saved on this calendar only. When `event` is set the dialog edits that
 * event instead: the form is filled in, saving changes it on every calendar it is on (and at Google), calendars
 * can be added or taken off, taking it off all of them keeps it as a local event, and the trash button deletes it
 * outright (every copy, local or synced). Turning Repeats on makes a new event repeat; for an event that already
 * repeats, saving and deleting ask whether that is for just this one or for the whole series.
 *   <hl-event-form-dialog [(open)]="open" [date]="day" [event]="selected" (saved)="reload()" />
 */
@Component({
  selector: 'hl-event-form-dialog',
  imports: [AvatarComponent, Button, Checkbox, DatePicker, Dialog, DropDown, Icon, RouterLink, Toggle],
  templateUrl: './event-form-dialog.html',
  styleUrl: './event-form-dialog.scss',
})
export class EventFormDialog {
  readonly open = model(false);
  /** Day the dates start on (the day being viewed). Defaults to today. */
  readonly date = input<Date | null>(null);
  /** The event to edit. Leave empty to add a new one. */
  readonly event = input<CalendarEvent | null>(null);
  /** A new event to start from instead of a blank one, e.g. one the AI read from a photo. Ignored when editing. */
  readonly draft = input<EventDraft | null>(null);
  /** At least one event was created. */
  readonly saved = output<void>();

  protected readonly settings = inject(AppSettingsService);
  private readonly profileService = inject(ProfileService);
  private readonly eventService = inject(EventService);
  private readonly api = inject(ApiClient);
  private readonly confirm = inject(ConfirmService);

  protected readonly profiles = this.profileService.profiles.value;

  // Loaded each time the dialog opens, so changes made in Settings show up straight away
  private readonly accounts = resource({
    params: () => (this.open() ? true : undefined),
    loader: ({ abortSignal }) => this.api.get<CalendarAccount[]>('/api/calendar-accounts', { signal: abortSignal }),
    defaultValue: [],
  });
  // Also loaded on open. While it is off, an event that is not on a calendar yet can't be put on one
  private readonly autoSync = resource({
    params: () => (this.open() ? true : undefined),
    loader: async ({ abortSignal }): Promise<boolean> => {
      try {
        const { enabled } = await this.api.get<{ enabled?: boolean }>('/api/settings/auto-sync', {
          signal: abortSignal,
        });
        return enabled !== false;
      } catch (err) {
        if (abortSignal.aborted) throw err;
        return true; // as before: assume on, the save itself is checked by the server
      }
    },
    defaultValue: true,
  });
  protected readonly calendarsBlocked = computed(() => !this.autoSync.value() && !this.attached().length);
  protected readonly calendarsLoading = this.accounts.isLoading;
  protected readonly calendarsFailed = computed(() => this.accounts.status() === 'error');

  // ── Edit mode ─────────────────────────────────────────────────
  /**
   * The event this dialog created or replaced since it opened (a new event that couldn't be fully sent, or an
   * event that became a local one with a new id). It takes over from the event that was clicked.
   */
  private readonly savedId = signal<number | string | undefined>(undefined);
  protected readonly existingId = computed(() => this.savedId() ?? this.event()?.id);
  protected readonly isEdit = computed(() => this.existingId() !== undefined);
  /** Calendars the existing event is on right now. */
  protected readonly attached = signal<number[]>([]);
  /** Events on a read-only calendar or a pull-only account are shown, but can't be changed. */
  protected readonly readOnly = computed(() => this.event()?.editable === false);
  /** The event was deleted here but its calendars couldn't all be told yet. */
  private readonly removed = signal(false);
  protected readonly locked = computed(() => this.readOnly() || this.removed());
  /** The calendars are needed to know what to keep, so an edit waits for them. */
  protected readonly calendarsReady = computed(() => ['resolved', 'local'].includes(this.accounts.status()));

  // ── Form state ────────────────────────────────────────────────
  protected readonly title = signal('');
  protected readonly allDay = signal(false);
  protected readonly startDate = signal<Date | null>(null);
  protected readonly startTime = signal('');
  protected readonly endDate = signal<Date | null>(null);
  protected readonly endTime = signal('');
  protected readonly repeats = signal(false);
  protected readonly repeatFreq = signal<RepeatFrequency>('weekly');
  /** Kept as text while typing; checked when saving. */
  protected readonly repeatInterval = signal('1');
  protected readonly repeatDays = signal<Weekday[]>([]);
  protected readonly repeatEnds = signal<'never' | 'on' | 'after'>('never');
  protected readonly repeatUntil = signal<Date | null>(null);
  protected readonly repeatCount = signal('10');
  protected readonly countdown = signal(false);
  private readonly countdowns = inject(CountdownService);
  protected readonly reminder = signal(false);
  /** Kept as text while typing; checked when saving. */
  protected readonly reminderMinutes = signal(String(DEFAULT_REMINDER_MINUTES));
  private readonly reminders = inject(ReminderService);
  protected readonly profileIds = signal<number[]>([]);
  protected readonly calendarIds = signal<number[]>([]);
  /** Profiles just chosen whose primary calendars are still to be ticked, once profiles and calendars are loaded. */
  private readonly primariesFor = signal<number[]>([]);
  protected readonly description = signal('');

  protected readonly submitted = signal(false);
  protected readonly saving = signal(false);
  protected readonly problems = signal<string[]>([]);

  constructor() {
    effect(() => {
      if (this.open()) untracked(() => this.reset());
    });
    // Ticks the primary calendars of newly chosen profiles. Waits for fresh profiles and calendars, so a draft
    // made by the AI (whose profiles are set as the form opens) gets them too.
    effect(() => {
      const pending = this.primariesFor();
      if (!pending.length || !this.calendarsReady() || this.profileService.profiles.isLoading()) return;
      const writable = new Set(this.groups().flatMap((g) => g.calendars.filter((c) => c.writable).map((c) => c.id)));
      const primaries = this.profiles()
        .filter((p) => pending.includes(p.id) && this.profileIds().includes(p.id))
        .flatMap((p) => p.primary_calendar_ids ?? [])
        .filter((id) => writable.has(id));
      untracked(() => {
        this.primariesFor.set([]);
        if (primaries.length) this.calendarIds.update((ids) => [...new Set([...ids, ...primaries])]);
      });
    });
  }

  private reset() {
    const editing = this.event();
    this.repeats.set(false);
    this.repeatFreq.set('weekly');
    this.repeatInterval.set('1');
    this.repeatDays.set([]);
    this.repeatEnds.set('never');
    this.repeatUntil.set(null);
    this.repeatCount.set('10');
    this.countdown.set(false);
    this.reminder.set(false);
    this.reminderMinutes.set(String(DEFAULT_REMINDER_MINUTES));
    this.profileIds.set([]);
    this.calendarIds.set([]);
    this.primariesFor.set([]);
    this.attached.set([]);
    this.savedId.set(undefined);
    this.removed.set(false);
    this.submitted.set(false);
    this.saving.set(false);
    this.problems.set([]);
    const draft = this.draft();
    if (editing) this.fill(editing);
    else if (draft) this.fillDraft(draft);
    else this.fillDefaults();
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

  /**
   * A suggested new event. No start time makes it all-day; a start with no end lasts an hour. The location
   * goes first in the description, since events have no field of their own for it.
   */
  private fillDraft(draft: EventDraft) {
    this.fillDefaults();
    const firstDay = parseISO(draft.date);
    if (!firstDay) return;
    const lastDay = (draft.end_date && parseISO(draft.end_date)) || firstDay;
    this.title.set(draft.title);
    this.description.set([draft.location, draft.notes].filter(Boolean).join('\n\n'));
    // Who it is for, e.g. the names in an email's subject; their calendars can then be ticked
    this.profileIds.set(draft.profile_ids ?? []);
    this.primariesFor.set(draft.profile_ids ?? []);
    this.startDate.set(firstDay);
    this.endDate.set(lastDay);
    if (!draft.start_time) {
      this.allDay.set(true);
      this.startTime.set(`${pad(DEFAULT_START_HOUR)}:00`);
      this.endTime.set(`${pad(DEFAULT_START_HOUR + 1)}:00`);
      return;
    }
    const start = combine(firstDay, draft.start_time);
    if (!start) return;
    this.startTime.set(draft.start_time);
    const end = (draft.end_time && combine(lastDay, draft.end_time)) || new Date(start.getTime() + 60 * 60_000);
    this.endDate.set(stripTime(end));
    this.endTime.set(toTime(end));
  }

  /** An existing event. All-day events store an exclusive end day, so the form shows the day before it. */
  private fill(ev: CalendarEvent) {
    this.countdown.set(!!ev.countdown);
    const minutes = ev.reminder_minutes;
    this.reminder.set(minutes !== null && minutes !== undefined);
    if (minutes !== null && minutes !== undefined) this.reminderMinutes.set(String(minutes));
    const allDay = isAllDay(ev);
    const start = parseEventDate(ev.start);
    const end = parseEventDate(ev.end);
    const firstDay = stripTime(start);

    // The profiles and calendars the event is on now
    const onCalendars = ev.calendar_ids ?? [];
    this.attached.set(onCalendars);
    this.calendarIds.set(onCalendars);
    // An event remembers who it was made for. One pulled from a calendar doesn't, so it is for the profiles
    // that own the calendars it is on.
    const owners = this.profiles()
      .filter((p) => p.calendar_ids.some((id) => onCalendars.includes(id)))
      .map((p) => p.id);
    this.profileIds.set(ev.profile_ids?.length ? ev.profile_ids : owners);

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
    const chosen = this.profiles().filter((p) => this.profileIds().includes(p.id));
    // A calendar is listed once, under the profile that owns it. A multiple-user profile adds the calendars it
    // shares from other profiles only when no chosen profile already lists them.
    const listed = new Set(chosen.flatMap((p) => p.calendar_ids));
    return chosen.map((p) => {
      const shared = p.is_multiple ? p.shared_calendar_ids.filter((id) => !listed.has(id)) : [];
      shared.forEach((id) => listed.add(id));
      const choices = [...p.calendar_ids, ...shared].flatMap((id) => {
        const hit = byId.get(id);
        return hit ? [this.choice(hit.account, hit.cal)] : [];
      });
      return {
        id: p.id,
        name: p.name,
        color: p.color,
        multiple: p.is_multiple,
        coveredByOthers: p.is_multiple && shared.length < p.shared_calendar_ids.length,
        // Only the calendars it can send to: listing read-only ones would just be clutter for a family
        calendars: p.is_multiple ? choices.filter((c) => c.writable) : choices,
      };
    });
  });

  private choice(account: CalendarAccount, cal: SyncedCalendar): CalendarChoice {
    let reason: string | null = null;
    if (this.calendarsBlocked()) reason = 'Auto-sync is off';
    else if (!cal.sync_enabled) reason = 'Syncing is switched off for this calendar';
    else if (account.sync_direction === 'two_way' && account.can_write === false)
      reason = 'Reconnect this account to allow editing';
    else if (cal.access_role && !WRITABLE_ROLES.includes(cal.access_role)) reason = 'Read-only calendar';
    // A pull-only account still takes new events: they stay on this device until two-way sync is switched on
    const held = account.sync_direction !== 'two_way';
    return {
      id: cal.id,
      name: cal.summary || cal.calendar_id,
      account: held ? `${account.email} · kept here until two-way sync` : account.email,
      writable: !reason,
      reason,
    };
  }

  protected firstLetter(name: string) {
    return name.trim().charAt(0).toUpperCase();
  }

  protected toggleProfile(id: number) {
    const adding = !this.profileIds().includes(id);
    this.profileIds.update((ids) => (adding ? [...ids, id] : ids.filter((i) => i !== id)));
    // A profile just chosen starts with its primary calendars ticked
    if (adding) this.primariesFor.update((ids) => [...ids, id]);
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

  /** The time pickers take and give a Date, while the form keeps "HH:mm" text. */
  protected readonly startTimeValue = computed(() => combine(new Date(), this.startTime()));
  protected readonly endTimeValue = computed(() => combine(new Date(), this.endTime()));

  protected onStartTime(value: DatePickerValue) {
    this.moveStart(() => this.startTime.set(value instanceof Date ? toTime(value) : ''));
  }

  protected onEndTime(value: DatePickerValue) {
    this.endTime.set(value instanceof Date ? toTime(value) : '');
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

  // ── Repeating ─────────────────────────────────────────────────
  protected readonly frequencyOptions = computed<DropDownOption[]>(() => {
    const n = Number(this.repeatInterval());
    return (['daily', 'weekly', 'monthly', 'yearly'] as const).map((freq) => ({
      value: freq,
      label: unitLabel(freq, n === 1 ? 1 : 2),
    }));
  });
  protected readonly endsOptions: DropDownOption[] = [
    { value: 'never', label: 'Never' },
    { value: 'on', label: 'On a date' },
    { value: 'after', label: 'After a number of times' },
  ];
  protected readonly weekdays = WEEKDAYS;
  /** An event that already repeats: the rule is shown, not edited. */
  protected readonly seriesSummary = computed(() => {
    const rule = this.event()?.recurrence;
    return rule ? describeRecurrence(rule) : null;
  });
  protected readonly isSeries = computed(() => !!this.event()?.series_id);

  protected onRepeatToggle(on: boolean) {
    this.repeats.set(on);
    if (on && !this.repeatDays().length && this.startDate()) this.repeatDays.set([weekdayOf(this.startDate() as Date)]);
  }

  protected onRepeatFreq(value: string | string[] | null) {
    if (typeof value === 'string') this.repeatFreq.set(value as RepeatFrequency);
  }

  protected onRepeatEnds(value: string | string[] | null) {
    if (value === 'never' || value === 'on' || value === 'after') this.repeatEnds.set(value);
  }

  protected onRepeatUntil(value: DatePickerValue) {
    this.repeatUntil.set(value instanceof Date ? stripTime(value) : null);
  }

  protected toggleDay(day: Weekday) {
    this.repeatDays.update((days) => (days.includes(day) ? days.filter((d) => d !== day) : [...days, day]));
  }

  private static wholeNumber(text: string, min: number, max: number): number | null {
    const n = Number(text);
    return text.trim() !== '' && Number.isInteger(n) && n >= min && n <= max ? n : null;
  }

  /** What is wrong with the repeat settings, once the form has been submitted. */
  protected readonly repeatError = computed<string | null>(() => {
    if (!this.submitted() || !this.repeats() || this.isEdit()) return null;
    if (EventFormDialog.wholeNumber(this.repeatInterval(), 1, 99) === null) return 'Repeat every 1 to 99.';
    if (this.repeatFreq() === 'weekly' && !this.repeatDays().length) return 'Choose at least one day of the week.';
    if (this.repeatEnds() === 'after' && EventFormDialog.wholeNumber(this.repeatCount(), 1, 1000) === null) {
      return 'Choose how many times, from 1 to 1000.';
    }
    if (this.repeatEnds() === 'on') {
      const until = this.repeatUntil();
      const start = this.startDate();
      if (!until) return 'Choose the date the repeat ends.';
      if (start && until < start) return 'The repeat can’t end before the event starts.';
    }
    return null;
  });

  /** The repeat settings in the form the API takes. Only called once repeatError is clear. */
  private recurrence(): Recurrence {
    const freq = this.repeatFreq();
    const ends = this.repeatEnds();
    const until = this.repeatUntil();
    return {
      freq,
      interval: EventFormDialog.wholeNumber(this.repeatInterval(), 1, 99) ?? 1,
      weekdays:
        freq === 'weekly' ? WEEKDAYS.map((d) => d.value).filter((d) => this.repeatDays().includes(d)) : undefined,
      ends:
        ends === 'after'
          ? { type: 'after', count: EventFormDialog.wholeNumber(this.repeatCount(), 1, 1000) ?? 1 }
          : ends === 'on' && until
            ? { type: 'on', date: toISO(until) }
            : { type: 'never' },
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
  }

  // ── Reminder ──────────────────────────────────────────────────
  /** The reminder's minutes, or null when it is off or what was typed isn't valid. */
  private reminderValue(): number | null {
    return this.reminder() ? EventFormDialog.wholeNumber(this.reminderMinutes(), 0, MAX_REMINDER_MINUTES) : null;
  }

  /** "Reminds 1 hour 30 minutes before", under the minutes box while it is valid. */
  protected readonly reminderSummary = computed(() => {
    const minutes = this.reminderValue();
    return minutes === null ? null : describeMinutes(minutes);
  });

  protected readonly reminderError = computed<string | null>(() => {
    if (!this.submitted() || !this.reminder() || this.reminderValue() !== null) return null;
    return `Enter the minutes before, from 0 to ${MAX_REMINDER_MINUTES} (4 weeks).`;
  });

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
  /** Calendars on the existing event that no profile has, so the form can't show them. They stay as they are. */
  protected readonly lockedIds = computed(() => {
    const linked = new Set(this.profiles().flatMap((p) => p.calendar_ids));
    return this.attached().filter((id) => !linked.has(id));
  });

  /** Every calendar the event should be on: the ticked ones, plus the ones the form can't show. */
  private targetIds(): number[] {
    if (this.calendarsBlocked()) return [];
    const ticked = this.groups()
      .flatMap((g) => g.calendars)
      .filter((c) => this.calendarIds().includes(c.id))
      .map((c) => c.id);
    return [...new Set([...ticked, ...this.lockedIds()])];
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
      return {
        title,
        description,
        all_day: true,
        start: toISO(startDate),
        end: toISO(addDays(endDate, 1)),
        countdown: this.countdown(),
        reminder_minutes: this.reminderValue(),
      };
    }
    const start = combine(startDate, this.startTime());
    const end = combine(endDate, this.endTime());
    if (!start || !end) return null;
    return {
      title,
      description,
      all_day: false,
      start: start.toISOString(),
      end: end.toISOString(),
      countdown: this.countdown(),
      reminder_minutes: this.reminderValue(),
    };
  }

  protected async onSubmit(event: Event, titleInput: HTMLInputElement) {
    event.preventDefault();
    if (this.saving() || this.locked()) return;
    this.submitted.set(true);
    this.problems.set([]);

    if (!this.title().trim()) {
      titleInput.focus();
      return;
    }
    const base = this.payload();
    if (this.timesError() || this.repeatError() || this.reminderError() || !base) return;
    if (this.isEdit() && !this.calendarsReady()) {
      this.problems.set(['The calendars are still loading. Try again in a moment.']);
      return;
    }

    this.saving.set(true);
    try {
      const id = this.existingId();
      if (id === undefined) await this.create(base);
      else await this.saveChanges(id, base);
    } catch (err) {
      this.problems.set([err instanceof Error ? err.message : 'The event could not be saved.']);
    } finally {
      this.saving.set(false);
    }
  }

  private async create(base: NewEventInput) {
    const ids = this.targetIds();
    // No calendar chosen: the event stays local, for the chosen profiles (the first one's color) or for nobody
    const result = await this.eventService.create({
      ...base,
      synced_calendar_ids: ids.length ? ids : undefined,
      profile_ids: this.profileIds(),
      recurrence: this.repeats() ? this.recurrence() : undefined,
    });
    this.announceSaved();
    if (result.sync?.status === 'failed') {
      // The event exists but some calendars have not got it yet: from here on Save changes it
      this.savedId.set(result.id);
      this.attached.set(ids);
      this.problems.set([`Saved here, but not sent everywhere yet: ${result.sync.error}. It will be retried.`]);
      return;
    }
    this.open.set(false);
  }

  private async saveChanges(id: number | string, base: NewEventInput) {
    const ids = this.targetIds();
    if (!ids.length && this.attached().length) {
      const names = this.attachedNames();
      const from = names.length ? names.join(', ') : 'its calendars';
      const sure = await this.confirm.ask({
        title: 'Keep as a local event?',
        message:
          `This takes the event off ${from}, including at the provider (Google Calendar), and keeps it here ` +
          'as a local event. Use the trash button to delete it everywhere.',
        confirmLabel: 'Keep locally',
        danger: true,
      });
      if (!sure) return;
    }

    let scope: EditScope = 'this';
    if (this.isSeries()) {
      const answer = await this.confirm.choose({
        title: 'Change repeating event',
        message:
          '“This event” changes only this one. “All events” changes the title, description, time and calendars of ' +
          'every event in the series, and each one keeps its own date.',
        choices: [
          { value: 'this', label: 'This event' },
          { value: 'all', label: 'All events' },
        ],
      });
      if (answer === null) return;
      scope = answer as EditScope;
    }

    const result = await this.eventService.update(id, {
      scope,
      title: base.title,
      // Always sent, so an emptied description is cleared rather than left as it was
      description: this.description().trim(),
      all_day: base.all_day,
      start: base.start,
      end: base.end,
      synced_calendar_ids: ids,
      profile_ids: this.profileIds(),
      countdown: base.countdown,
      // Always sent, so turning the reminder off clears it
      reminder_minutes: base.reminder_minutes ?? null,
    });
    // An event taken off all its calendars comes back as a new local event: carry on editing that one
    if (String(result.id) !== String(id)) this.savedId.set(result.id);
    this.attached.set(ids);
    this.announceSaved();
    if (result.sync?.status === 'failed') {
      this.problems.set([`Saved here, but not sent everywhere yet: ${result.sync.error}. It will be retried.`]);
      return;
    }
    this.open.set(false);
  }

  /** Names of the calendars the existing event is on, for the confirmation message. */
  private attachedNames(): string[] {
    const names = new Map<number, string>();
    for (const account of this.accounts.value()) {
      for (const cal of account.calendars) names.set(cal.id, cal.summary || cal.calendar_id);
    }
    return this.attached()
      .map((id) => names.get(id))
      .filter((name): name is string => !!name);
  }

  /** The trash button. */
  protected async onDelete() {
    const id = this.existingId();
    if (id === undefined || this.saving()) return;
    const calendars = this.attached().length;
    const where = calendars
      ? ` from ${calendars === 1 ? 'its calendar' : `all ${calendars} of its calendars`}, including Google Calendar`
      : '';
    let scope: DeleteScope = 'this';
    if (this.isSeries()) {
      const answer = await this.confirm.choose({
        title: 'Delete repeating event',
        message: `This deletes “${this.title().trim() || 'this event'}”${where}. This can’t be undone.`,
        choices: [
          { value: 'this', label: 'This event', danger: true },
          { value: 'following', label: 'This and following events', danger: true },
          { value: 'all', label: 'All events', danger: true },
        ],
      });
      if (answer === null) return;
      scope = answer as DeleteScope;
    } else {
      const sure = await this.confirm.ask({
        title: 'Delete this event?',
        message: `This deletes “${this.title().trim() || 'this event'}”${where}. This can’t be undone.`,
        confirmLabel: 'Delete',
        danger: true,
      });
      if (!sure) return;
    }

    this.saving.set(true);
    this.problems.set([]);
    try {
      await this.removeEvent(id, scope);
    } catch (err) {
      this.problems.set([err instanceof Error ? err.message : 'The event could not be deleted.']);
    } finally {
      this.saving.set(false);
    }
  }

  /** Tells the page the events changed, and the header countdown and reminders too, as they may have changed. */
  private announceSaved() {
    this.countdowns.refresh();
    this.reminders.refresh();
    this.saved.emit();
  }

  private async removeEvent(id: number | string, scope: DeleteScope) {
    const result = await this.eventService.remove(id, scope);
    this.announceSaved();
    if (result.sync?.status === 'failed') {
      // Gone here, but a calendar hasn't been told yet. It keeps trying, so the form just locks.
      this.removed.set(true);
      this.problems.set([`Deleted here, but not removed everywhere yet: ${result.sync.error}. It will be retried.`]);
      return;
    }
    this.open.set(false);
  }
}
