import { inject, Injectable } from '@angular/core';
import { SlideshowPhotos, SlideshowSettings } from '../models/slideshow';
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
}
