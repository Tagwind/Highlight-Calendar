import { inject, Injectable, resource } from '@angular/core';
import { Profile, ProfileInput } from '../models/profile';
import { ApiClient } from './api-client';
import { LiveUpdatesService } from './live-updates.service';

@Injectable({ providedIn: 'root' })
export class ProfileService {
  private readonly api = inject(ApiClient);

  /** All profiles, newest data after every create/update/remove. */
  readonly profiles = resource({
    loader: ({ abortSignal }) => this.api.get<Profile[]>('/api/profiles', { signal: abortSignal }),
    defaultValue: [],
  });

  constructor() {
    // Removing a calendar account takes its calendars off the profiles too
    inject(LiveUpdatesService).on(['profiles', 'calendar_accounts'], () => this.profiles.reload());
  }

  async create(input: ProfileInput): Promise<Profile> {
    const created = await this.api.send<Profile>('POST', '/api/profiles', input);
    this.profiles.reload();
    return created;
  }

  /** Only the fields you pass are changed; null clears icon or birth_date. */
  async update(id: number, changes: Partial<ProfileInput>): Promise<Profile> {
    const updated = await this.api.send<Profile>('PATCH', `/api/profiles/${id}`, changes);
    this.profiles.reload();
    return updated;
  }

  /** Deletes the profile, its calendar links and its settings. */
  async remove(id: number): Promise<void> {
    await this.api.send('DELETE', `/api/profiles/${id}`);
    this.profiles.reload();
  }

  getSettings(id: number): Promise<Record<string, unknown>> {
    return this.api.get(`/api/profiles/${id}/settings`);
  }

  /** Merges the given keys; a null value deletes that key. Resolves to the full settings. */
  saveSettings(id: number, patch: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.api.send('PATCH', `/api/profiles/${id}/settings`, patch);
  }
}
