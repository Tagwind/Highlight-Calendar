import { DestroyRef, inject, Injectable, signal } from '@angular/core';
import { UpdateStatus, VersionInfo } from '../models/update';
import { ApiClient } from './api-client';
import { FALLBACK_REFRESH_MS, LiveUpdatesService } from './live-updates.service';

/** What a notification about an update runs when clicked (blueprints/updates.py ACTION): app.ts opens Settings. */
export const OPEN_UPDATES_ACTION = 'open-updates';

/**
 * The calendar's version and its updates from GitHub (VanillaJs/blueprints/updates.py): Settings › General › Updates
 * shows them, and the server's own check puts a notification up when there is one.
 *
 * Also reloads this page when the server starts running a new build (an update, or deploy.sh), so the wall display
 * and phones don't keep showing the old app. Created at startup (app.ts) for that.
 */
@Injectable({ providedIn: 'root' })
export class UpdateService {
  private readonly api = inject(ApiClient);

  /** Null until loaded (the Updates panel loads it). */
  readonly status = signal<UpdateStatus | null>(null);
  /** The build this page was loaded with; undefined until the server first answered. */
  private loadedBuild: string | null | undefined;
  private reloading = false;

  constructor() {
    void this.checkBuild();
    // A reconnect after the server restarted brings '*', which includes this
    inject(LiveUpdatesService).on(['updates'], () => {
      void this.checkBuild();
      if (this.status()) void this.load();
    });
    const timer = setInterval(() => void this.checkBuild(), FALLBACK_REFRESH_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  async load(): Promise<void> {
    try {
      this.status.set(await this.api.get<UpdateStatus>('/api/system/update'));
    } catch {
      // Unreachable (maybe restarting): keeps what it had
    }
  }

  /** Asks GitHub now. Rejects with why it couldn't. */
  async check(): Promise<void> {
    this.status.set(await this.api.send<UpdateStatus>('POST', '/api/system/update/check'));
  }

  /** Starts installing; the server restarts when it is done, and this page reloads then. Rejects with why not. */
  /** The Settings switch: whether an update that needs the Pi restarted restarts it by itself. */
  async setAutoRestart(on: boolean): Promise<void> {
    this.status.set(await this.api.send<UpdateStatus>('PUT', '/api/system/update/auto-restart', { on }));
  }

  async install(): Promise<void> {
    this.status.set(await this.api.send<UpdateStatus>('POST', '/api/system/update/install'));
  }

  private async checkBuild() {
    let info: VersionInfo;
    try {
      info = await this.api.get<VersionInfo>('/api/system/version');
    } catch {
      return;
    }
    if (this.loadedBuild === undefined) {
      this.loadedBuild = info.build;
    } else if (info.build !== this.loadedBuild && !this.reloading) {
      this.reloading = true;
      this.reloadPage();
    }
  }

  /** Its own method so tests can stand in for it. */
  protected reloadPage() {
    location.reload();
  }
}
