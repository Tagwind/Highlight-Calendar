import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, DestroyRef, effect, ElementRef, inject, input, output, signal } from '@angular/core';
import { AvatarComponent, Button, Confetti, ConfettiOrigin, Dialog } from '../../base-components';
import { Icon } from '../../icon';
import { Profile, ProfileBoard, Season, TaskBucket, TaskItem, TaskList } from '../../models';
import { AppSettingsService, boardKey, BoardRef, ProfileService, TaskService } from '../../services';

/** How long a finished task shows its check, and when hidden fades away, before it moves (matches the CSS). */
const LEAVE_MS = 260;
/** How long a filter's confetti pop lasts before it is taken away (its pieces have faded out 3.3s into the throw). */
const BURST_MS = 4000;
let nextBurst = 0;

/** How far along one filter is: its tasks due today, and how many of them are done. */
interface FilterProgress {
  done: number;
  total: number;
}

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
  /** The chores of a season that isn't now: they can be looked at and edited, not completed. */
  later?: boolean;
}

/** What the honey do list's one offs are filed under: they belong to no season. */
type OneOff = 'one_off';
const ONE_OFF: OneOff = 'one_off';

/** What the list can be narrowed to: a part of the day or the plain chores, or on the honey do list, a season. */
export type TaskFilter = TaskBucket | 'chores' | Season | OneOff;

interface FilterInfo {
  value: TaskFilter;
  label: string;
  icon: string;
}

export interface SeasonInfo {
  value: Season;
  label: string;
  icon: string;
}

export const TASK_BUCKETS: BucketInfo[] = [
  { value: 'morning', label: 'Morning', icon: 'sunrise' },
  { value: 'afternoon', label: 'Afternoon', icon: 'sun' },
  { value: 'evening', label: 'Evening', icon: 'moon' },
];

const FILTERS: FilterInfo[] = [...TASK_BUCKETS, { value: 'chores', label: 'Chores', icon: 'tasks' }];

export const TASK_SEASONS: SeasonInfo[] = [
  { value: 'spring', label: 'Spring', icon: 'spring' },
  { value: 'summer', label: 'Summer', icon: 'sun' },
  { value: 'fall', label: 'Fall', icon: 'fall' },
  { value: 'winter', label: 'Winter', icon: 'winter' },
];
const ONE_OFF_INFO = { value: ONE_OFF, label: 'One offs', icon: 'pin' } as const;
const HONEY_FILTERS: FilterInfo[] = [...TASK_SEASONS, ONE_OFF_INFO];

