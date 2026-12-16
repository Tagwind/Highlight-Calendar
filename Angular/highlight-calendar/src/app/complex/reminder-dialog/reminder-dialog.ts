import { Component, computed, inject } from '@angular/core';
import { Button, Dialog } from '../../base-components';
import { AppSettingsService } from '../../services/app-settings.service';
import { ReminderService, SNOOZE_MINUTES } from '../../services/reminder.service';
import { ReminderItem, relativeStart } from '../../utils/reminders';
import { timeFormatter } from '../../utils/time-utils';
import { sameDay } from '../../utils/date-utils';

/**
 * The dialog that shows event reminders as they go off. It sits at the app level so it shows on any screen. It
 * stays until each reminder is dismissed or snoozed (closing it dismisses them all), or its event ends.
 *   <hl-reminder-dialog />
 */
@Component({
  selector: 'hl-reminder-dialog',
  imports: [Button, Dialog],
  templateUrl: './reminder-dialog.html',
  styleUrl: './reminder-dialog.scss',
})
export class ReminderDialog {
  protected readonly service = inject(ReminderService);
  private readonly settings = inject(AppSettingsService);
  protected readonly snoozeLabel = `Snooze ${SNOOZE_MINUTES} min`;
  private readonly clock = computed(() => timeFormatter(this.settings.effectiveTimeZone(), this.settings.timeFormat()));

  /** "Today at 3:00 PM · in 15 minutes", "Tomorrow · All day", ... */
  protected whenOf(item: ReminderItem): string {
    const now = this.service.now();
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const day = sameDay(item.start, now)
      ? 'Today'
      : sameDay(item.start, tomorrow)
        ? 'Tomorrow'
        : item.start.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
    if (item.allDay) return `${day} · All day`;
    const time = this.clock().format(item.start);
    return `${day} at ${time} · ${relativeStart(item.start, now)}`;
  }
}
