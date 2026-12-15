import { Component, computed, effect, inject, model, output, signal, untracked } from '@angular/core';
import {
  AvatarComponent,
  Button,
  DatePicker,
  DatePickerValue,
  Dialog,
  DropDown,
  DropDownOption,
  Toggle,
} from '../../base-components';
import { NewTaskInput, Recurrence, RepeatFrequency, TaskBucket, TaskKind, Weekday } from '../../models';
import { AppSettingsService, ProfileService, TaskService } from '../../services';
import { stripTime, toISO } from '../../utils/date-utils';
import { unitLabel, WEEKDAYS, weekdayOf } from '../../utils/recurrence';
import { TASK_BUCKETS } from '../task-card/task-card';

const MAX_STARS = 999;
/** A few common chores, so an emoji can be picked without typing one on a touch screen. */
const QUICK_EMOJI = ['🛏️', '🪥', '🍽️', '🧹', '🗑️', '🧺', '🐕', '📚', '🪴', '🚿', '🎒', '🧸'];

const pad = (n: number) => String(n).padStart(2, '0');
const toTime = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** "HH:mm" as a Date today, for the time picker. Null while the time is empty. */
function timeValue(time: string): Date | null {
  const match = /^(\d{2}):(\d{2})$/.exec(time);
  if (!match) return null;
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), Number(match[1]), Number(match[2]));
}

/** A whole number in a range from text, or null. */
function wholeNumber(text: string, min: number, max: number): number | null {
  const n = Number(text);
  return text.trim() !== '' && Number.isInteger(n) && n >= min && n <= max ? n : null;
}

/**
 * Dialog for adding a chore or routine for one or more profiles.
 *   <hl-task-form-dialog [(open)]="open" />
 * A routine is part of the morning, afternoon or evening; a chore has its own start date and time.
 */
@Component({
  selector: 'hl-task-form-dialog',
  imports: [AvatarComponent, Button, DatePicker, Dialog, DropDown, Toggle],
  templateUrl: './task-form-dialog.html',
  styleUrl: './task-form-dialog.scss',
})
export class TaskFormDialog {
  readonly open = model(false);
  /** A task was created. */
  readonly saved = output<void>();

  protected readonly settings = inject(AppSettingsService);
  private readonly taskService = inject(TaskService);
  private readonly profileService = inject(ProfileService);

  protected readonly profiles = this.profileService.profiles.value;
  protected readonly buckets = TASK_BUCKETS;
  protected readonly quickEmoji = QUICK_EMOJI;
  protected readonly weekdays = WEEKDAYS;

  // ── Form state ────────────────────────────────────────────────
  protected readonly title = signal('');
  protected readonly emoji = signal('');
  protected readonly profileIds = signal<number[]>([]);
  protected readonly kind = signal<TaskKind>('chore');
  protected readonly bucket = signal<TaskBucket>('morning');
  protected readonly date = signal<Date | null>(null);
  protected readonly time = signal('');
  protected readonly repeats = signal(false);
  protected readonly repeatFreq = signal<RepeatFrequency>('daily');
  /** Kept as text while typing; checked when saving. */
  protected readonly repeatInterval = signal('1');
  protected readonly repeatDays = signal<Weekday[]>([]);
  protected readonly stars = signal('');

  /** Once the person has touched Repeats, switching to a routine no longer turns it on for them. */
  private repeatTouched = false;

  protected readonly submitted = signal(false);
  protected readonly saving = signal(false);
  protected readonly problems = signal<string[]>([]);

  constructor() {
    effect(() => {
      if (this.open()) untracked(() => this.reset());
    });
  }

  private reset() {
    this.title.set('');
    this.emoji.set('');
    this.profileIds.set([]);
    this.kind.set('chore');
    this.bucket.set('morning');
    this.date.set(stripTime(new Date()));
    this.time.set('');
    this.repeats.set(false);
    this.repeatFreq.set('daily');
    this.repeatInterval.set('1');
    this.repeatDays.set([]);
    this.stars.set('');
    this.repeatTouched = false;
    this.submitted.set(false);
    this.saving.set(false);
    this.problems.set([]);
    this.profileService.profiles.reload();
  }

  protected firstLetter(name: string) {
    return name.trim().charAt(0).toUpperCase();
  }

  protected toggleProfile(id: number) {
    this.profileIds.update((ids) => (ids.includes(id) ? ids.filter((i) => i !== id) : [...ids, id]));
  }

