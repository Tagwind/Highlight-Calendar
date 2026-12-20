import { Component, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import {
  AvatarComponent,
  Button,
  DatePicker,
  DatePickerValue,
  Dialog,
  DropDown,
  DropDownOption,
  EmojiPicker,
  PinDialog,
  Toggle,
} from '../../base-components';
import { Icon } from '../../icon';
import {
  Recurrence,
  RepeatFrequency,
  Season,
  TaskBucket,
  TaskDetail,
  TaskKind,
  TaskScope,
  UpdateTaskInput,
  Weekday,
} from '../../models';
import { AppSettingsService, ConfirmService, ProfileService, TaskService } from '../../services';
import { parseISO, stripTime, toISO } from '../../utils/date-utils';
import { unitLabel, WEEKDAYS, weekdayOf } from '../../utils/recurrence';
import { monthDayLabel, TASK_BUCKETS, TASK_SEASONS } from '../task-card/task-card';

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
 * Dialog for adding or editing a chore or routine.
 *   <hl-task-form-dialog [(open)]="open" [taskId]="selectedId" (saved)="…" />
 * A routine is part of the morning, afternoon or evening; a chore has its own start date and time.
 * A task made for several profiles is one task per person. When `taskId` is set the dialog edits that task: for
 * just that person, or for everyone it was made for (which can also add or remove profiles).
 */
@Component({
  selector: 'hl-task-form-dialog',
  imports: [AvatarComponent, Button, DatePicker, Dialog, DropDown, EmojiPicker, Icon, PinDialog, Toggle],
  templateUrl: './task-form-dialog.html',
  styleUrl: './task-form-dialog.scss',
})
export class TaskFormDialog {
  readonly open = model(false);
  /** A task was created. */
  readonly saved = output<void>();
  /** The task to edit. Leave empty to add a new one. */
  readonly taskId = input<number | null>(null);
  /**
   * Adding a task with stars asks for the star PIN first, when the Star PIN setting is on. Set on the big screen,
   * where children could give themselves stars; the companion app is the grown-ups' and leaves it off.
   */
  readonly askStarPin = input(false);

  protected readonly settings = inject(AppSettingsService);
  private readonly taskService = inject(TaskService);
  private readonly profileService = inject(ProfileService);
  private readonly confirm = inject(ConfirmService);

  protected readonly profiles = this.profileService.profiles.value;
  protected readonly buckets = TASK_BUCKETS;
  protected readonly seasons = TASK_SEASONS;
  protected readonly quickEmoji = QUICK_EMOJI;
  protected readonly weekdays = WEEKDAYS;

  // ── Form state ────────────────────────────────────────────────
  protected readonly title = signal('');
  protected readonly emoji = signal('');
  protected readonly profileIds = signal<number[]>([]);
  /** The chore goes on the shared up for grabs list instead of on profiles' lists. */
  protected readonly upForGrabs = signal(false);
  /** The chore goes on the honey do list. */
  protected readonly honeyDo = signal(false);
  /** The season a honey do chore comes back in every year, or null for a one off. */
  protected readonly season = signal<Season | null>(null);
  /** A honey do chore with a season: it has no date, time or repeat of its own. */
  protected readonly seasonal = computed(() => this.honeyDo() && this.season() !== null);
  /** "Comes back every spring, from Mar 1." for the chosen season. */
  protected readonly seasonHint = computed(() => {
    const season = this.season();
    if (!season) return 'A one off has a date, and can repeat like any other chore.';
    const name = TASK_SEASONS.find((s) => s.value === season)!.label.toLowerCase();
    const from = monthDayLabel(this.settings.seasonStarts()[season]);
    return `It is on the list every ${name} (from ${from}). Once it is done, it waits for next ${name}.`;
  });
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

  // ── Edit mode ─────────────────────────────────────────────────
  protected readonly detail = signal<TaskDetail | null>(null);
  protected readonly loading = signal(false);
  protected readonly isEdit = computed(() => this.taskId() !== null);
  /** Which copies an edit reaches. Chosen in the form when the task was made for several people. */
  protected readonly scope = signal<TaskScope>('this');
  /** The task was made for more than one person, so it can be changed for just one of them. */
  protected readonly isGroup = computed(() => (this.detail()?.group_profile_ids.length ?? 0) > 1);
  /** A task with only one copy has nothing to narrow to, so editing it is editing "all". */
  protected readonly effectiveScope = computed<TaskScope>(() => (this.isGroup() ? this.scope() : 'all'));
  /** Who the tapped copy belongs to. */
  protected readonly ownerName = computed(
    () => this.profiles().find((p) => p.id === this.detail()?.profile_id)?.name ?? 'this person',
  );
  /** Profiles can only be picked when making a task or changing it for everyone. */
  protected readonly showProfiles = computed(() => !this.isEdit() || this.effectiveScope() === 'all');
  /** The day a routine started, kept when it is edited so earlier days don't change. */
  private originalStart: Date | null = null;

  /** Once the person has touched Repeats, switching to a routine no longer turns it on for them. */
  private repeatTouched = false;

  protected readonly submitted = signal(false);
  protected readonly saving = signal(false);
  protected readonly problems = signal<string[]>([]);

  // ── Star PIN ──────────────────────────────────────────────────
  protected readonly pinOpen = signal(false);
  protected readonly pinError = signal<string | null>(null);
  protected readonly pinChecking = signal(false);
  /** The task waiting for the right PIN before it is saved. */
  private awaitingPin: UpdateTaskInput | null = null;

  constructor() {
    effect(() => {
      if (this.open()) untracked(() => this.reset());
    });
  }

  private reset() {
    this.title.set('');
    this.emoji.set('');
    this.profileIds.set([]);
    this.upForGrabs.set(false);
    this.honeyDo.set(false);
    this.season.set(null);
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
    this.detail.set(null);
    this.scope.set('this');
    this.originalStart = null;
    this.loading.set(false);
    this.submitted.set(false);
    this.saving.set(false);
    this.problems.set([]);
    this.awaitingPin = null;
    this.pinOpen.set(false);
    this.pinError.set(null);
    this.profileService.profiles.reload();
    const id = this.taskId();
    if (id !== null) void this.load(id);
  }

  private async load(id: number) {
    this.loading.set(true);
    try {
      this.fill(await this.taskService.get(id));
    } catch (err) {
      this.problems.set([err instanceof Error ? err.message : 'The task could not be loaded.']);
    } finally {
      this.loading.set(false);
    }
  }

  private fill(t: TaskDetail) {
    const rule = t.recurrence;
    this.detail.set(t);
    this.scope.set(t.group_profile_ids.length > 1 ? 'this' : 'all');
    this.title.set(t.title);
    this.emoji.set(t.emoji ?? '');
    this.profileIds.set(t.group_profile_ids);
    this.upForGrabs.set(t.up_for_grabs);
    this.honeyDo.set(t.honey_do);
    this.season.set(t.season);
    this.kind.set(t.kind);
    this.bucket.set(t.bucket ?? 'morning');
    this.originalStart = parseISO(t.start_date);
    this.date.set(this.originalStart);
    this.time.set(t.start_time ?? '');
    this.repeatTouched = true;
    this.repeats.set(!!rule);
    this.repeatFreq.set(rule?.freq ?? 'daily');
    this.repeatInterval.set(String(rule?.interval ?? 1));
    this.repeatDays.set(rule?.weekdays ?? []);
    this.stars.set(t.stars ? String(t.stars) : '');
  }

  protected firstLetter(name: string) {
    return name.trim().charAt(0).toUpperCase();
  }

  /** The up for grabs list stands apart from the profiles. It takes chores and routines. */
  protected toggleGrabs() {
    if (this.upForGrabs()) {
      this.upForGrabs.set(false);
      return;
    }
    this.upForGrabs.set(true);
    this.honeyDo.set(false);
    this.profileIds.set([]);
  }

  /** The honey do list stands apart too, and takes only chores. */
  protected toggleHoneyDo() {
    if (this.honeyDo()) {
      this.honeyDo.set(false);
      return;
    }
    this.honeyDo.set(true);
    this.upForGrabs.set(false);
    this.profileIds.set([]);
    this.setKind('chore');
  }

  /** True when the chore is going on one of the shared lists instead of to profiles. */
  protected readonly sharedList = computed(() => this.upForGrabs() || this.honeyDo());

  protected toggleProfile(id: number) {
    this.upForGrabs.set(false);
    this.honeyDo.set(false);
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
    if (this.kind() === 'chore') return this.date() ?? stripTime(new Date());
    return this.originalStart ?? stripTime(new Date());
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
  protected readonly profilesError = computed(
    () => this.submitted() && this.showProfiles() && !this.sharedList() && !this.profileIds().length,
  );
  protected readonly dateError = computed(() => this.submitted() && this.kind() === 'chore' && !this.date());
  protected readonly starsError = computed<string | null>(() => {
    if (!this.submitted() || this.stars().trim() === '') return null;
    return wholeNumber(this.stars(), 0, MAX_STARS) === null
      ? `Stars must be a whole number from 0 to ${MAX_STARS}.`
      : null;
  });
  protected readonly repeatError = computed<string | null>(() => {
    if (!this.submitted() || !this.repeats() || this.seasonal()) return null;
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
    if (this.saving() || this.loading()) return;
    this.submitted.set(true);
    this.problems.set([]);

    if (!this.title().trim()) {
      titleInput.focus();
      return;
    }
    if (this.profilesError() || this.dateError() || this.starsError() || this.repeatError()) return;

    const isChore = this.kind() === 'chore';
    const seasonal = this.seasonal();
    const emoji = this.emoji().trim();
    const detail = this.detail();
    const scope = this.effectiveScope();
    const input: UpdateTaskInput = {
      title: this.title().trim(),
      emoji: emoji || undefined,
      // Changing just one person's copy leaves who it is for alone
      profile_ids: this.sharedList()
        ? []
        : detail?.profile_id != null && scope === 'this'
          ? [detail.profile_id]
          : this.profileIds(),
      up_for_grabs: this.upForGrabs() || undefined,
      honey_do: this.honeyDo() || undefined,
      season: this.honeyDo() ? this.season() : undefined,
      kind: this.kind(),
      bucket: isChore ? undefined : this.bucket(),
      start_date: toISO(this.startDay()),
      start_time: isChore && !seasonal && this.time() ? this.time() : undefined,
      stars: wholeNumber(this.stars(), 0, MAX_STARS) ?? 0,
      // A seasonal chore's repeat is its season
      recurrence: this.repeats() && !seasonal ? this.recurrence() : undefined,
      scope,
    };

    if (this.needsPin(input)) {
      this.awaitingPin = input;
      this.pinError.set(null);
      this.pinOpen.set(true);
      return;
    }
    await this.save(input);
  }

  /** A new task with stars, made where the Star PIN setting applies. Tasks without stars never need it. */
  private needsPin(input: UpdateTaskInput): boolean {
    return this.askStarPin() && this.taskId() === null && (input.stars ?? 0) > 0 && this.settings.starPin();
  }

  /** The PIN pad was filled in: a right PIN saves the waiting task, a wrong one is asked for again. */
  protected async onPin(pin: string) {
    const input = this.awaitingPin;
    if (!input || this.pinChecking()) return;
    this.pinChecking.set(true);
    this.pinError.set(null);
    try {
      if (!(await this.settings.checkStarPin(pin))) {
        this.pinError.set('Wrong PIN. Try again.');
        return;
      }
    } catch (err) {
      this.pinError.set(err instanceof Error ? err.message : 'The PIN could not be checked.');
      return;
    } finally {
      this.pinChecking.set(false);
    }
    this.awaitingPin = null;
    this.pinOpen.set(false);
    await this.save(input);
  }

  private async save(input: UpdateTaskInput) {
    this.saving.set(true);
    try {
      const id = this.taskId();
      if (id === null) await this.taskService.create(input);
      else await this.taskService.update(id, input);
      this.saved.emit();
      this.open.set(false);
    } catch (err) {
      this.problems.set([err instanceof Error ? err.message : 'The task could not be saved.']);
    } finally {
      this.saving.set(false);
    }
  }

  /** The trash button. */
  protected async onDelete() {
    const id = this.taskId();
    const detail = this.detail();
    if (id === null || !detail || this.saving()) return;
    const name = this.title().trim() || 'this task';
    let scope: TaskScope = 'all';
    if (this.isGroup()) {
      const answer = await this.confirm.choose({
        title: 'Delete task',
        message: `“${name}” was made for ${detail.group_profile_ids.length} people. Stars already earned are kept.`,
        choices: [
          { value: 'this', label: `Just ${this.ownerName()}`, danger: true },
          { value: 'all', label: 'Everyone', danger: true },
        ],
      });
      if (answer === null) return;
      scope = answer as TaskScope;
    } else {
      const sure = await this.confirm.ask({
        title: 'Delete this task?',
        message: `This deletes “${name}”. Stars already earned are kept.`,
        confirmLabel: 'Delete',
        danger: true,
      });
      if (!sure) return;
    }

    this.saving.set(true);
    this.problems.set([]);
    try {
      await this.taskService.remove(id, scope);
      this.saved.emit();
      this.open.set(false);
    } catch (err) {
      this.problems.set([err instanceof Error ? err.message : 'The task could not be deleted.']);
    } finally {
      this.saving.set(false);
    }
  }
}
