import { Component, computed, inject, signal } from '@angular/core';
import { Button, Chip, Drawer, TextInput } from '../../base-components';
import { KitchenTimer } from '../../models';
import { MAX_TIMERS, NAME_MAX, SNOOZE_MS, TimerService } from '../../services/timer.service';
import { formatDuration, formatRemaining } from '../../utils/timer';

const MAX_DURATION_MS = 24 * 3_600_000;

/** Buttons that add to the time being set, like a microwave: tap "+5 min" twice for ten minutes. */
const STEPS_MS = [30_000, 60_000, 5 * 60_000, 10 * 60_000, 30 * 60_000, 3_600_000];

/**
 * The timer drawer: makes a named timer and lists the ones there are, to pause, add a minute to, start over or
 * remove. Opened from the header (<hl-timer-chips>); sits once in the app shell.
 *   <hl-timer-panel />
 */
@Component({
  selector: 'hl-timer-panel',
  imports: [Button, Chip, Drawer, TextInput],
  templateUrl: './timer-panel.html',
  styleUrl: './timer-panel.scss',
})
export class TimerPanel {
  protected readonly service = inject(TimerService);
  protected readonly nameMax = NAME_MAX;
  protected readonly steps = STEPS_MS.map((ms) => ({ ms, label: `+${formatDuration(ms)}` }));

  protected readonly name = signal('');
  protected readonly durationMs = signal(0);
  protected readonly full = computed(() => this.service.timers().length >= MAX_TIMERS);
  protected readonly canStart = computed(() => this.durationMs() >= 1000 && !this.full());

  protected clock(ms: number) {
    return formatRemaining(ms);
  }

  protected addStep(ms: number) {
    this.durationMs.update((d) => Math.min(MAX_DURATION_MS, d + ms));
  }

  protected clear() {
    this.durationMs.set(0);
  }

  protected start(event?: Event) {
    event?.preventDefault();
    if (!this.canStart()) return;
    this.service.add(this.name(), this.durationMs());
    this.name.set('');
    this.durationMs.set(0);
  }

  /** How far through it is, 0–1, for its progress bar. */
  protected progress(t: KitchenTimer) {
    return t.durationMs ? 1 - this.service.remaining(t) / t.durationMs : 1;
  }

  protected addMinute(t: KitchenTimer) {
    this.service.addTime(t.id, SNOOZE_MS);
  }
}
