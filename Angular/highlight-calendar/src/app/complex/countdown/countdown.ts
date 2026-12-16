import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { Button, Confetti, Dialog } from '../../base-components';
import { AppSettingsService } from '../../services/app-settings.service';
import { CountdownService } from '../../services/countdown.service';
import { CountdownItem, countdownItems, remainingText } from '../../utils/countdown';
import { sameDay } from '../../utils/date-utils';

const POPUP_MS = 30_000; // the popup closes itself, so a wall-mounted display isn't left covered
const SEEN_KEY = 'hl-countdown-seen';

/**
 * The countdown in the header: counts down to events that have a countdown and cycles through them when there are
 * several. When the day of an event arrives it shows a pop-up (once per event), and an event drops out of the header
 * as soon as it ends.
 *   <hl-countdown />
 */
@Component({
  selector: 'hl-countdown',
  imports: [Button, Confetti, Dialog],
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

  protected readonly popupOpen = signal(false);
  protected readonly popupItems = signal<CountdownItem[]>([]);
  /** Thrown along with the confetti in the pop-up */
  protected readonly popupEmojis = ['🎈', '✨', '🥳'];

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

    // The day of an event: say so, once. Checked on every tick, so it also fires when midnight passes.
    effect(() => {
      const now = this.now();
      const items = this.items();
      untracked(() => {
        if (this.popupOpen()) return;
        const seen = this.readSeen();
        const today = items.filter((i) => sameDay(i.start, now) && !seen[i.key]);
        if (!today.length) return;
        today.forEach((i) => (seen[i.key] = now.toDateString()));
        this.writeSeen(seen, now);
        this.popupItems.set(today);
        this.popupOpen.set(true);
      });
    });

    effect((onCleanup) => {
      if (!this.popupOpen()) return;
      const timer = setTimeout(() => this.popupOpen.set(false), POPUP_MS);
      onCleanup(() => clearTimeout(timer));
    });
  }

  protected timeOf(item: CountdownItem): string {
    return item.allDay ? 'All day' : item.start.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }

  private readSeen(): Record<string, string> {
    try {
      return JSON.parse(localStorage.getItem(SEEN_KEY) ?? '{}');
    } catch {
      return {}; // storage blocked or damaged: at worst the pop-up shows again
    }
  }

  /** Remembers which events were announced, dropping the ones announced more than a week ago. */
  private writeSeen(seen: Record<string, string>, now: Date) {
    const weekAgo = now.getTime() - 7 * 86_400_000;
    const kept = Object.fromEntries(Object.entries(seen).filter(([, day]) => new Date(day).getTime() > weekAgo));
    try {
      localStorage.setItem(SEEN_KEY, JSON.stringify(kept));
    } catch {
      /* private mode or full: not worth failing over */
    }
  }
}