/** "06-01" as "Jun 1". */
export function monthDayLabel(monthDay: string): string {
  const [month, day] = monthDay.split('-').map(Number);
  return new Date(2001, month - 1, day).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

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

/** Whose list a card is: a profile, or one of the shared lists (see `list`). */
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
   * Which list this card is. The shared ones (up for grabs, honey do) are nobody's: completing a task on them asks who
   * did it, and that person gets the stars. The honey do list is sorted by season instead of by part of the day.
   */
  readonly list = input<TaskList>('profile');
  /** This profile's day. Null until it has loaded. */
  readonly board = input<ProfileBoard | null>(null);
  /** The task screen is in reorder mode: the card is dragged as a whole and its content can't be pressed. */
  readonly reordering = input(false);
  /** A task was tapped (the left part of its row) to be edited. */
  readonly edit = output<TaskItem>();

  private readonly taskService = inject(TaskService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly everyone = inject(ProfileService).profiles.value;
  private readonly settings = inject(AppSettingsService);
  /** What happens to a task once it is done (the Completed tasks setting). */
  protected readonly mode = this.settings.completedTasks;

  /** The list is nobody's own: up for grabs or honey do. */
  protected readonly shared = computed(() => this.list() !== 'profile');
  protected readonly honey = computed(() => this.list() === 'honey_do');
  /** The season it is on the day shown (honey do only). */
  protected readonly season = computed(() => this.board()?.season?.current ?? null);

  protected readonly buckets = TASK_BUCKETS;
  protected readonly filters = computed(() => (this.honey() ? HONEY_FILTERS : FILTERS));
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
    if (this.honey()) return only === ONE_OFF ? !task.season : task.season === only;
    return only === 'chores' ? !task.bucket : task.bucket === only;
  }

  /** The list in order: morning, afternoon and evening routines, then the plain chores. */
  protected readonly sections = computed<Section[]>(() => {
    // Done tasks stay in the list only when the setting says to keep them there
    const keep = this.mode() === 'keep';
    const tasks = (this.board()?.tasks ?? []).filter((t) => (keep || !t.done) && this.inFilter(t));
    if (this.honey()) return this.honeySections(tasks);
    const sections: Section[] = this.buckets.map((b) => ({
      key: b.value,
      label: b.label,
      icon: b.icon,
      tasks: tasks.filter((t) => t.bucket === b.value),
    }));
    sections.push({ key: 'chores', label: 'Chores', icon: null, tasks: tasks.filter((t) => !t.bucket) });
    return sections.filter((s) => s.tasks.length);
  });

  /**
   * The honey do list: this season's chores, then the one offs. Picking another season in the filter shows that
   * season's chores instead, to look at or edit before it comes round.
   */
  private honeySections(due: TaskItem[]): Section[] {
    const now = this.season();
    const only = this.filter();
    if (only && only !== ONE_OFF && only !== now) {
      const info = TASK_SEASONS.find((s) => s.value === only)!;
      const tasks = (this.board()?.later ?? []).filter((t) => t.season === only);
      return tasks.length ? [{ key: only, label: info.label, icon: info.icon, tasks, later: true }] : [];
    }
    const current = TASK_SEASONS.find((s) => s.value === now);
    const sections: Section[] = [];
    if (current) {
      sections.push({
        key: current.value,
        label: current.label,
        icon: current.icon,
        tasks: due.filter((t) => t.season === now),
      });
    }
    sections.push({
      key: ONE_OFF,
      label: ONE_OFF_INFO.label,
      icon: ONE_OFF_INFO.icon,
      tasks: due.filter((t) => !t.season),
    });
    return sections.filter((s) => s.tasks.length);
  }

  /** When the season picked in the filter comes round next, if it isn't now: "Back Jun 1". */
  protected readonly comesBack = computed<string | null>(() => {
    const only = this.filter();
    if (!this.honey() || !only || only === ONE_OFF || only === this.season()) return null;
    return `Back ${monthDayLabel(this.settings.seasonStarts()[only as Season])}`;
  });

  /** The completed list under the tasks, when the setting moves finished tasks there. */
  protected readonly completedTasks = computed<TaskItem[]>(() =>
    this.mode() === 'list' ? (this.board()?.tasks ?? []).filter((t) => t.done && this.inFilter(t)) : [],
  );

  /** What to say when there is nothing to list. */
  protected readonly message = computed<string | null>(() => {
    if (!this.board()) return null;
    if (this.sections().length) return null;
    if (this.honey()) {
      const only = this.filter();
      if (only && only !== ONE_OFF && only !== this.season()) {
        return `Nothing saved for ${TASK_SEASONS.find((s) => s.value === only)!.label.toLowerCase()} yet.`;
      }
      if (!this.total()) return 'Nothing on the list. Add a chore with +.';
      return only ? 'All done here! 🎉' : 'All done for now! 🎉';
    }
    if (!this.total()) return this.shared() ? 'Nothing up for grabs today.' : 'Nothing to do today.';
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
    const key = boardKey(this.owner());
    const day = this.taskService.boards.value().find((b) => boardKey(b) === key);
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

  /** The avatar letter: the first letter of the name, or a picture for a shared list. */
  protected avatarLabel(): string {
    if (this.list() === 'grabs') return '🙋';
    if (this.honey()) return '🍯';
    return this.firstLetter(this.profile().name);
  }

  /** The filter button's name for screen readers: says which season it is now. */
  protected filterLabel(f: FilterInfo): string {
    const name = f.value === this.season() ? `${f.label} (now)` : f.label;
    const p = this.filterProgress().get(f.value);
    return p ? `${name}, ${p.done} of ${p.total} done` : name;
  }

  /** The filter a task is counted under: its part of the day (or chores), or on the honey do list its season. */
  private filterOf(task: TaskItem): TaskFilter {
    if (this.honey()) return task.season ?? ONE_OFF;
    return task.bucket ?? 'chores';
  }

  /** Each filter's progress for the day, for the ring around it. Filters with nothing due have no entry. */
  protected readonly filterProgress = computed(() => {
    const progress = new Map<TaskFilter, FilterProgress>();
    for (const task of this.board()?.tasks ?? []) {
      const key = this.filterOf(task);
      const p = progress.get(key) ?? { done: 0, total: 0 };
      progress.set(key, { done: p.done + (task.done ? 1 : 0), total: p.total + 1 });
    }
    return progress;
  });

  /** How much of the ring is filled, 0 to 100. */
  protected ringPercent(filter: TaskFilter): number {
    const p = this.filterProgress().get(filter);
    return p ? (p.done / p.total) * 100 : 0;
  }

  /** Confetti popping from filters whose tasks were just all completed. */
  protected readonly bursts = signal<(ConfettiOrigin & { id: number })[]>([]);

  /** Pops confetti from a filter's circle, if it is on the card. */
  private burstFrom(filter: TaskFilter) {
    const host = this.host.nativeElement;
    const circle = host.querySelector(`[data-filter="${filter}"] .filter__circle`);
    if (!circle) return;
    const card = host.getBoundingClientRect();
    const at = circle.getBoundingClientRect();
    // A filter scrolled out of sight pops from the edge of the card nearest to it
    const x = Math.min(Math.max(at.left + at.width / 2 - card.left, 0), card.width);
    const y = at.top + at.height / 2 - card.top;
    const burst = { id: nextBurst++, x, y };
    this.bursts.update((all) => [...all, burst]);
    const timer = setTimeout(() => this.bursts.update((all) => all.filter((b) => b !== burst)), BURST_MS);
    this.destroyRef.onDestroy(() => clearTimeout(timer));
  }

  protected profileFor(id: number | null) {
    return id === null ? undefined : this.everyone().find((p) => p.id === id);
  }

  /** The board this card shows. */
  private owner(): BoardRef {
    return { list: this.list(), profile_id: this.shared() ? null : this.profile().id };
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
    if (this.shared()) {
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
    const filter = this.filterOf(task);
    try {
      await this.taskService.complete(this.owner(), task, doneBy);
      // The board has already counted it, so this filter is finished if its last task was this one
      const p = this.filterProgress().get(filter);
      if (p && p.done >= p.total) this.burstFrom(filter);
      if (!this.shared() && this.allDone()) this.celebrate();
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
