import { Component, computed, effect, inject, untracked } from '@angular/core';
import { Button, Confetti, Dialog } from '../../base-components';
import { SNOOZE_MS, TimerService } from '../../services/timer.service';
import { playChime } from '../../utils/timer';

const CHIME_EVERY_MS = 2500;
const CHIME_FOR_MS = 60_000; // then it rings on silently until dismissed, so a forgotten timer isn't a minute of noise

/**
 * The alarm when timers reach zero: a ringing, wobbling alarm clock, confetti and a chime, on any screen (even the
 * sleep screen). Each timer can get another minute or be marked done. Closing it marks them all done.
 * Sits once in the app shell.
 *   <hl-timer-alarm />
 */
@Component({
  selector: 'hl-timer-alarm',
  imports: [Button, Confetti, Dialog],
  templateUrl: './timer-alarm.html',
  styleUrl: './timer-alarm.scss',
})
export class TimerAlarm {
  protected readonly service = inject(TimerService);
  protected readonly open = computed(() => this.service.ringing().length > 0);
  protected readonly emojis = ['⏰', '🔔', '✨', '🎉'];
  /** "Time's up!" a letter at a time, so each one can bounce on its own beat. */
  protected readonly letters = [..."Time's up!"].map((ch) => (ch === ' ' ? '\u00a0' : ch));
  protected readonly snoozeLabel = '+1 min';

  constructor() {
    // Chimes while it is open, for the first minute
    effect((onCleanup) => {
      if (!this.open()) return;
      untracked(playChime);
      const started = Date.now();
      const timer = setInterval(() => {
        if (Date.now() - started > CHIME_FOR_MS) clearInterval(timer);
        else playChime();
      }, CHIME_EVERY_MS);
      onCleanup(() => clearInterval(timer));
    });
  }

  protected snooze(id: string) {
    this.service.addTime(id, SNOOZE_MS);
  }

  /** Escape or a tap on the backdrop: done with all of them. */
  protected onClosed() {
    this.service.dismissAll();
  }
}
