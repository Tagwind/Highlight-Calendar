import { Injectable, resource } from '@angular/core';
import { Profile, ProfileInput } from '../models/profile';

/** fetch wrapper that turns Flask's {"error": "..."} responses into thrown errors. */
async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      message = (await res.json()).error ?? message;
    } catch {}
    throw new Error(message);
  }
  return res.json() as Promise<T>;
}

function json(method: string, body: unknown): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

@Injectable({ providedIn: 'root' })
export class ProfileService {
  /** All profiles, newest data after every create/update/remove. */
  readonly profiles = resource({
    loader: ({ abortSignal }) => request<Profile[]>('/api/profiles', { signal: abortSignal }),
    defaultValue: [],
  });

  async create(input: ProfileInput): Promise<Profile> {
    const created = await request<Profile>('/api/profiles', json('POST', input));
    this.profiles.reload();
    return created;
  }

  /** Only the fields you pass are changed; null clears icon or birth_date. */
  async update(id: number, changes: Partial<ProfileInput>): Promise<Profile> {
    const updated = await request<Profile>(`/api/profiles/${id}`, json('PATCH', changes));
    this.profiles.reload();
    return updated;
  }

  /** Deletes the profile, its calendar links and its settings. */
  async remove(id: number): Promise<void> {
    await request<{ ok: boolean }>(`/api/profiles/${id}`, { method: 'DELETE' });
    this.profiles.reload();
  }

  getSettings(id: number): Promise<Record<string, unknown>> {
    return request(`/api/profiles/${id}/settings`);
  }

  /** Merges the given keys; a null value deletes that key. Resolves to the full settings. */
  saveSettings(id: number, patch: Record<string, unknown>): Promise<Record<string, unknown>> {
    return request(`/api/profiles/${id}/settings`, json('PATCH', patch));
  }
}
