/** How long each photo stays on the sleep screen, in seconds. */
export type SlideshowSeconds = 5 | 10 | 15 | 30 | 60 | 300;
export const SLIDESHOW_SECONDS: readonly SlideshowSeconds[] = [5, 10, 15, 30, 60, 300];

export interface SlideshowSettings {
  /** The photo folder on the server (or a share mounted there); '' when none is chosen. */
  folder: string;
  seconds: SlideshowSeconds;
  /** Every photo is shown once before any is shown again; off, each batch is a fresh random pick. */
  no_repeats: boolean;
  /** The auto sleep window, as HH:MM; '' in either means the calendar never sleeps by itself. */
  sleep_start: string;
  sleep_end: string;
}

/** A random pick of the folder's photos, as paths relative to it, and how many it holds in all. */
export interface SlideshowPhotos extends SlideshowSettings {
  count: number;
  photos: string[];
}
