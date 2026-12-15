import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { Button, Dialog } from '../../base-components';
import { AppSettingsService } from '../../services/app-settings.service';
import { CountdownService } from '../../services/countdown.service';
import { CountdownItem, countdownItems, remainingText } from '../../utils/countdown';
import { sameDay } from '../../utils/date-utils';

const POPUP_MS = 30_000; // the popup closes itself, so a wall-mounted display isn't left covered
const SEEN_KEY = 'hl-countdown-seen';

/** A few theme colors, so the confetti follows the theme */
const CONFETTI_COLORS = [
  'var(--accent)',
  'var(--danger)',
  'var(--text-secondary)',
  'color-mix(in srgb, var(--accent) 55%, white)',
];

/** One piece of confetti. Distances are in rem; the stylesheet turns them into a throw. */
export interface ConfettiPiece {
  ox: string; // where along the bottom edge it is thrown from
  dx: number; // how far it drifts sideways (toward the middle)
  up: number; // how high it goes (negative = up)
  down: number; // where it ends up relative to where it started
  spin: number; // degrees turned by the time it lands
  delay: number; // seconds before the first throw
  w: number; // px
  h: number; // px
  round: boolean;
  color: string;
}

const rand = (min: number, max: number) => min + Math.random() * (max - min);

/** Confetti thrown from both bottom corners, each piece with its own strength, angle, spin and look. */
function throwConfetti(count = 32): ConfettiPiece[] {
  return Array.from({ length: count }, (_, i) => {
    const fromLeft = i % 2 === 0;
    const size = rand(6, 11);
    return {
      ox: fromLeft ? '6%' : '94%',
      dx: (fromLeft ? 1 : -1) * rand(2, 15),
      up: -rand(9, 20),
      down: rand(2, 4),
      spin: (Math.random() < 0.5 ? -1 : 1) * rand(360, 1080),
      delay: rand(0, 0.35),
      w: size,
      h: Math.random() < 0.3 ? size : size * rand(1.3, 2),
      round: Math.random() < 0.25,
      color: CONFETTI_COLORS[Math.floor(Math.random() * CONFETTI_COLORS.length)],
    };
  });
}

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
  protected readonly confetti = signal<ConfettiPiece[]>([]);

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
        this.confetti.set(throwConfetti()); // a different throw each time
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
