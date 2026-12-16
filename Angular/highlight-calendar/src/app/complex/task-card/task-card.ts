import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { AvatarComponent, Button, Confetti, Dialog } from '../../base-components';
import { Icon } from '../../icon';
import { Profile, ProfileBoard, TaskBucket, TaskItem } from '../../models';
import { AppSettingsService, ProfileService, TaskService } from '../../services';

/** How long a finished task shows its check, and when hidden fades away, before it moves (matches the CSS). */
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

/** What the pop-up says when the last task of the day is done. One is picked at random. */
const CHEERS = [
  { emoji: '🎉', title: 'All done!' },
  { emoji: '🌟', title: "You're a superstar!" },
  { emoji: '🏆', title: 'Champion!' },
  { emoji: '🦄', title: 'Magical work!' },
  { emoji: '🚀', title: 'Blast off!' },
  { emoji: '🥳', title: 'You did it!' },
];
/** How long the pop-up stays before it closes by itself. */
const CHEER_SECONDS = 10;

/** Whose list a card is: a profile, or the shared up for grabs list (see `grabs`). */
export type TaskCardOwner = Pick<Profile, 'id' | 'name' | 'color' | 'icon'>;

/**
 * One profile's day on the task screen. The header (avatar, name, today's progress, stars) and the
 * morning / afternoon / evening filter stay put; only the list under them scrolls.
 *   <hl-task-card [profile]="p" [board]="board" />
 */
@Component({
  selector: 'hl-task-card',
  imports: [AvatarComponent, Button, Confetti, Dialog, Icon, NgTemplateOutlet],
  templateUrl: './task-card.html',
  styleUrl: './task-card.scss',
  // The profile's color drives every tint on the card (see task-card.scss)
  host: { '[style.--tone]': 'profile().color', '[class.reordering]': 'reordering()' },
})
export class TaskCard {
  readonly profile = input.required<TaskCardOwner>();
  /**
   * This card is the shared up for grabs list, not a profile's. Its tasks have nobody's name on them: completing one
   * asks who did it, and that person gets the stars.
   */
  readonly grabs = input(false);
  /** This profile's day. Null until it has loaded. */
  readonly board = input<ProfileBoard | null>(null);
  /** The task screen is in reorder mode: the card is dragged as a whole and its content can't be pressed. */
  readonly reordering = input(false);
  /** A task was tapped (the left part of its row) to be edited. */
  readonly edit = output<TaskItem>();

  private readonly taskService = inject(TaskService);
  protected readonly everyone = inject(ProfileService).profiles.value;
  /** What happens to a task once it is done (the Completed tasks setting). */
  protected readonly mode = inject(AppSettingsService).completedTasks;

  protected readonly buckets = TASK_BUCKETS;
  protected readonly filters = FILTERS;
  /** The part of the day, or the chores, the list is narrowed to. Null shows everything. */
  protected readonly filter = signal<TaskFilter | null>(null);
  /** Tasks that were just ticked and are fading out. */
  protected readonly leaving = signal<ReadonlySet<number>>(new Set());
  protected readonly error = signal<string | null>(null);

  /** The "all done" pop-up with confetti, shown when the last task of the day is completed. */
  /** The "who did it?" list for an up for grabs task. */
  protected readonly pickerOpen = signal(false);
  protected readonly picking = signal<TaskItem | null>(null);

  protected readonly celebrating = signal(false);
  protected readonly cheer = signal(CHEERS[0]);
  /** Thrown along with the confetti */
  protected readonly partyEmojis = ['🎈', '⭐', '🥳', '🎊'];

  protected readonly total = computed(() => this.board()?.total ?? 0);
  protected readonly completed = computed(() => this.board()?.completed ?? 0);
  protected readonly stars = computed(() => this.board()?.stars ?? 0);
  protected readonly percent = computed(() => (this.total() ? (this.completed() / this.total()) * 100 : 0));

  /** Whether the completed list under the tasks is open. Starts closed. */
  protected readonly completedOpen = signal(false);

  /** Tasks that belong to the current filter. */
  private inFilter(task: TaskItem): boolean {
    const only = this.filter();
    if (!only) return true;
    return only === 'chores' ? !task.bucket : task.bucket === only;
  }

