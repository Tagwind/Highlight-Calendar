import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { AvatarComponent, FloatingActionButton } from '../../base-components';
import { TASK_BUCKETS, TASK_SEASONS } from '../../complex';
import { TaskFormDialog } from '../../complex/task-form-dialog/task-form-dialog';
import { Icon } from '../../icon';
import { TaskSummary } from '../../models';
import { AppSettingsService, LiveUpdatesService, ProfileService, TaskService } from '../../services';
import { parseISO, toISO } from '../../utils/date-utils';
import { describeRecurrence } from '../../utils/recurrence';
import { deviceTimeZone, timeFormatter } from '../../utils/time-utils';

/** One person's or shared list's tasks, under its name. */
interface TaskGroup {
  key: string;
  name: string;
  color: string;
  icon: string | null;
  /** The avatar letter, or an emoji for a shared list. */
  label: string;
  tasks: TaskSummary[];
}

/**
 * The companion app's task list: every task, due today or not, by whose list it is on. Tapping one opens it in the
 * task form to change or delete it. This is the only place tasks are edited; the big screen adds and completes them.
 */
@Component({
  imports: [AvatarComponent, FloatingActionButton, Icon, NgTemplateOutlet, TaskFormDialog],
  selector: 'hl-companion-tasks',
  styleUrl: './companion-tasks.scss',
  templateUrl: './companion-tasks.html',
})
export class CompanionTasks {
  private readonly taskService = inject(TaskService);
  private readonly settings = inject(AppSettingsService);
  private readonly profiles = inject(ProfileService).profiles.value;

  private readonly tasks = signal<TaskSummary[]>([]);
  protected readonly loaded = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly formOpen = signal(false);
  /** The task open in the form, or null when it is adding one. */
  protected readonly editId = signal<number | null>(null);

  /** Tasks still to come, by list: each profile in order, then up for grabs, then honey do. Empty lists are left out. */
  protected readonly groups = computed<TaskGroup[]>(() => {
    const active = this.tasks().filter((t) => !t.finished);
    const groups: TaskGroup[] = this.profiles().map((p) => ({
      key: `profile:${p.id}`,
      name: p.name,
      color: p.color,
      icon: p.icon,
      label: p.name.trim().charAt(0).toUpperCase(),
      tasks: active.filter((t) => t.list === 'profile' && t.profile_id === p.id),
    }));
    groups.push(
      {
        key: 'grabs',
        name: this.settings.upForGrabsName(),
        color: 'var(--accent)',
        icon: null,
        label: '🙋',
        tasks: active.filter((t) => t.list === 'grabs'),
      },
      {
        key: 'honey_do',
        name: this.settings.honeyDoName(),
        color: 'var(--accent)',
        icon: null,
        label: '🍯',
        tasks: active.filter((t) => t.list === 'honey_do'),
      },
    );
    return groups.filter((g) => g.tasks.length);
  });

  /** One-off chores that are done: kept so they can still be looked at or deleted. */
  protected readonly finished = computed(() => this.tasks().filter((t) => t.finished));
  protected readonly finishedOpen = signal(false);

  constructor() {
    void this.load();
    inject(LiveUpdatesService).on(['tasks', 'profiles'], () => void this.load());
  }

  private async load() {
    try {
      this.tasks.set(await this.taskService.list());
      this.error.set(null);
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'The tasks could not be loaded.');
    } finally {
      this.loaded.set(true);
    }
  }

  protected edit(task: TaskSummary) {
    this.editId.set(task.id);
    this.formOpen.set(true);
  }

  protected add() {
    this.editId.set(null);
    this.formOpen.set(true);
  }

  /** Saved or deleted: the list is read again. */
  protected onSaved() {
    void this.load();
  }

  /** Whose a finished task was, for the finished list. */
  protected ownerName(task: TaskSummary): string {
    if (task.list === 'grabs') return this.settings.upForGrabsName();
    if (task.list === 'honey_do') return this.settings.honeyDoName();
    return this.profiles().find((p) => p.id === task.profile_id)?.name ?? '';
  }

  /** When the task comes up, in a few words: "Morning · Every day", "Every fall", "Dec 29 · 4:00 PM". */
  protected when(task: TaskSummary): string {
    const parts: string[] = [];
    if (task.kind === 'routine') parts.push(TASK_BUCKETS.find((b) => b.value === task.bucket)?.label ?? 'Routine');
    const today = toISO(new Date());
    if (task.season) {
      parts.push(`Every ${TASK_SEASONS.find((s) => s.value === task.season)!.label.toLowerCase()}`);
    } else if (task.recurrence) {
      parts.push(describeRecurrence(task.recurrence));
      if (task.start_date > today) parts.push(`from ${this.dateLabel(task.start_date)}`);
    } else if (task.kind === 'chore') {
      parts.push(task.start_date > today ? this.dateLabel(task.start_date) : 'One off');
    }
    if (task.start_time) parts.push(this.timeLabel(task.start_time));
    return parts.join(' · ');
  }

  private dateLabel(iso: string): string {
    return parseISO(iso)?.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) ?? iso;
  }

  private timeLabel(time: string): string {
    const [h, m] = time.split(':').map(Number);
    const at = new Date();
    at.setHours(h, m, 0, 0);
    return timeFormatter(deviceTimeZone(), this.settings.timeFormat()).format(at);
  }
}
