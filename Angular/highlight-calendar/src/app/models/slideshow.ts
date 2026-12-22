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

/** The photo share the slideshow reads over SMB (GET /api/slideshow/share); the password is never sent back. */
export interface PhotoShareStatus {
  /** A share is signed in to and the slideshow uses a folder in it. */
  connected: boolean;
  host: string | null;
  user: string | null;
  /** The folder in use, as \host\share\folder. */
  folder: string | null;
  /** After choosing a folder: how many photos it has. */
  count?: number;
}

/** After signing in (POST /api/slideshow/share/check): where it is, and the folders in it. */
export interface PhotoShareSignIn {
  host: string;
  share: string;
  /** The folder the address pointed at inside the share; '' for the share itself. */
  folder: string;
  folders: string[];
}
