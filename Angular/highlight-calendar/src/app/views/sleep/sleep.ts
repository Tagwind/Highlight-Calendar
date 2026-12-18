import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { AppSettingsService } from '../../services/app-settings.service';
import { SlideshowService } from '../../services/slideshow.service';
import { timeFormatter } from '../../utils/time-utils';

type Status = 'loading' | 'playing' | 'no-folder' | 'empty' | 'error';

interface Slide {
  id: number;
  url: string;
}

/** Photos in a row that won't load before the screen says something is wrong (the share has likely gone away). */
const MAX_FAILURES = 20;
/** How long to wait before trying the folder again after it couldn't be read. */
const RETRY_MS = 60_000;

/**
 * The sleep screen: a full-screen slideshow of the photo folder chosen in Settings, with the time. Touching the
 * screen (or pressing a key) goes back to the page it was opened from.
 */
@Component({
  selector: 'hl-sleep',
  templateUrl: './sleep.html',
  styleUrl: './sleep.scss',
  host: {
    '(click)': 'wake()',
    '(document:keydown)': 'wake()',
  },
})
export class Sleep {
  private readonly slideshow = inject(SlideshowService);
  private readonly settings = inject(AppSettingsService);
  private readonly router = inject(Router);

  protected readonly status = signal<Status>('loading');
  protected readonly error = signal('');
  /** The photo on screen, over the one it is fading in from. */
  protected readonly slides = signal<Slide[]>([]);

  /** Where to go on waking: the page Sleep was opened from, or Home when it was opened directly. */
  private readonly returnUrl = (() => {
    const previous = this.router.currentNavigation()?.previousNavigation?.finalUrl;
    return previous ? this.router.serializeUrl(previous) : '/home';
  })();

  private queue: string[] = [];
  private seconds = 10;
  private nextId = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private destroyed = false;
  private abort = new AbortController();

  private readonly now = signal(new Date());
  protected readonly time = computed(() =>
    timeFormatter(this.settings.effectiveTimeZone(), this.settings.timeFormat()).format(this.now()),
  );
  protected readonly date = computed(() =>
    new Intl.DateTimeFormat(undefined, {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      timeZone: this.settings.effectiveTimeZone(),
    }).format(this.now()),
  );

  constructor() {
    let clock: ReturnType<typeof setTimeout>;
    const tick = () => {
      this.now.set(new Date());
      // Wake up just after the minute changes, so the clock is never a minute behind
      clock = setTimeout(tick, 60_000 - (Date.now() % 60_000) + 50);
    };
    tick();

    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      clearTimeout(clock);
      clearTimeout(this.timer);
      this.abort.abort();
    });

    void this.start();
  }

  protected wake() {
    void this.router.navigateByUrl(this.returnUrl);
  }

  protected openSettings(event: Event) {
    event.stopPropagation(); // not a wake-up
    void this.router.navigateByUrl('/settings');
  }

  private async start() {
    clearTimeout(this.timer);
    try {
      const batch = await this.slideshow.getPhotos(false, this.abort.signal);
      if (this.destroyed) return;
      this.seconds = batch.seconds;
      if (!batch.folder) return this.status.set('no-folder');
      if (batch.count === 0) return this.status.set('empty');
      this.queue = batch.photos;
      await this.showNext();
    } catch (err) {
      this.fail(err instanceof Error ? err.message : "Couldn't load the photos");
    }
  }

  /** Loads the next photo out of sight, then fades it in and waits its turn before the one after. */
  private async showNext() {
    for (let failures = 0; failures < MAX_FAILURES && !this.destroyed; failures++) {
      if (this.queue.length === 0) {
        // Out of photos: a new random pick from the folder
        const batch = await this.slideshow.getPhotos(false, this.abort.signal);
        if (this.destroyed) return;
        this.seconds = batch.seconds;
        this.queue = batch.photos;
        if (this.queue.length === 0) return this.status.set(batch.folder ? 'empty' : 'no-folder');
      }

      const url = this.slideshow.photoUrl(this.queue.shift()!);
      if (!(await this.preload(url))) continue; // unreadable or not really an image: skip it
      if (this.destroyed) return;

      this.slides.update((shown) => [...shown.slice(-1), { id: this.nextId++, url }]);
      this.status.set('playing');
      this.timer = setTimeout(() => void this.showNext().catch((e) => this.fail(String(e))), this.seconds * 1000);
      return;
    }
    if (!this.destroyed) this.fail("The photos couldn't be loaded. Is the photo folder's share still connected?");
  }

  private async preload(url: string): Promise<boolean> {
    const img = new Image();
    img.src = url;
    try {
      await img.decode();
      return true;
    } catch {
      return false;
    }
  }

  /** Shows the problem (over the last photo, if there is one) and tries again in a minute. */
  private fail(message: string) {
    if (this.destroyed) return;
    this.error.set(message);
    this.status.set('error');
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.start(), RETRY_MS);
  }
}
