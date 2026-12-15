import { computed, inject, Injectable, resource } from '@angular/core';
import { NewTaskInput, ProfileBoard, TaskDetail, TaskItem, TaskScope, UpdateTaskInput } from '../models';
import { toISO } from '../utils/date-utils';
import { CalendarState } from './calendar-state';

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

@Injectable({ providedIn: 'root' })
export class TaskService {
  private readonly calendar = inject(CalendarState);

  /** Today as YYYY-MM-DD. Changing at midnight reloads the boards, so a kiosk left on shows the new day. */
  readonly day = computed(() => toISO(this.calendar.today()));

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
   * Completes a task for a profile. The board changes straight away (the task goes, progress and stars go up)
   * and is put back if the server refuses.
   */
  async complete(profileId: number, task: TaskItem): Promise<void> {
    const before = this.boards.value();
    this.boards.set(
      before.map((b) =>
        b.profile_id === profileId
          ? {
              ...b,
              completed: b.completed + 1,
              stars: b.stars + task.stars,
              tasks: b.tasks.filter((t) => t.id !== task.id),
            }
          : b,
      ),
    );
    try {
      await request(`/api/tasks/${task.id}/complete`, json('POST', { day: this.day() }));
    } catch (err) {
      this.boards.set(before);
      throw err;
    }
  }
}
