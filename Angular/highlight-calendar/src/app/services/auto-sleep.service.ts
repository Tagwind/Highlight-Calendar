import { inject, Injectable } from '@angular/core';
import { Router } from '@angular/router';
import { isPhoneSized } from '../device';
import { inTimeWindow, minutesNowIn } from '../utils/time-utils';
import { AppSettingsService } from './app-settings.service';

/** How often the time is checked against the sleep window. */
const CHECK_MS = 15_000;
/** Woken up during the sleep window, the calendar goes back to sleep after this long untouched. */
export const IDLE_BEFORE_SLEEP_MS = 2 * 60_000;

/**
 * Puts the calendar to sleep (the photo slideshow) during the sleep window chosen in Settings, and wakes it when
 * the window ends. Someone can wake it during the window to use it; it falls asleep again once left alone for
 * IDLE_BEFORE_SLEEP_MS. Phones (the companion app) never sleep.
 */
@Injectable({ providedIn: 'root' })
export class AutoSleepService {
  private readonly settings = inject(AppSettingsService);
  private readonly router = inject(Router);

  /** When the screen was last touched; 0 until it is, so opening the app during the window sleeps right away. */
  private lastActivity = 0;
  private wasInWindow = false;
  /** The page the calendar was on when it fell asleep by itself, to go back to on waking. */
  private sleptFrom: string | null = null;
  private started = false;

  start() {
    if (this.started) return;
    this.started = true;
    const touched = () => (this.lastActivity = Date.now());
    for (const event of ['pointerdown', 'keydown', 'wheel', 'touchstart']) {
      document.addEventListener(event, touched, { capture: true, passive: true });
    }
    setInterval(() => this.check(), CHECK_MS);
    this.check();
  }

  /** Sleeps or wakes as the window says. Public so tests can run it without waiting. */
  check(now = new Date()) {
    const inWindow = inTimeWindow(
      minutesNowIn(this.settings.effectiveTimeZone(), now),
      this.settings.sleepStart(),
      this.settings.sleepEnd(),
    );
    const url = this.router.url;
    const asleep = url.startsWith('/sleep');

    if (inWindow) {
      const idle = now.getTime() - this.lastActivity >= IDLE_BEFORE_SLEEP_MS;
      if (!asleep && idle && !isPhoneSized() && !url.startsWith('/companion')) {
        this.sleptFrom = url;
        void this.router.navigateByUrl('/sleep');
      }
    } else if (this.wasInWindow && asleep) {
      // Morning: back to where it was
      void this.router.navigateByUrl(this.sleptFrom ?? '/home');
      this.sleptFrom = null;
    }
    this.wasInWindow = inWindow;
  }
}
