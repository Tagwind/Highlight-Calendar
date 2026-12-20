import { inject, Injectable } from '@angular/core';
import { Router } from '@angular/router';
import { isPhoneSized } from '../device';
import { AppSettingsService } from './app-settings.service';

/** How often the calendar checks how long it has been left alone. */
const CHECK_MS = 15_000;

/**
 * Puts the calendar to sleep (the photo slideshow) once nobody has touched it for the time chosen in Settings
 * (Auto sleep). Tapping the sleep screen wakes it back to the page it was on. Phones (the companion app) never sleep.
 */
@Injectable({ providedIn: 'root' })
export class AutoSleepService {
  private readonly settings = inject(AppSettingsService);
  private readonly router = inject(Router);

  /** When the screen was last touched; starts at load, so a calendar that is just switched on gets the full wait. */
  private lastActivity = Date.now();
  private started = false;

  start() {
    if (this.started) return;
    this.started = true;
    const touched = () => (this.lastActivity = Date.now());
    for (const event of ['pointerdown', 'keydown', 'wheel', 'touchstart']) {
      document.addEventListener(event, touched, { capture: true, passive: true });
    }
    setInterval(() => this.check(), CHECK_MS);
  }

  /** Falls asleep if it has been left alone long enough. Public so tests can run it without waiting. */
  check(now = new Date()) {
    const minutes = this.settings.sleepAfterMinutes();
    if (!minutes) return;
    const url = this.router.url;
    if (url.startsWith('/sleep') || url.startsWith('/companion') || isPhoneSized()) return;
    if (now.getTime() - this.lastActivity >= minutes * 60_000) {
      // The sleep screen goes back to the page it was opened from when tapped
      void this.router.navigateByUrl('/sleep');
    }
  }
}
