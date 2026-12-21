import { computed, inject, Injectable, signal } from '@angular/core';
import { isPhoneSized } from '../device';
import { SetupStatus } from '../models/setup';
import { ApiClient } from './api-client';

/** Set while the setup wizard is open, so Google's sign-in comes back to it (app.routes.ts) instead of Settings. */
export const SETUP_OPEN_KEY = 'hl-setup-open';
/** How long the app waits at startup to learn whether setup is done, before opening as usual. */
const STATUS_TIMEOUT_MS = 4000;

/**
 * First-run setup. Until it is finished or skipped, the start page is the setup wizard instead of Home: on the wall
 * display a welcome screen with a QR code first (typing is easier on a phone), elsewhere the wizard itself.
 */
@Injectable({ providedIn: 'root' })
export class SetupService {
  private readonly api = inject(ApiClient);

  /** Null until loaded, or when the server couldn't say (the app then opens as usual). */
  readonly status = signal<SetupStatus | null>(null);

  /** An address any phone can open: the IP (some phones don't know .local names), else the name. */
  readonly ipAddress = computed(() => {
    const addresses = this.status()?.addresses ?? [];
    return addresses.find((a) => /^https?:\/\/[\d.]+(:\d+)?$/.test(a)) ?? addresses[0] ?? location.origin;
  });
  /** The address to bookmark on a phone: the name, which survives the IP changing. */
  readonly nameAddress = computed(() => {
    const addresses = this.status()?.addresses ?? [];
    return addresses.find((a) => a.includes('.local')) ?? this.ipAddress();
  });

  async load(): Promise<SetupStatus | null> {
    try {
      const status = await this.api.get<SetupStatus>('/api/settings/setup', {
        signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
      });
      this.status.set(status);
      return status;
    } catch {
      return null;
    }
  }

  /** Where the start page goes instead while setup isn't done; null once it is (or the server couldn't say). */
  firstRunPage(): 'welcome' | 'setup' | null {
    const status = this.status();
    if (!status || status.complete) return null;
    return status.on_server && !isPhoneSized() ? 'welcome' : 'setup';
  }

  /** Setup is finished (or skipped): the app opens as usual from now on, on every screen. */
  async finish(): Promise<void> {
    await this.api.send('PUT', '/api/settings/setup', { complete: true });
    this.status.update((s) => (s ? { ...s, complete: true } : s));
    sessionStorage.removeItem(SETUP_OPEN_KEY);
  }
}
