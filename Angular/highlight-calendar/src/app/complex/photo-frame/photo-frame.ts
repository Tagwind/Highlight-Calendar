import { Component, DestroyRef, inject, output, signal } from '@angular/core';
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

/**
 * A small slideshow of the photo folder chosen in Settings, for a panel on Home. Photos fade from one to the next at
 * the slideshow's pace. Tapping it emits `opened` with the photo on screen, so the full-screen slideshow can start
 * from it.
 *   <hl-photo-frame (opened)="…" />
 */
@Component({
  selector: 'hl-photo-frame',
  templateUrl: './photo-frame.html',
  styleUrl: './photo-frame.scss',
})
export class PhotoFrame {
  private readonly slideshow = inject(SlideshowService);

  /** The frame was tapped: the path of the photo on screen, or null when none is showing. */
  readonly opened = output<string | null>();

  protected readonly status = signal<Status>('loading');
  /** The photo on screen, over the one it is fading in from. */
  protected readonly slides = signal<Slide[]>([]);

  private queue: string[] = [];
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
    void this.showNext();
  }

  protected open() {
    this.opened.emit(this.slides().at(-1)?.path ?? null);
  }

  /** Loads the next photo out of sight, fades it in, and waits its turn before the one after. */
  private async showNext() {
    try {
      for (let failures = 0; failures < MAX_FAILURES; failures++) {
        if (this.queue.length === 0) {
          const batch = await this.slideshow.getPhotos(false, this.abort.signal);
          if (this.destroyed) return;
          this.seconds = batch.seconds;
          this.queue = batch.photos;
          if (this.queue.length === 0) return this.settle(batch.folder ? 'empty' : 'no-folder');
        }
        const path = this.queue.shift()!;
        const url = this.slideshow.photoUrl(path);
        if (!(await this.preload(url))) continue; // unreadable or not really an image: skip it
        if (this.destroyed) return;
        this.slides.update((shown) => [...shown.slice(-1), { id: this.nextId++, path, url }]);
        this.status.set('playing');
        this.timer = setTimeout(() => void this.showNext(), this.seconds * 1000);
        return;
      }
      this.settle('error');
    } catch {
      if (!this.destroyed) this.settle('error');
    }
  }

  /** Nothing to show for now: says why (over the last photo, if there is one), and looks again in a minute. */
  private settle(status: Status) {
    if (this.destroyed) return;
    if (!this.slides().length || status !== 'error') this.status.set(status);
    this.timer = setTimeout(() => void this.showNext(), RETRY_MS);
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
