import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { Button, Dialog } from '../../base-components';
import { CountdownService } from '../../services/countdown.service';
import { CountdownItem, countdownItems, remainingText } from '../../utils/countdown';
import { sameDay } from '../../utils/date-utils';

const CYCLE_MS = 6000; // how long each countdown stays when there are several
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
  imports: [Button, Dialog],
  templateUrl: './countdown.html',
  styleUrl: './countdown.scss',
})
export class Countdown {
  private readonly service = inject(CountdownService);

  private readonly now = signal(new Date());
  private readonly items = computed(() => countdownItems(this.service.events(), this.now()));
  private readonly count = computed(() => this.items().length);

  private readonly position = signal(0);
  protected readonly current = computed<CountdownItem | null>(() => {
    const items = this.items();
    return items.length ? items[this.position() % items.length] : null;
  });
  protected readonly text = computed(() => {
    const item = this.current();
    return item ? remainingText(item, this.now()) : '';
  });
  /** One dot per countdown, shown when there is more than one. */
  protected readonly dots = computed(() => (this.items().length > 1 ? this.items().map((i) => i.key) : []));

  protected readonly popupOpen = signal(false);
  protected readonly popupItems = signal<CountdownItem[]>([]);
  protected readonly confetti = Array.from({ length: 14 }, (_, i) => i);

  constructor() {
    // Tick every second, but only while there is something to count down to
    effect((onCleanup) => {
      if (!this.count()) return; // was this.items().length
      const timer = setInterval(() => this.now.set(new Date()), 1000);
      onCleanup(() => clearInterval(timer));
    });

    effect((onCleanup) => {
      if (this.count() < 2) return; // was this.items().length < 2
      const timer = setInterval(() => this.position.update((p) => p + 1), CYCLE_MS);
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
