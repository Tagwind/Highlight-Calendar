import { Recurrence, RepeatEnds, RepeatFrequency, Weekday } from './calendar-event';

/** A routine falls in one of these parts of the day; a chore has none. */
export type TaskBucket = 'morning' | 'afternoon' | 'evening';
export type TaskKind = 'chore' | 'routine';

/** One task still to do today, as /api/tasks/today returns it. */
export interface TaskItem {
  id: number;
  title: string;
  emoji: string | null;
  kind: TaskKind;
  bucket: TaskBucket | null;
  /** Stars awarded when it is completed. */
  stars: number;
  /** HH:mm start time of a chore, if it has one. */
  time: string | null;
  /** Already completed today. */
  done: boolean;
  /** Who did it, for a task on the up for grabs list that is done. */
  done_by: number | null;
}

/** One profile's day: how far along they are, their stars, and every task due today (sorted for display). */
export interface ProfileBoard {
  /** The profile this day is for, or null for the shared up for grabs list. */
  profile_id: number | null;
  /** Stars they can spend (earned minus spent). */
  stars: number;
  /** Tasks due today, finished or not. */
  total: number;
  completed: number;
  tasks: TaskItem[];
}

/** Body for POST /api/tasks. */
export interface NewTaskInput {
  title: string;
  emoji?: string;
  /** Who the task is for. A task made for several profiles is completed by each of them separately. */
  profile_ids: number[];
  /** A chore for the shared up for grabs list instead of for profiles: whoever completes it gets the stars. */
  up_for_grabs?: boolean;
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
