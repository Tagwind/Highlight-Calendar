import { Component, computed, inject, signal } from '@angular/core';
import { FloatingActionButton } from '../../base-components';
import { TaskCard, TaskFormDialog } from '../../complex';
import { ProfileService, TaskService } from '../../services';

/** One card per profile, side by side, each with that person's chores for today. */
@Component({
  imports: [FloatingActionButton, TaskCard, TaskFormDialog],
  selector: 'hl-tasks',
  styleUrl: './tasks.scss',
  templateUrl: './tasks.html',
})
export class Tasks {
  protected readonly profiles = inject(ProfileService).profiles.value;
  private readonly boards = inject(TaskService).boards;

  protected readonly formOpen = signal(false);

  private readonly boardById = computed(() => new Map(this.boards.value().map((b) => [b.profile_id, b])));

  protected boardFor(profileId: number) {
    return this.boardById().get(profileId) ?? null;
  }
}
