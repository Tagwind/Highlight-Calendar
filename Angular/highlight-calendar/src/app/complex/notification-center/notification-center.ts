import { Component, computed, effect, inject, model } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { Button, Drawer } from '../../base-components';
import { AppSettingsService } from '../../services/app-settings.service';
import { AppNotification, NotificationService } from '../../services/notification.service';
import { timeFormatter } from '../../utils/time-utils';

/**
 * The notification center: a drawer listing what NotificationService holds. Clicking a notification whose action is
 * registered closes the drawer and runs it.
 *   <hl-notification-center [(open)]="notificationsOpen" />
 */
@Component({
  selector: 'hl-notification-center',
  imports: [Button, Drawer, NgTemplateOutlet],
  templateUrl: './notification-center.html',
  styleUrl: './notification-center.scss',
})
export class NotificationCenter {
  open = model(false);

  protected readonly notifications = inject(NotificationService);
  private readonly settings = inject(AppSettingsService);
  private readonly formatter = computed(() =>
    timeFormatter(this.settings.effectiveTimeZone(), this.settings.timeFormat()),
  );

  constructor() {
    // Anything that arrives while the drawer is open counts as seen too
    effect(() => {
      if (this.open() && this.notifications.items()) this.notifications.markSeen();
    });
  }

  protected timeOf(n: AppNotification) {
    return this.formatter().format(n.created);
  }

  protected run(n: AppNotification) {
    this.open.set(false);
    this.notifications.run(n);
  }
}
