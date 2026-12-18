import { Component, computed, effect, inject, signal } from '@angular/core';
import { Chip } from '../../base-components/chip/chip';
import { AppSettingsService } from '../../services/app-settings.service';
import { CountdownService } from '../../services/countdown.service';
import { CountdownItem, countdownItems, remainingText } from '../../utils/countdown';

/**
 * The countdown in the header: counts down to events that have a countdown and cycles through them when there are
 * several. An event drops out of the header as soon as it ends. (The "Today is the day!" pop-up is CountdownService's.)
 *   <hl-countdown />
 */
@Component({
  selector: 'hl-countdown',
  imports: [Chip],
  templateUrl: './countdown.html',
  styleUrl: './countdown.scss',
  host: { '[class.countdown--active]': '!!current()' },
})
export class Countdown {
  private readonly service = inject(CountdownService);
  /** Seconds each countdown stays when there are several; 0 = show only the next event up. */
  private readonly cycleSeconds = inject(AppSettingsService).countdownCycleSeconds;

  private readonly now = signal(new Date());
  private readonly items = computed(() => countdownItems(this.service.events(), this.now()));
  // items() is a new array every second, so the effects below depend on this number instead: a number is only
  // "changed" when it really is, and an effect that read the array would restart its timer every second.
  private readonly count = computed(() => this.items().length);

  private readonly position = signal(0);
  protected readonly current = computed<CountdownItem | null>(() => {
    const items = this.items();
    if (!items.length) return null;
    // Items are sorted soonest first, so index 0 is the next event up
    return items[this.cycleSeconds() ? this.position() % items.length : 0];
  });
  protected readonly text = computed(() => {
    const item = this.current();
    return item ? remainingText(item, this.now()) : '';
  });
  /** One dot per countdown, shown when there is more than one and the header is cycling through them. */
  protected readonly dots = computed(() =>
    this.cycleSeconds() && this.count() > 1 ? this.items().map((i) => i.key) : [],
  );

  constructor() {
    // Tick every second, but only while there is something to count down to
    effect((onCleanup) => {
      if (!this.count()) return;
      const timer = setInterval(() => this.now.set(new Date()), 1000);
      onCleanup(() => clearInterval(timer));
    });

    effect((onCleanup) => {
      const seconds = this.cycleSeconds();
      if (this.count() < 2 || !seconds) return;
      const timer = setInterval(() => this.position.update((p) => p + 1), seconds * 1000);
      onCleanup(() => clearInterval(timer));
    });
  }
}
