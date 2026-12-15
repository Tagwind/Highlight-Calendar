import { computed, inject, Injectable, resource } from '@angular/core';
import { NewTaskInput, ProfileBoard, TaskItem } from '../models';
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

  async create(input: NewTaskInput): Promise<void> {
    await request<{ id: number }>('/api/tasks', json('POST', input));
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
      await request(`/api/tasks/${task.id}/complete`, json('POST', { profile_id: profileId, day: this.day() }));
    } catch (err) {
      this.boards.set(before);
      throw err;
    }
  }
}
