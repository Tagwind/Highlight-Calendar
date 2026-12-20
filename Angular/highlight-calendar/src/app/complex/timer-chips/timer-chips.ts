import { Component, computed, inject } from '@angular/core';
import { Chip } from '../../base-components';
import { KitchenTimer } from '../../models';
import { TimerService } from '../../services/timer.service';
import { formatRemaining } from '../../utils/timer';

const MAX_SHOWN = 3; // the rest are counted in a "+2" chip, so the header never overflows
const HURRY_MS = 10_000; // the last seconds pulse

/**
 * The timers in the header bar: a chip counting down for each one, soonest first, and a button to make one. Any of
 * them opens the timer drawer (<hl-timer-panel>).
 *   <hl-timer-chips />
 */
@Component({
  selector: 'hl-timer-chips',
  imports: [Chip],
  templateUrl: './timer-chips.html',
  styleUrl: './timer-chips.scss',
})
export class TimerChips {
  protected readonly service = inject(TimerService);

  /** Counting or paused, soonest to go off first; ringing ones are in the alarm instead. */
  private readonly active = computed(() => {
    const now = this.service.now();
    return this.service
      .timers()
      .filter((t) => !t.ringing)
      .map((t) => ({ timer: t, left: this.service.remaining(t, now) }))
      .sort((a, b) => Number(a.timer.endsAt === null) - Number(b.timer.endsAt === null) || a.left - b.left);
  });
  protected readonly shown = computed(() => this.active().slice(0, MAX_SHOWN));
  protected readonly more = computed(() => Math.max(0, this.active().length - MAX_SHOWN));

  protected clock(left: number) {
    return formatRemaining(left);
  }

  protected hurry(timer: KitchenTimer, left: number) {
    return timer.endsAt !== null && left <= HURRY_MS;
  }

  protected open() {
    this.service.panelOpen.set(true);
  }
}
