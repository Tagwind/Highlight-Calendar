import { Component, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { Tile } from '../../base-components';
import { EventFormDialog } from '../../complex/event-form-dialog/event-form-dialog';
import { GiveStarsDialog } from '../../complex/give-stars-dialog/give-stars-dialog';
import { PhotoEvents } from '../../complex/photo-events/photo-events';
import { RecipeImport } from '../../complex/recipe-import/recipe-import';
import { RewardFormDialog } from '../../complex/reward-form-dialog/reward-form-dialog';
import { TaskFormDialog } from '../../complex/task-form-dialog/task-form-dialog';
import { AppSettingsService } from '../../services/app-settings.service';
import { PendingEventsService } from '../../services/pending-events.service';
import { ToastService } from '../../services/toast.service';

/**
 * The companion app: what a phone opens to. A title over a grid of tiles,
 * each tile going somewhere or doing something.
 */
@Component({
  imports: [EventFormDialog, GiveStarsDialog, PhotoEvents, RecipeImport, RewardFormDialog, TaskFormDialog, Tile],
  selector: 'hl-companion',
  styleUrl: './companion.scss',
  templateUrl: './companion.html',
  // Events can be found while the app is in the background (a scan left running, later an email)
  host: { '(document:visibilitychange)': 'onVisibility()' },
})
export class Companion {
  protected readonly settings = inject(AppSettingsService);
  protected readonly pending = inject(PendingEventsService);
  private readonly router = inject(Router);
  private readonly toast = inject(ToastService);

  protected readonly eventFormOpen = signal(false);
  protected readonly taskFormOpen = signal(false);
  protected readonly rewardFormOpen = signal(false);
  protected readonly starsOpen = signal(false);

  constructor() {
    void this.pending.load();
  }

  protected onVisibility() {
    if (document.visibilityState === 'visible') void this.pending.load();
  }

  protected reviewCaption(): string {
    const count = this.pending.count();
    if (!this.pending.loaded()) return '';
    return count ? `${count} waiting` : 'Nothing waiting';
  }

  /** The calendar isn't open here, so say it worked. */
  protected onEventSaved() {
    this.toast.show({ title: 'Event added', kind: 'success' });
  }

  /** The task screen isn't open here, so say it worked. */
  protected onTaskSaved() {
    this.toast.show({ title: 'Task added', kind: 'success' });
  }

  protected openSettings() {
    void this.router.navigate(['/companion/settings']);
  }
}
