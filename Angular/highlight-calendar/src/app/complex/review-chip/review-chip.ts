import { Component, computed, inject } from '@angular/core';
import { Chip } from '../../base-components/chip/chip';
import { NotificationService } from '../../services/notification.service';
import { PendingEventsService } from '../../services/pending-events.service';

/** The action that opens the review list (registered in app.ts, and sent with the backend's review notification). */
const OPEN_REVIEW = 'open-review';

/**
 * "✨ 3 events to review" in the header, for as long as the AI's events are waiting to be checked. The notification
 * saying they arrived can be dismissed without reviewing them, so this keeps a way back to the review list. Shows
 * nothing when none are waiting. Kept up to date by live updates (PendingEventsService listens once loaded).
 */
@Component({
  selector: 'hl-review-chip',
  imports: [Chip],
  templateUrl: './review-chip.html',
  styleUrl: './review-chip.scss',
})
export class ReviewChip {
  private readonly pending = inject(PendingEventsService);
  private readonly notifications = inject(NotificationService);

  protected readonly count = this.pending.count;
  protected readonly label = computed(() => `${this.count()} event${this.count() === 1 ? '' : 's'} to review`);

  constructor() {
    // Something may have been added (an email to Hermes, a scan on the phone) since the list was last loaded
    void this.pending.load();
  }

  protected open() {
    this.notifications.runAction(OPEN_REVIEW);
  }
}
