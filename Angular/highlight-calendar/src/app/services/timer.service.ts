import { computed, DestroyRef, effect, inject, Injectable, signal } from '@angular/core';
import { KitchenTimer } from '../models';

const STORAGE_KEY = 'hl-timers';
const TICK_MS = 1000;
export const MAX_TIMERS = 12; // more than fits in the header; a kitchen never needs this many
export const NAME_MAX = 30;
export const SNOOZE_MS = 60_000;

/**
 * Named countdown timers ("Pasta", "Bath time"), shown in the header bar while they count down, with an alarm
 * (<hl-timer-alarm>) on any screen when one reaches zero. Any number can run at once.
 *
 * They are kept on this device (localStorage), so they survive a reload and stay in step across tabs; a timer
 * that ran out while the page was closed rings as soon as it opens again.
 */
@Injectable({ providedIn: 'root' })
export class TimerService {
  private readonly list = signal<KitchenTimer[]>(this.read());
  /** Every timer, in the order they were made. */
  readonly timers = this.list.asReadonly();
  /** Ticks every second while a timer is running, so the countdowns redraw. */
  readonly now = signal(Date.now());
  /** The timers that have reached zero and are waiting to be dismissed. */
  readonly ringing = computed(() => this.list().filter((t) => t.ringing));
  /** The timer drawer (<hl-timer-panel>), opened from the header. */
  readonly panelOpen = signal(false);

  private readonly anyRunning = computed(() => this.list().some((t) => t.endsAt !== null));

  constructor() {
    // Only ticks while something is counting down
    effect((onCleanup) => {
      if (!this.anyRunning()) return;
      this.tick();
      const timer = setInterval(() => this.tick(), TICK_MS);
      onCleanup(() => clearInterval(timer));
    });

    // Another tab changed them
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) this.list.set(this.read());
    };
    window.addEventListener('storage', onStorage);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('storage', onStorage));
  }

  /** How long this timer has left, in ms. */
  remaining(timer: KitchenTimer, now = this.now()): number {
    if (timer.ringing) return 0;
    return timer.endsAt === null ? timer.remainingMs : Math.max(0, timer.endsAt - now);
  }

  /** Starts a new timer straight away. A blank name becomes "Timer", "Timer 2", … */
  add(name: string, durationMs: number): KitchenTimer | null {
    if (durationMs < 1000 || this.list().length >= MAX_TIMERS) return null;
    const now = Date.now();
    const timer: KitchenTimer = {
      id: `${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      name: name.trim().slice(0, NAME_MAX) || this.defaultName(),
      durationMs,
      endsAt: now + durationMs,
      remainingMs: durationMs,
      ringing: false,
    };
    this.now.set(now);
    this.save([...this.list(), timer]);
    return timer;
  }

  pause(id: string) {
    const now = Date.now();
    this.update(id, (t) => (t.endsAt === null ? t : { ...t, endsAt: null, remainingMs: Math.max(0, t.endsAt - now) }));
  }

  resume(id: string) {
    const now = Date.now();
    this.now.set(now);
    this.update(id, (t) => (t.endsAt !== null || t.ringing ? t : { ...t, endsAt: now + t.remainingMs }));
  }

  /** Adds time to a timer; on a ringing one it silences it and starts it again with that much left. */
  addTime(id: string, ms: number) {
    const now = Date.now();
    this.now.set(now);
    this.update(id, (t) => {
      if (t.ringing) return { ...t, ringing: false, endsAt: now + ms, remainingMs: ms };
      if (t.endsAt !== null) return { ...t, endsAt: t.endsAt + ms };
      return { ...t, remainingMs: t.remainingMs + ms };
    });
  }

  /** Starts it over from its full length. */
  restart(id: string) {
    const now = Date.now();
    this.now.set(now);
    this.update(id, (t) => ({ ...t, ringing: false, endsAt: now + t.durationMs, remainingMs: t.durationMs }));
  }

  /** Takes a timer away, ringing or not. */
  remove(id: string) {
    this.save(this.list().filter((t) => t.id !== id));
  }

  /** Silences and removes every ringing timer. */
  dismissAll() {
    this.save(this.list().filter((t) => !t.ringing));
  }

  /** Moves the clock on and sets off any timer that has reached zero. Public so tests can run it without waiting. */
  tick(now = Date.now()) {
    this.now.set(now);
    const list = this.list();
    if (!list.some((t) => t.endsAt !== null && t.endsAt <= now)) return;
    this.save(
      list.map((t) =>
        t.endsAt !== null && t.endsAt <= now ? { ...t, endsAt: null, remainingMs: 0, ringing: true } : t,
      ),
    );
  }

  private defaultName(): string {
    const names = new Set(this.list().map((t) => t.name));
    if (!names.has('Timer')) return 'Timer';
    let n = 2;
    while (names.has(`Timer ${n}`)) n++;
    return `Timer ${n}`;
  }

  private update(id: string, change: (t: KitchenTimer) => KitchenTimer) {
    this.save(this.list().map((t) => (t.id === id ? change(t) : t)));
  }

  private save(list: KitchenTimer[]) {
    this.list.set(list);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    } catch {
      /* private mode or full: they still work until a reload */
    }
  }

  private read(): KitchenTimer[] {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
      return Array.isArray(saved) ? saved.filter(isTimer) : [];
    } catch {
      return [];
    }
  }
}

function isTimer(t: unknown): t is KitchenTimer {
  const x = t as KitchenTimer;
  return (
    !!x &&
    typeof x.id === 'string' &&
    typeof x.name === 'string' &&
    typeof x.durationMs === 'number' &&
    (x.endsAt === null || typeof x.endsAt === 'number') &&
    typeof x.remainingMs === 'number' &&
    typeof x.ringing === 'boolean'
  );
}
