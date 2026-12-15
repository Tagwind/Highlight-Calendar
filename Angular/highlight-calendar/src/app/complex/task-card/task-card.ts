import { Component, computed, inject, input, output, signal } from '@angular/core';
import { AvatarComponent } from '../../base-components';
import { Icon } from '../../icon';
import { Profile, ProfileBoard, TaskBucket, TaskItem } from '../../models';
import { TaskService } from '../../services';

/** How long a finished task takes to fade away before it is taken off the list (matches the CSS). */
const LEAVE_MS = 260;

interface BucketInfo {
  value: TaskBucket;
  label: string;
  icon: string;
}
interface Section {
  key: string;
  label: string;
  icon: string | null;
  tasks: TaskItem[];
}

/** What the list can be narrowed to: a part of the day, or the plain chores. */
export type TaskFilter = TaskBucket | 'chores';

interface FilterInfo {
  value: TaskFilter;
  label: string;
  icon: string;
}

export const TASK_BUCKETS: BucketInfo[] = [
  { value: 'morning', label: 'Morning', icon: 'sunrise' },
  { value: 'afternoon', label: 'Afternoon', icon: 'sun' },
  { value: 'evening', label: 'Evening', icon: 'moon' },
];

const FILTERS: FilterInfo[] = [...TASK_BUCKETS, { value: 'chores', label: 'Chores', icon: 'tasks' }];

/**
 * One profile's day on the task screen. The header (avatar, name, today's progress, stars) and the
 * morning / afternoon / evening filter stay put; only the list under them scrolls.
 *   <hl-task-card [profile]="p" [board]="board" />
 */
@Component({
  selector: 'hl-task-card',
  imports: [AvatarComponent, Icon],
  templateUrl: './task-card.html',
  styleUrl: './task-card.scss',
  // The profile's color drives every tint on the card (see task-card.scss)
  host: { '[style.--tone]': 'profile().color' },
})
export class TaskCard {
  readonly profile = input.required<Profile>();
  /** This profile's day. Null until it has loaded. */
  readonly board = input<ProfileBoard | null>(null);
  /** A task was tapped (the left part of its row) to be edited. */
  readonly edit = output<TaskItem>();

  private readonly taskService = inject(TaskService);

  protected readonly buckets = TASK_BUCKETS;
  protected readonly filters = FILTERS;
  /** The part of the day, or the chores, the list is narrowed to. Null shows everything. */
  protected readonly filter = signal<TaskFilter | null>(null);
  /** Tasks that were just ticked and are fading out. */
  protected readonly leaving = signal<ReadonlySet<number>>(new Set());
  protected readonly error = signal<string | null>(null);

  protected readonly total = computed(() => this.board()?.total ?? 0);
  protected readonly completed = computed(() => this.board()?.completed ?? 0);
  protected readonly stars = computed(() => this.board()?.stars ?? 0);
  protected readonly percent = computed(() => (this.total() ? (this.completed() / this.total()) * 100 : 0));

  /** The list in order: morning, afternoon and evening routines, then the plain chores. */
  protected readonly sections = computed<Section[]>(() => {
    const tasks = this.board()?.tasks ?? [];
    const only = this.filter();
    const sections: Section[] = this.buckets.map((b) => ({
      key: b.value,
      label: b.label,
      icon: b.icon,
      tasks: tasks.filter((t) => t.bucket === b.value),
    }));
    sections.push({ key: 'chores', label: 'Chores', icon: null, tasks: tasks.filter((t) => !t.bucket) });
    return sections.filter((s) => (only ? s.key === only : true) && s.tasks.length);
  });

  protected readonly remaining = computed(() => this.board()?.tasks.length ?? 0);

  protected toggleFilter(value: TaskFilter) {
    this.filter.update((current) => (current === value ? null : value));
  }

  protected firstLetter(name: string) {
    return name.trim().charAt(0).toUpperCase();
  }

  protected async finish(task: TaskItem) {
    if (this.leaving().has(task.id)) return;
    this.error.set(null);
    this.leaving.update((s) => new Set(s).add(task.id));
    await new Promise((resolve) => setTimeout(resolve, LEAVE_MS));
    try {
      await this.taskService.complete(this.profile().id, task);
    } catch (err) {
      // The task comes back, unticked
      this.error.set(err instanceof Error ? err.message : 'That task could not be completed.');
    } finally {
      this.leaving.update((s) => {
        const next = new Set(s);
        next.delete(task.id);
        return next;
      });
    }
  }
}
