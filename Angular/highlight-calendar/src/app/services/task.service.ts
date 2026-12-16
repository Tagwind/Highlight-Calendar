import { computed, inject, Injectable, resource } from '@angular/core';
import { NewTaskInput, ProfileBoard, TaskDetail, TaskItem, TaskList, TaskScope, UpdateTaskInput } from '../models';
import { toISO } from '../utils/date-utils';
import { TaskDay } from './task-day';

/** fetch wrapper that turns Flask's {"error": "..."} responses into thrown errors. */
async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      message = (await res.json()).error ?? message;
    } catch {}
    throw new Error(message);
  }
  return res.json() as Promise<T>;
}

function json(method: string, body: unknown): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

/** Which board a list is: a profile's (by id), or one of the shared lists, which have no profile. */
export interface BoardRef {
  list: TaskList;
  profile_id: number | null;
}

/** One key per board, so the two shared lists (both without a profile) are told apart. */
export function boardKey(ref: BoardRef): string {
  return ref.list === 'profile' ? `profile:${ref.profile_id}` : ref.list;
}

@Injectable({ providedIn: 'root' })
export class TaskService {
  private readonly taskDay = inject(TaskDay);

  /** The day shown as YYYY-MM-DD: today unless another was chosen in the header. Changing it reloads the boards. */
  readonly day = computed(() => toISO(this.taskDay.date()));

  /** Every profile's day: progress, stars and the tasks still to do. */
  readonly boards = resource({
    params: () => this.day(),
    loader: ({ params: day, abortSignal }) =>
      request<ProfileBoard[]>(`/api/tasks/today?day=${day}`, { signal: abortSignal }),
    defaultValue: [],
  });

  /** Makes one task for each chosen profile. */
  async create(input: NewTaskInput): Promise<void> {
    await request('/api/tasks', json('POST', input));
    this.boards.reload();
  }

  /** One task in full, for the edit form. */
  get(id: number): Promise<TaskDetail> {
    return request<TaskDetail>(`/api/tasks/${id}`);
  }

  /** Changes this person's copy ('this') or every copy made together ('all', which also adds or removes profiles). */
  async update(id: number, input: UpdateTaskInput): Promise<void> {
    await request(`/api/tasks/${id}`, json('PUT', input));
    this.boards.reload();
  }

  async remove(id: number, scope: TaskScope): Promise<void> {
    await request(`/api/tasks/${id}?scope=${scope}`, { method: 'DELETE' });
    this.boards.reload();
  }

  /**
   * Completes a task. `on` is the list it is on. `doneBy` is who did it, for a task on a shared list (up for grabs,
   * honey do), and gets the stars. The board changes straight away (the task is marked done, progress and stars go
   * up) and is put back if the server refuses.
   */
  async complete(on: BoardRef, task: TaskItem, doneBy?: number): Promise<void> {
    const credited = on.profile_id ?? doneBy ?? null;
    const key = boardKey(on);
    const before = this.boards.value();
    this.boards.set(
      before.map((b) => {
        let next = b;
        if (boardKey(b) === key) {
          next = {
            ...next,
            completed: b.completed + 1,
            tasks: b.tasks.map((t) => (t.id === task.id ? { ...t, done: true, done_by: doneBy ?? null } : t)),
          };
        }
        if (credited !== null && b.list === 'profile' && b.profile_id === credited) {
          next = { ...next, stars: next.stars + task.stars };
        }
        return next;
      }),
    );
    try {
      const body = doneBy === undefined ? { day: this.day() } : { day: this.day(), profile_id: doneBy };
      await request(`/api/tasks/${task.id}/complete`, json('POST', body));
    } catch (err) {
      this.boards.set(before);
      throw err;
    }
  }

  /** Takes a completion back: the task is to do again and its stars are taken off whoever got them. */
  async uncomplete(on: BoardRef, task: TaskItem): Promise<void> {
    const credited = on.profile_id ?? task.done_by;
    const key = boardKey(on);
    const before = this.boards.value();
    this.boards.set(
      before.map((b) => {
        let next = b;
        if (boardKey(b) === key) {
          next = {
            ...next,
            completed: Math.max(0, b.completed - 1),
            tasks: b.tasks.map((t) => (t.id === task.id ? { ...t, done: false, done_by: null } : t)),
          };
        }
        if (credited !== null && b.list === 'profile' && b.profile_id === credited) {
          next = { ...next, stars: next.stars - task.stars };
        }
        return next;
      }),
    );
    try {
      await request(`/api/tasks/${task.id}/complete?day=${this.day()}`, { method: 'DELETE' });
    } catch (err) {
      this.boards.set(before);
      throw err;
    }
  }
}