  // ── Chore or routine ──────────────────────────────────────────
  protected setKind(kind: TaskKind) {
    this.kind.set(kind);
    // A routine is something you do every day, so it starts out repeating daily
    if (!this.repeatTouched) {
      this.repeats.set(kind === 'routine');
      this.repeatFreq.set('daily');
    }
  }

  // ── Date and time (chores) ────────────────────────────────────
  protected readonly timePicked = computed(() => timeValue(this.time()));

  protected onDate(value: DatePickerValue) {
    this.date.set(value instanceof Date ? stripTime(value) : null);
  }

  protected onTime(value: DatePickerValue) {
    this.time.set(value instanceof Date ? toTime(value) : '');
  }

  // ── Repeating ─────────────────────────────────────────────────
  protected readonly frequencyOptions = computed<DropDownOption[]>(() => {
    const n = Number(this.repeatInterval());
    return (['daily', 'weekly', 'monthly', 'yearly'] as const).map((freq) => ({
      value: freq,
      label: unitLabel(freq, n === 1 ? 1 : 2),
    }));
  });

  /** The day a repeat starts on: the chore's date, or today for a routine. */
  private startDay(): Date {
    return this.kind() === 'chore' ? (this.date() ?? stripTime(new Date())) : stripTime(new Date());
  }

  protected onRepeatToggle(on: boolean) {
    this.repeatTouched = true;
    this.repeats.set(on);
    this.ensureWeekday();
  }

  protected onRepeatFreq(value: string | string[] | null) {
    if (typeof value !== 'string') return;
    this.repeatTouched = true;
    this.repeatFreq.set(value as RepeatFrequency);
    this.ensureWeekday();
  }

  private ensureWeekday() {
    if (this.repeats() && this.repeatFreq() === 'weekly' && !this.repeatDays().length) {
      this.repeatDays.set([weekdayOf(this.startDay())]);
    }
  }

  protected toggleDay(day: Weekday) {
    this.repeatDays.update((days) => (days.includes(day) ? days.filter((d) => d !== day) : [...days, day]));
  }

  // ── Validation ────────────────────────────────────────────────
  protected readonly titleError = computed(() => this.submitted() && !this.title().trim());
  protected readonly profilesError = computed(() => this.submitted() && !this.profileIds().length);
  protected readonly dateError = computed(() => this.submitted() && this.kind() === 'chore' && !this.date());
  protected readonly starsError = computed<string | null>(() => {
    if (!this.submitted() || this.stars().trim() === '') return null;
    return wholeNumber(this.stars(), 0, MAX_STARS) === null
      ? `Stars must be a whole number from 0 to ${MAX_STARS}.`
      : null;
  });
  protected readonly repeatError = computed<string | null>(() => {
    if (!this.submitted() || !this.repeats()) return null;
    if (wholeNumber(this.repeatInterval(), 1, 99) === null) return 'Repeat every 1 to 99.';
    if (this.repeatFreq() === 'weekly' && !this.repeatDays().length) return 'Choose at least one day of the week.';
    return null;
  });

  // ── Saving ────────────────────────────────────────────────────
  private recurrence(): Recurrence {
    const freq = this.repeatFreq();
    return {
      freq,
      interval: wholeNumber(this.repeatInterval(), 1, 99) ?? 1,
      weekdays:
        freq === 'weekly' ? WEEKDAYS.map((d) => d.value).filter((d) => this.repeatDays().includes(d)) : undefined,
      ends: { type: 'never' },
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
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
    if (this.profilesError() || this.dateError() || this.starsError() || this.repeatError()) return;

    const isChore = this.kind() === 'chore';
    const emoji = this.emoji().trim();
    const input: NewTaskInput = {
      title: this.title().trim(),
      emoji: emoji || undefined,
      profile_ids: this.profileIds(),
      kind: this.kind(),
      bucket: isChore ? undefined : this.bucket(),
      start_date: toISO(this.startDay()),
      start_time: isChore && this.time() ? this.time() : undefined,
      stars: wholeNumber(this.stars(), 0, MAX_STARS) ?? 0,
      recurrence: this.repeats() ? this.recurrence() : undefined,
    };

    this.saving.set(true);
    try {
      await this.taskService.create(input);
      this.saved.emit();
      this.open.set(false);
    } catch (err) {
      this.problems.set([err instanceof Error ? err.message : 'The task could not be saved.']);
    } finally {
      this.saving.set(false);
    }
  }
}
