import { inject, Injectable } from '@angular/core';
import { PhotoShareSignIn, PhotoShareStatus, SlideshowPhotos, SlideshowSettings } from '../models/slideshow';
import { ApiClient } from './api-client';

/** The sleep screen's slideshow: photos from a folder the backend can read, chosen in Settings. */
@Injectable({ providedIn: 'root' })
export class SlideshowService {
  private readonly api = inject(ApiClient);

  getSettings(): Promise<SlideshowSettings> {
    return this.api.get<SlideshowSettings>('/api/settings/slideshow');
  }

  saveSettings(changes: Partial<SlideshowSettings>): Promise<SlideshowSettings> {
    return this.api.send<SlideshowSettings>('PATCH', '/api/settings/slideshow', changes);
  }

  /**
   * The next batch of the folder's photos for the slideshow. The server keeps its last look through the folder for
   * a while; `refresh` makes it look again (for new photos, or a share that has just come back).
   */
  getPhotos(refresh = false, signal?: AbortSignal): Promise<SlideshowPhotos> {
    return this.api.get<SlideshowPhotos>(`/api/slideshow/photos${refresh ? '?refresh=1' : ''}`, { signal });
  }

  /** How many photos the folder holds, without handing any out (so it doesn't use up the slideshow's round). */
  countPhotos(refresh = false): Promise<SlideshowPhotos> {
    return this.api.get<SlideshowPhotos>(`/api/slideshow/photos?count_only=1${refresh ? '&refresh=1' : ''}`);
  }

  /** The address of one photo, from its path in the folder. */
  photoUrl(path: string): string {
    return '/api/slideshow/photo/' + path.split('/').map(encodeURIComponent).join('/');
  }

  // ── The photo share (photo_share.py): the slideshow reads a NAS share itself, no mount ──

  shareStatus() {
    return this.api.get<PhotoShareStatus>('/api/slideshow/share');
  }

  /** Signs in to a share; the server keeps the login. Rejects with why it couldn't, for people. */
  signInToShare(share: string, user: string, password: string) {
    return this.api.send<PhotoShareSignIn>('POST', '/api/slideshow/share/check', { share, user, password });
  }

  shareFolders(share: string, folder: string) {
    const query = new URLSearchParams({ share, folder });
    return this.api.get<{ folders: string[] }>(`/api/slideshow/share/folders?${query}`);
  }

  /** Makes a folder of the signed-in share the slideshow's; resolves with how many photos it has. */
  useShareFolder(share: string, folder: string) {
    return this.api.send<PhotoShareStatus>('PUT', '/api/slideshow/share', { share, folder });
  }

  forgetShare() {
    return this.api.send<PhotoShareStatus>('DELETE', '/api/slideshow/share');
  }
}
