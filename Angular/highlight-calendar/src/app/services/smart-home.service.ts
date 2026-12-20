import { computed, inject, Injectable, resource } from '@angular/core';
import { HouseMap, SmartHomeAction, SmartHomeSettings, SmartHomeState } from '../models';
import { ApiClient } from './api-client';
import { LiveUpdatesService } from './live-updates.service';

const OFF: SmartHomeSettings = { enabled: false, url: '', connected: false, user: '', home: '' };

/** The Smart Home screen's settings: off until turned on in Settings › Smart Home. */
@Injectable({ providedIn: 'root' })
export class SmartHomeService {
  private readonly api = inject(ApiClient);

  readonly settings = resource({
    loader: ({ abortSignal }) => this.fetchSettings(abortSignal),
    defaultValue: OFF,
  });
  /** The screen is turned on (it is off until the settings say otherwise). */
  readonly enabled = computed(() => this.settings.value().enabled);

  constructor() {
    inject(LiveUpdatesService).on(['smart_home'], () => this.settings.reload());
  }

  /** Asks the server whether the screen is on, for the route guard (it can run before the settings have loaded). */
  async isEnabled(): Promise<boolean> {
    try {
      return (await this.fetchSettings()).enabled;
    } catch {
      return false;
    }
  }

  /**
   * Starts "Sign in with Home Assistant": the whole page goes to the server, which sends it on to Home Assistant's
   * sign-in. It comes back to Settings › Smart Home, with `#smart-home=error&message=…` when it didn't work.
   */
  signIn(url: string): void {
    window.location.href = `/auth/home-assistant/login?${new URLSearchParams({ url })}`;
  }

  /**
   * Forgets the connection. Resolves false when the server couldn't delete its token in Home Assistant (it is then
   * left under Profile › Security there, for deleting by hand).
   */
  async disconnect(): Promise<boolean> {
    const result = await this.api.send<SmartHomeSettings & { token_deleted: boolean }>(
      'DELETE',
      '/api/smart-home/connection',
    );
    const { token_deleted, ...settings } = result;
    this.settings.set(settings);
    return token_deleted;
  }

  /** Saves a change, showing it straight away; on failure the saved settings come back and it rejects. */
  async updateSettings(change: Partial<Pick<SmartHomeSettings, 'enabled'>>): Promise<void> {
    this.settings.set({ ...this.settings.value(), ...change });
    try {
      this.settings.set(await this.api.send<SmartHomeSettings>('PATCH', '/api/settings/smart-home', change));
    } catch (err) {
      this.settings.reload();
      throw err;
    }
  }

  // ── The house ──────────────────────────────────────────────

  /** The house map, built from the vacuum's map (null until built). */
  readonly map = resource({
    loader: async ({ abortSignal }) =>
      (await this.api.get<{ map: HouseMap | null }>('/api/smart-home/map', { signal: abortSignal })).map,
    defaultValue: null,
  });

  /** Everything in the house as it is now: devices and their states, people, the vacuum, the actions. */
  home(signal?: AbortSignal): Promise<SmartHomeState> {
    return this.api.get<SmartHomeState>('/api/smart-home/home', { signal });
  }

  /** Asks Home Assistant to do something; segment is the room for 'vacuum_clean_room'. */
  async act(action: SmartHomeAction, entityId: string, segment?: number): Promise<void> {
    await this.api.send('POST', '/api/smart-home/action', { action, entity_id: entityId, segment });
  }

  /** Builds the house map (again) from the vacuum's map in Home Assistant. */
  async buildMap(): Promise<void> {
    const { map } = await this.api.send<{ map: HouseMap }>('POST', '/api/smart-home/map/build');
    this.map.set(map);
  }

  /** Links a room on the map to a Home Assistant area (null unlinks it). */
  async linkRoom(roomId: string, areaId: string | null): Promise<void> {
    const { map } = await this.api.send<{ map: HouseMap }>('PATCH', `/api/smart-home/map/rooms/${roomId}`, {
      area_id: areaId,
    });
    this.map.set(map);
  }

  private async fetchSettings(signal?: AbortSignal): Promise<SmartHomeSettings> {
    const saved = await this.api.get<Partial<SmartHomeSettings>>('/api/settings/smart-home', { signal });
    return { ...OFF, ...saved, enabled: saved.enabled === true, connected: saved.connected === true };
  }
}
