import { booleanAttribute, Component, computed, input, model } from '@angular/core';

/**
 * Time of day as "HH:mm" (24-hour), or '' when empty. Wraps the native time input, so touch screens get
 * the system time picker. <hl-time-picker ariaLabel="Start time" [(value)]="time" />
 */
@Component({
  selector: 'hl-time-picker',
  templateUrl: './time-picker.html',
  styleUrl: './time-picker.scss',
})
export class TimePicker {
  value = model('');
  /** Minutes between the steps of the up/down arrows. */
  stepMinute = input(5);
  disabled = input(false, { transform: booleanAttribute });
  invalid = input(false, { transform: booleanAttribute });
  ariaLabel = input<string | null>(null);

  protected readonly stepSeconds = computed(() => Math.max(1, this.stepMinute()) * 60);
}
