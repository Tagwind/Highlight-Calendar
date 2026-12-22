import { Component, computed, inject, signal } from '@angular/core';
import { TextInput } from '../../../base-components';
import { BackupStatus } from '../../../models';
import { AppSettingsService, BackupService, ConfirmService, LiveUpdatesService } from '../../../services';
import { deviceTimeZone, formatWhen, timeFormatter } from '../../../utils/time-utils';

/** How long typing in the folder box pauses before it is saved. */
const SAVE_DELAY_MS = 800;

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
  private readonly confirm = inject(ConfirmService);

  protected readonly status = signal<BackupStatus | null>(null);
  protected readonly folder = signal('');
  protected readonly folderError = signal<string | null>(null);
  protected readonly running = signal(false);
  protected readonly runError = signal<string | null>(null);
  /** "Connect a network folder": the form is open, and what's typed in it. */
  protected readonly connectOpen = signal(false);
  protected readonly share = signal('');
  protected readonly username = signal('');
  protected readonly password = signal('');
  protected readonly connecting = signal(false);
  protected readonly connectError = signal<string | null>(null);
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
    return `Last backup ${formatWhen(new Date(status.last_at), this.appSettings.timeFormat())} · ${kept} kept`;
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

  protected openConnect() {
    this.connectError.set(null);
    this.connectOpen.set(true);
  }

  protected cancelConnect() {
    this.connectOpen.set(false);
    this.password.set('');
    this.connectError.set(null);
  }

  /** Connects the share (the server tests it can write there first), makes it the backup folder, and backs up there. */
  protected async connectFolder() {
    this.connecting.set(true);
    this.connectError.set(null);
    try {
      this.show(await this.backups.connectNetworkFolder(this.share(), this.username(), this.password()));
    } catch (err) {
      this.connectError.set(err instanceof Error ? err.message : "Couldn't connect the folder");
      return;
    } finally {
      this.connecting.set(false);
    }
    this.connectOpen.set(false);
    this.password.set('');
    this.editing = false;
    await this.backUpNow();
  }

  protected async disconnectFolder() {
    const share = this.status()?.network.share ?? 'the network folder';
    const sure = await this.confirm.ask({
      title: 'Disconnect the network folder?',
      message:
        `The calendar stops using ${share}, and new backups go next to the calendar again. The backups already on ` +
        'the network folder stay there.',
      confirmLabel: 'Disconnect',
    });
    if (!sure) return;
    this.runError.set(null);
    try {
      this.show(await this.backups.disconnectNetworkFolder());
    } catch (err) {
      this.runError.set(err instanceof Error ? err.message : "Couldn't disconnect the folder");
    }
  }
}
