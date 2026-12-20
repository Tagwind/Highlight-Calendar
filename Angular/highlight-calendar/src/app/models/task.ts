import { Recurrence, RepeatEnds, RepeatFrequency, Weekday } from './calendar-event';

/** A routine falls in one of these parts of the day; a chore has none. */
export type TaskBucket = 'morning' | 'afternoon' | 'evening';
export type TaskKind = 'chore' | 'routine';
/** A honey do chore comes back every year in one of these. Their start dates are chosen in Settings. */
export type Season = 'spring' | 'summer' | 'fall' | 'winter';
/** Whose list a board is: a profile's, the shared up for grabs list, or the honey do list. */
export type TaskList = 'profile' | 'grabs' | 'honey_do';

/** One task still to do today, as /api/tasks/today returns it. */
export interface TaskItem {
  id: number;
  title: string;
  emoji: string | null;
  kind: TaskKind;
  bucket: TaskBucket | null;
  /** The season a honey do chore comes back in; null for a one off (and every other task). */
  season: Season | null;
  /** Stars awarded when it is completed. */
  stars: number;
  /** HH:mm start time of a chore, if it has one. */
  time: string | null;
  /** Already completed today, or for a seasonal honey do chore, already completed this season. */
  done: boolean;
  /** Who did it, for a task on the up for grabs or honey do list that is done. */
  done_by: number | null;
}

/** One profile's day: how far along they are, their stars, and every task due today (sorted for display). */
export interface ProfileBoard {
  /** The profile this day is for, or null for the shared up for grabs and honey do lists. */
  profile_id: number | null;
  list: TaskList;
  /** Stars they can spend (earned minus spent). */
  stars: number;
  /** Tasks due today, finished or not. */
  total: number;
  completed: number;
  tasks: TaskItem[];
  /** Honey do only: the season the day falls in (YYYY-MM-DD, `end` is the first day of the next one). */
  season?: { current: Season; start: string; end: string };
  /** Honey do only: the chores of the other seasons. Not due, so not counted in total. */
  later?: TaskItem[];
}

/** One task as GET /api/tasks lists it: every task, due today or not, for the companion app's task list. */
export interface TaskSummary {
  id: number;
  /** The profile this copy is for; null on the up for grabs and honey do lists. */
  profile_id: number | null;
  list: TaskList;
  title: string;
  emoji: string | null;
  kind: TaskKind;
  bucket: TaskBucket | null;
  season: Season | null;
  stars: number;
  /** YYYY-MM-DD */
  start_date: string;
  /** HH:mm */
  start_time: string | null;
  recurrence: TaskDetail['recurrence'];
  /** A task that doesn't repeat and has been done: it won't come up again. */
  finished: boolean;
}

/** Body for POST /api/tasks. */
export interface NewTaskInput {
  title: string;
  emoji?: string;
  /** Who the task is for. A task made for several profiles is completed by each of them separately. */
  profile_ids: number[];
  /** A task for the shared up for grabs list instead of for profiles: whoever completes it gets the stars. */
  up_for_grabs?: boolean;
  /** A chore for the honey do list. Like up for grabs, whoever completes it gets the stars. */
  honey_do?: boolean;
  /** Honey do only: the season it comes back in every year, or null for a one off. A seasonal chore has no repeat. */
  season?: Season | null;
  kind: TaskKind;
  /** Routines only. */
  bucket?: TaskBucket;
  /** YYYY-MM-DD. For a routine this is the day it starts (today). */
  start_date: string;
  /** HH:mm, chores only. */
  start_time?: string;
  stars?: number;
  recurrence?: Recurrence;
}

/** Which tasks an edit or delete reaches: just this person's copy, or every copy made together. */
export type TaskScope = 'this' | 'all';

/** Body for PUT /api/tasks/<id>. */
export interface UpdateTaskInput extends NewTaskInput {
  scope: TaskScope;
}

/** One task in full, as GET /api/tasks/<id> returns it, for the edit form. */
export interface TaskDetail {
  id: number;
  /** The profile this copy is for, or null when it is on the up for grabs list. */
  profile_id: number | null;
  up_for_grabs: boolean;
  honey_do: boolean;
  season: Season | null;
  /** Every profile the task was made for, this one included. More than one means it can be edited per person. */
  group_profile_ids: number[];
  title: string;
  emoji: string | null;
  kind: TaskKind;
  bucket: TaskBucket | null;
  /** YYYY-MM-DD */
  start_date: string;
  /** HH:mm */
  start_time: string | null;
  stars: number;
  recurrence: { freq: RepeatFrequency; interval: number; weekdays?: Weekday[]; ends: RepeatEnds } | null;
}