  /** The list in order: morning, afternoon and evening routines, then the plain chores. */
  protected readonly sections = computed<Section[]>(() => {
    // Done tasks stay in the list only when the setting says to keep them there
    const keep = this.mode() === 'keep';
    const tasks = (this.board()?.tasks ?? []).filter((t) => (keep || !t.done) && this.inFilter(t));
    const sections: Section[] = this.buckets.map((b) => ({
      key: b.value,
      label: b.label,
      icon: b.icon,
      tasks: tasks.filter((t) => t.bucket === b.value),
    }));
    sections.push({ key: 'chores', label: 'Chores', icon: null, tasks: tasks.filter((t) => !t.bucket) });
    return sections.filter((s) => s.tasks.length);
  });

  /** The completed list under the tasks, when the setting moves finished tasks there. */
  protected readonly completedTasks = computed<TaskItem[]>(() =>
    this.mode() === 'list' ? (this.board()?.tasks ?? []).filter((t) => t.done && this.inFilter(t)) : [],
  );

  /** What to say when there is nothing to list. */
  protected readonly message = computed<string | null>(() => {
    if (!this.board()) return null;
    if (!this.total()) return this.grabs() ? 'Nothing up for grabs today.' : 'Nothing to do today.';
    if (this.sections().length) return null;
    return this.filter() ? 'Nothing left for this part of the day.' : 'All done! 🎉';
  });

  constructor() {
    // The pop-up closes by itself after a while
    effect((onCleanup) => {
      if (!this.celebrating()) return;
      const timer = setTimeout(() => this.celebrating.set(false), CHEER_SECONDS * 1000);
      onCleanup(() => clearTimeout(timer));
    });
  }

  /** Everything due today is done for this profile. Read from the service, which has already marked the task done. */
  private allDone(): boolean {
    const day = this.taskService.boards.value().find((b) => b.profile_id === this.owner());
    return !!day && day.total > 0 && day.completed >= day.total;
  }

  private celebrate() {
    this.cheer.set(CHEERS[Math.floor(Math.random() * CHEERS.length)]);
    this.celebrating.set(true);
  }

  protected toggleCompleted() {
    this.completedOpen.update((open) => !open);
  }

  protected toggleFilter(value: TaskFilter) {
    this.filter.update((current) => (current === value ? null : value));
  }

  /** The avatar letter: the first letter of the name, or a raised hand for the up for grabs list. */
  protected avatarLabel(): string {
    return this.grabs() ? '🙋' : this.firstLetter(this.profile().name);
  }

  protected profileFor(id: number | null) {
    return id === null ? undefined : this.everyone().find((p) => p.id === id);
  }

  /** The id of the board this card shows: a profile's, or null for the up for grabs list. */
  private owner(): number | null {
    return this.grabs() ? null : this.profile().id;
  }

  protected firstLetter(name: string) {
    return name.trim().charAt(0).toUpperCase();
  }

  /** The check at the right of a task: completes it, or takes the completion back if it is already done. */
  protected async finish(task: TaskItem) {
    if (this.leaving().has(task.id)) return;
    this.error.set(null);
    if (task.done) {
      try {
        await this.taskService.uncomplete(this.owner(), task);
      } catch (err) {
        this.error.set(err instanceof Error ? err.message : 'That task could not be changed.');
      }
      return;
    }
    if (this.grabs()) {
      // Anyone could have done it, so ask who
      this.picking.set(task);
      this.pickerOpen.set(true);
      return;
    }
    await this.markDone(task);
  }

  /** The person chosen in the "who did it" list: the task is completed and they get its stars. */
  protected async pickDoer(profileId: number) {
    const task = this.picking();
    this.pickerOpen.set(false);
    if (task) await this.markDone(task, profileId);
  }

  private async markDone(task: TaskItem, doneBy?: number) {
    // Show the check filled for a moment first, unless the task stays exactly where it is
    this.leaving.update((s) => new Set(s).add(task.id));
    if (this.mode() !== 'keep') await new Promise((resolve) => setTimeout(resolve, LEAVE_MS));
    try {
      await this.taskService.complete(this.owner(), task, doneBy);
      if (!this.grabs() && this.allDone()) this.celebrate();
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
