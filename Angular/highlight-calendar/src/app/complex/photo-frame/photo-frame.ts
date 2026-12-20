import { Component, DestroyRef, inject, output, signal } from '@angular/core';
import { Icon } from '../../icon';
import { SlideshowService } from '../../services/slideshow.service';

type Status = 'loading' | 'playing' | 'no-folder' | 'empty' | 'error';

interface Slide {
  id: number;
  /** The photo's path in the folder. */
  path: string;
  url: string;
}

/** Photos in a row that won't load before giving up until the next retry. */
const MAX_FAILURES = 10;
const RETRY_MS = 60_000;
/** Photos remembered for the back arrow. */
const HISTORY = 50;

/**
 * A small slideshow of the photo folder chosen in Settings, for a panel on Home. Photos fade from one to the next at
 * the slideshow's pace; arrows on either side step back and forward by hand. Tapping it emits `opened` with the photo on screen, so the full-screen slideshow can start
 * from it.
 *   <hl-photo-frame (opened)="…" />
 */
@Component({
  selector: 'hl-photo-frame',
  templateUrl: './photo-frame.html',
  styleUrl: './photo-frame.scss',
  imports: [Icon],
})
export class PhotoFrame {
  private readonly slideshow = inject(SlideshowService);

  /** The frame was tapped: the path of the photo on screen, or null when none is showing. */
  readonly opened = output<string | null>();

  protected readonly status = signal<Status>('loading');
  /** The photo on screen, over the one it is fading in from. */
  protected readonly slides = signal<Slide[]>([]);
  /** There is an earlier photo to go back to. */
  protected readonly canGoBack = signal(false);

  private queue: string[] = [];
  /** Photos shown so far, oldest first, and where the one on screen is in it. */
  private history: string[] = [];
  private pos = -1;
  /** Bumped on every move, so a photo still loading for an older move doesn't land on top of a newer one. */
  private step = 0;
  private seconds = 10;
  private nextId = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private destroyed = false;
  private readonly abort = new AbortController();

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      clearTimeout(this.timer);
      this.abort.abort();
    });
    void this.forward();
  }

  protected open() {
    this.opened.emit(this.slides().at(-1)?.path ?? null);
  }

  /** Shows the next photo: one already seen after a step back, otherwise a new one from the folder. */
  protected async forward() {
    clearTimeout(this.timer);
    const step = ++this.step;
    if (this.pos < this.history.length - 1) {
      await this.showSeen(this.pos + 1, step);
      return;
    }
    await this.showNext(step);
  }

  /** Goes back to the photo before the one on screen. */
  protected async back() {
    if (this.pos <= 0) return;
    clearTimeout(this.timer);
    const step = ++this.step;
    await this.showSeen(this.pos - 1, step);
  }

  /** Shows the photo at `index` in the history, unless a newer move overtakes it. */
  private async showSeen(index: number, step: number) {
    const path = this.history[index];
    const url = this.slideshow.photoUrl(path);
    const ok = await this.preload(url);
    if (this.destroyed || step !== this.step) return;
    if (!ok) {
      // Gone from the folder since: drop it and carry on from where we are
      this.history.splice(index, 1);
      if (index < this.pos) this.pos--;
      this.canGoBack.set(this.pos > 0);
      this.timer = setTimeout(() => void this.forward(), this.seconds * 1000);
      return;
    }
    this.pos = index;
    this.display(path, url);
  }

  /** Loads the next photo out of sight, fades it in, and waits its turn before the one after. */
  private async showNext(step: number) {
    try {
      for (let failures = 0; failures < MAX_FAILURES; failures++) {
        if (this.queue.length === 0) {
          const batch = await this.slideshow.getPhotos(false, this.abort.signal);
          if (this.destroyed || step !== this.step) return;
          this.seconds = batch.seconds;
          this.queue = batch.photos;
          if (this.queue.length === 0) return this.settle(batch.folder ? 'empty' : 'no-folder');
        }
        const path = this.queue.shift()!;
        const url = this.slideshow.photoUrl(path);
        if (!(await this.preload(url))) continue; // unreadable or not really an image: skip it
        if (this.destroyed || step !== this.step) return;
        this.history = [...this.history, path].slice(-HISTORY);
        this.pos = this.history.length - 1;
        this.display(path, url);
        return;
      }
      this.settle('error');
    } catch {
      if (!this.destroyed && step === this.step) this.settle('error');
    }
  }

  /** Fades a loaded photo in over the last one and waits its turn before moving on. */
  private display(path: string, url: string) {
    this.canGoBack.set(this.pos > 0);
    this.slides.update((shown) => [...shown.slice(-1), { id: this.nextId++, path, url }]);
    this.status.set('playing');
    this.timer = setTimeout(() => void this.forward(), this.seconds * 1000);
  }

  /** Nothing to show for now: says why (over the last photo, if there is one), and looks again in a minute. */
  private settle(status: Status) {
    if (this.destroyed) return;
    if (!this.slides().length || status !== 'error') this.status.set(status);
    this.timer = setTimeout(() => void this.forward(), RETRY_MS);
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
}
