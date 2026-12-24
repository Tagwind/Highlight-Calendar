import { inject, Injectable, signal } from '@angular/core';
import { ApiClient } from './api-client';
import { LiveUpdatesService } from './live-updates.service';

export interface DisplaySettings {
  /** How big everything is on the wall display, in percent. */
  scale: number;
  /** The sizes on offer. */
  scales: number[];
  /** This calendar has a wall display to apply it to (a PC running it for development has none). */
  wall_screen: boolean;
  /** After a change: the wall display's browser closed, to open again at the new size. */
  restarted?: boolean;
}

/**
 * The wall screen size (Settings › General › Appearance), kept on the server. The wall display's browser is started
 * at that scale (kiosk.sh), as a computer's display scaling would, so the pages need do nothing; phones and other
 * computers aren't affected.
 */
@Injectable({ providedIn: 'root' })
export class ScreenSizeService {
  private readonly api = inject(ApiClient);

  readonly settings = signal<DisplaySettings | null>(null);
  readonly saveError = signal<string | null>(null);
  /** The last change reopened the wall display. */
  readonly reopening = signal(false);

  constructor() {
    void this.load();
    inject(LiveUpdatesService).on(['settings'], () => void this.load());
  }

  private async load() {
    try {
      this.settings.set(await this.api.get<DisplaySettings>('/api/settings/display'));
    } catch {
      // Server unreachable: keep what was shown
    }
  }

  async setScale(scale: number) {
    const before = this.settings();
    if (!before || before.scale === scale) return;
    this.settings.set({ ...before, scale });
    try {
      const saved = await this.api.send<DisplaySettings>('PATCH', '/api/settings/display', { scale });
      this.settings.set(saved);
      this.reopening.set(!!saved.restarted);
      this.saveError.set(null);
    } catch (err) {
      this.settings.set(before);
      this.saveError.set(err instanceof Error ? err.message : 'Could not save');
    }
  }
}
