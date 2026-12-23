import { computed, inject, Injectable, signal } from '@angular/core';
import { OverlayName, OVERLAYS, overlayOn } from '../utils/holiday-overlays';
import { ApiClient } from './api-client';
import { LiveUpdatesService } from './live-updates.service';

export interface OverlaySettings {
  /** All the overlays: off hides every one, whatever its own switch says. */
  enabled: boolean;
  overlays: Record<OverlayName, boolean>;
}

/** All on, until the server says otherwise. */
const DEFAULTS: OverlaySettings = {
  enabled: true,
  overlays: Object.fromEntries(OVERLAYS.map((o) => [o.name, true])) as Record<OverlayName, boolean>,
};
/** How long Settings' Preview shows an overlay for. */
export const PREVIEW_MS = 12_000;
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

/**
 * Holiday overlays: which one is in season today, whether it is switched on (Settings › Major events › Holiday overlays,
 * kept on the server), and Settings' preview of one. Where they show (Home and the calendar, on the wall display) is
 * the app shell's part (app.html).
 */
@Injectable({ providedIn: 'root' })
export class HolidayOverlayService {
  private readonly api = inject(ApiClient);

  readonly settings = signal<OverlaySettings>(DEFAULTS);
  /** The settings have come back from the server, so the switches can be used. */
  readonly loaded = signal(false);
  readonly saveError = signal<string | null>(null);
  /** This screen asks for less motion: no overlays here, not even a preview. */
  readonly reducedMotion = signal(window.matchMedia(REDUCED_MOTION).matches);
  /** The overlay Settings is previewing, whatever the date. */
  readonly preview = signal<OverlayName | null>(null);

  private readonly today = signal(new Date());
  private previewTimer: ReturnType<typeof setTimeout> | undefined;

  /** The overlay for today, if it is switched on. */
  readonly inSeason = computed(() => {
    const name = overlayOn(this.today());
    const s = this.settings();
    return name && s.enabled && s.overlays[name] ? name : null;
  });

  constructor() {
    void this.load();
    inject(LiveUpdatesService).on(['settings'], () => void this.load());
    // A wall display stays open for weeks: move to the next day's overlay (or none) as the date changes
    setInterval(() => this.today.set(new Date()), 60_000);
    window.matchMedia(REDUCED_MOTION).addEventListener('change', (e) => this.reducedMotion.set(e.matches));
  }

  private async load() {
    try {
      this.settings.set(await this.api.get<OverlaySettings>('/api/settings/overlays'));
    } catch {
      // Server unreachable: the overlays stay as they were
    } finally {
      this.loaded.set(true);
    }
  }

  setEnabled(enabled: boolean) {
    return this.save({ enabled }, { ...this.settings(), enabled });
  }

  setOverlay(name: OverlayName, on: boolean) {
    const s = this.settings();
    return this.save({ overlays: { [name]: on } }, { ...s, overlays: { ...s.overlays, [name]: on } });
  }

  /** Shows an overlay for a few seconds, on this screen only. */
  showPreview(name: OverlayName) {
    clearTimeout(this.previewTimer);
    this.preview.set(name);
    this.previewTimer = setTimeout(() => this.preview.set(null), PREVIEW_MS);
  }

  stopPreview() {
    clearTimeout(this.previewTimer);
    this.preview.set(null);
  }

  private async save(changes: object, shown: OverlaySettings) {
    const before = this.settings();
    this.settings.set(shown);
    try {
      this.settings.set(await this.api.send<OverlaySettings>('PATCH', '/api/settings/overlays', changes));
      this.saveError.set(null);
    } catch (err) {
      this.settings.set(before);
      this.saveError.set(err instanceof Error ? err.message : 'Could not save');
    }
  }
}
