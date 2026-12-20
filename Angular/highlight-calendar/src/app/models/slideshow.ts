/** How long each photo stays on the sleep screen, in seconds. */
export type SlideshowSeconds = 5 | 10 | 15 | 30 | 60 | 300;
export const SLIDESHOW_SECONDS: readonly SlideshowSeconds[] = [5, 10, 15, 30, 60, 300];

export interface SlideshowSettings {
  /** The photo folder on the server (or a share mounted there); '' when none is chosen. */
  folder: string;
  seconds: SlideshowSeconds;
  /** Every photo is shown once before any is shown again; off, each batch is a fresh random pick. */
  no_repeats: boolean;
  /** Auto sleep: minutes untouched before the calendar goes to the sleep screen by itself; 0 means never. */
  sleep_after_minutes: number;
}

/** A random pick of the folder's photos, as paths relative to it, and how many it holds in all. */
export interface SlideshowPhotos extends SlideshowSettings {
  count: number;
  photos: string[];
}
