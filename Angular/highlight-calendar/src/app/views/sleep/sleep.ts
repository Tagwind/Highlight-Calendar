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
/** How far a finger (or mouse) has to move sideways to count as a swipe rather than a tap, in pixels. */
const SWIPE_PX = 60;
/** Movement up to this is still a tap. */
const TAP_SLOP_PX = 15;
/** How long the back and next buttons stay after the mouse stops moving. */
const CONTROLS_MS = 3000;
/** How many photos already shown can be gone back to. */
const HISTORY_MAX = 100;
/** Keys that skip to the next photo or go back one; any other key wakes the calendar. */
const NEXT_KEYS = new Set(['ArrowRight', ' ', 'PageDown', 'MediaTrackNext']);
const BACK_KEYS = new Set(['ArrowLeft', 'PageUp', 'MediaTrackPrevious']);

/**
 * The sleep screen: a full-screen slideshow of the photo folder chosen in Settings, with the time. A tap (or a key)
 * goes back to the page it was opened from. Swiping left, the right arrow key or the next button (shown when a mouse
 * moves) skips to the next photo; swiping right, the left arrow key or the back button goes back to the one before.
 */
@Component({
  selector: 'hl-sleep',
  templateUrl: './sleep.html',
  styleUrl: './sleep.scss',
  host: {
    '(pointerdown)': 'onPointerDown($event)',
    '(pointerup)': 'onPointerUp($event)',
    '(click)': 'onClick($event)',
    '(pointermove)': 'onPointerMove($event)',
    '(document:keydown)': 'onKey($event)',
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
  /** The back and next buttons show while a mouse is moving. */
  protected readonly controlsVisible = signal(false);
  /** There is a photo before this one to go back to. */
  protected readonly canGoBack = signal(false);

  /** Where to go on waking: the page Sleep was opened from, or Home when it was opened directly. */
  private readonly returnUrl = (() => {
    const previous = this.router.currentNavigation()?.previousNavigation?.finalUrl;
    return previous ? this.router.serializeUrl(previous) : '/home';
  })();

  /** The photo to start on (its path in the folder): the one tapped in Home's photo frame, if that opened Sleep. */
  private startPhoto: string | null = (() => {
    const photo = this.router.currentNavigation()?.extras.state?.['photo'];
    return typeof photo === 'string' ? photo : null;
  })();

  private queue: string[] = [];
  private seconds = 10;
  private nextId = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private destroyed = false;
  private abort = new AbortController();
  /** A photo is being loaded: skipping again waits for it. */
  private loading = false;
  private pressedAt: { x: number; y: number } | null = null;
  /** The last press moved too far to be a tap (a swipe), so the click that follows it doesn't wake. */
  private moved = false;
  private controlsTimer: ReturnType<typeof setTimeout> | undefined;
  /** The photos shown so far (the last HISTORY_MAX), and which of them is on screen. */
  private history: string[] = [];
  private position = -1;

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
      clearTimeout(this.controlsTimer);
      this.abort.abort();
    });

    void this.start();
  }

  protected wake() {
    void this.router.navigateByUrl(this.returnUrl);
  }

  /** Skips to the next photo now, and the countdown to the one after starts over. */
  protected next() {
    if (this.status() !== 'playing' || this.loading) return;
    clearTimeout(this.timer);
    void this.showNext().catch((e) => this.fail(String(e)));
  }

  /** Goes back to the photo before; the slideshow carries on forward from there. */
  protected back() {
    if (this.status() !== 'playing' || this.loading || this.position <= 0) return;
    clearTimeout(this.timer);
    void this.run(() => this.loadPrevious()).catch((e) => this.fail(String(e)));
  }

  protected onNextButton(event: Event) {
    event.stopPropagation(); // not a wake-up
    this.next();
    this.showControls();
  }

  protected onBackButton(event: Event) {
    event.stopPropagation(); // not a wake-up
    this.back();
    this.showControls();
  }

  protected onPointerDown(event: PointerEvent) {
    this.pressedAt = { x: event.clientX, y: event.clientY };
  }

  /** A swipe left skips to the next photo, a swipe right goes back one; up or down does nothing. */
  protected onPointerUp(event: PointerEvent) {
    const start = this.pressedAt;
    this.pressedAt = null;
    if (!start) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    this.moved = Math.abs(dx) > TAP_SLOP_PX || Math.abs(dy) > TAP_SLOP_PX;
    if (Math.abs(dx) >= SWIPE_PX && Math.abs(dx) > Math.abs(dy) * 1.5) {
      if (dx < 0) this.next();
      else this.back();
    }
  }

  /** A tap wakes. Buttons handle their own clicks. */
  protected onClick(event: MouseEvent) {
    const swiped = this.moved;
    this.moved = false;
    if (swiped || (event.target as Element | null)?.closest('button')) return;
    this.wake();
  }

  protected onPointerMove(event: PointerEvent) {
    if (event.pointerType === 'mouse' && !this.pressedAt) this.showControls();
  }

  protected onKey(event: KeyboardEvent) {
    if (NEXT_KEYS.has(event.key)) {
      event.preventDefault(); // space would otherwise press a focused button
      this.next();
    } else if (BACK_KEYS.has(event.key)) {
      event.preventDefault();
      this.back();
    } else {
      this.wake();
    }
  }

  private showControls() {
    this.controlsVisible.set(true);
    clearTimeout(this.controlsTimer);
    this.controlsTimer = setTimeout(() => this.controlsVisible.set(false), CONTROLS_MS);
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
      if (this.startPhoto) {
        // Carries on from the photo that was showing on Home, once
        this.queue = [this.startPhoto, ...this.queue.filter((p) => p !== this.startPhoto)];
        this.startPhoto = null;
      }
      await this.showNext();
    } catch (err) {
      this.fail(err instanceof Error ? err.message : "Couldn't load the photos");
    }
  }

  /** Loads the next photo out of sight, then fades it in and waits its turn before the one after. */
  private showNext() {
    return this.run(() => this.loadNext());
  }

  /** Runs a step, marking the screen busy so presses during it are ignored. */
  private async run(step: () => Promise<void>) {
    this.loading = true;
    try {
      await step();
    } finally {
      this.loading = false;
    }
  }

  private async loadNext() {
    // After going back, forward replays the photos already seen before new ones come
    while (this.position < this.history.length - 1 && !this.destroyed) {
      const url = this.history[this.position + 1];
      if (await this.preload(url)) return this.show(this.position + 1);
      this.history.splice(this.position + 1, 1); // gone from the share since: forget it
    }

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

      this.history.push(url);
      if (this.history.length > HISTORY_MAX) this.history.shift();
      return this.show(this.history.length - 1);
    }
    if (!this.destroyed) this.fail("The photos couldn't be loaded. Is the photo folder's share still connected?");
  }

  private async loadPrevious() {
    while (this.position > 0 && !this.destroyed) {
      const url = this.history[this.position - 1];
      if (await this.preload(url)) return this.show(this.position - 1);
      this.history.splice(this.position - 1, 1); // gone from the share since: forget it
      this.position--;
    }
    // Nothing left to go back to: stay on this photo, and carry on
    this.canGoBack.set(this.position > 0);
    this.schedule();
  }

  /** Fades in the photo at this place in the history, and starts the countdown to the next one. */
  private show(position: number) {
    if (this.destroyed) return;
    this.position = position;
    this.canGoBack.set(position > 0);
    this.slides.update((shown) => [...shown.slice(-1), { id: this.nextId++, url: this.history[position] }]);
    this.status.set('playing');
    this.schedule();
  }

  private schedule() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.showNext().catch((e) => this.fail(String(e))), this.seconds * 1000);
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
