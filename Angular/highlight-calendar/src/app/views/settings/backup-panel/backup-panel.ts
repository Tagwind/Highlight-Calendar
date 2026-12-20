import { Component, computed, inject, signal } from '@angular/core';
import { TextInput } from '../../../base-components';
import { BackupStatus } from '../../../models';
import { AppSettingsService, BackupService, LiveUpdatesService } from '../../../services';
import { deviceTimeZone, timeFormatter } from '../../../utils/time-utils';

/** How long typing in the folder box pauses before it is saved. */
const SAVE_DELAY_MS = 800;
const DAY_MS = 86_400_000;

/**
 * Settings › General › Backups: every night the server copies the calendar's database into a folder and keeps the
 * newest few. The folder should be on another device (a NAS share), so a failed SD card or disk doesn't take the
 * backups with it.
 */
@Component({
  selector: 'hl-backup-panel',
  imports: [TextInput],
  templateUrl: './backup-panel.html',
  styleUrl: './backup-panel.scss',
})
export class BackupPanel {
  private readonly backups = inject(BackupService);
  private readonly appSettings = inject(AppSettingsService);

  protected readonly status = signal<BackupStatus | null>(null);
  protected readonly folder = signal('');
  protected readonly folderError = signal<string | null>(null);
  protected readonly running = signal(false);
  protected readonly runError = signal<string | null>(null);
  private timer: ReturnType<typeof setTimeout> | undefined;
  private editing = false;

  /** "3:00 AM": when the backup runs every night (the hour is the server's). */
  protected readonly runsAt = computed(() => {
    const hour = this.status()?.hour;
    if (typeof hour !== 'number') return '';
    const at = new Date(2001, 0, 1, hour);
    return timeFormatter(deviceTimeZone(), this.appSettings.timeFormat()).format(at);
  });

  /** "Last backup today at 3:00 AM · 14 kept", or why there is none. */
  protected readonly lastBackup = computed(() => {
    const status = this.status();
    if (!status) return '';
    if (!status.last_at) return 'No backup has been made yet';
    const kept = status.backups?.length ?? 0;
    return `Last backup ${this.when(new Date(status.last_at))} · ${kept} kept`;
  });

  constructor() {
    void this.load();
    // A backup made by the nightly job (or on another screen) shows up without leaving the page
    inject(LiveUpdatesService).on(['backups'], () => void this.load());
  }

  private async load() {
    try {
      this.show(await this.backups.getStatus());
    } catch {
      // Backend unreachable: the section stays empty
    }
  }

  private show(status: BackupStatus) {
    this.status.set(status);
    if (!this.editing) this.folder.set(status.folder);
  }

  protected onFolder(value: string) {
    this.editing = true;
    this.folder.set(value);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.saveFolder(), SAVE_DELAY_MS);
  }

  private async saveFolder(): Promise<boolean> {
    clearTimeout(this.timer);
    const sent = this.folder();
    try {
      const status = await this.backups.setFolder(sent);
      this.folderError.set(null);
      this.runError.set(null);
      if (this.folder() === sent) this.editing = false;
      this.show(status);
      return true;
    } catch (err) {
      this.folderError.set(err instanceof Error ? err.message : 'Could not save');
      return false;
    }
  }

  protected async backUpNow() {
    this.running.set(true);
    this.runError.set(null);
    try {
      // The folder in the box is the one used, even if typing hasn't paused yet
      if (this.editing && !(await this.saveFolder())) return;
      this.show(await this.backups.runNow());
    } catch (err) {
      this.runError.set(err instanceof Error ? err.message : 'The backup failed');
      void this.load();
    } finally {
      this.running.set(false);
    }
  }

  /** "today at 3:00 AM", "yesterday at 3:00 AM" or "on Dec 14 at 3:00 AM". */
  private when(at: Date): string {
    const time = timeFormatter(deviceTimeZone(), this.appSettings.timeFormat()).format(at);
    const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const days = Math.round((startOf(new Date()) - startOf(at)) / DAY_MS);
    if (days === 0) return `today at ${time}`;
    if (days === 1) return `yesterday at ${time}`;
    return `on ${at.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} at ${time}`;
  }
}
