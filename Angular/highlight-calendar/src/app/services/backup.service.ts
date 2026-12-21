import { inject, Injectable } from '@angular/core';
import { BackupStatus } from '../models/backup';
import { ApiClient } from './api-client';

/** The nightly copy of the calendar's database (Settings › General › Backups). */
@Injectable({ providedIn: 'root' })
export class BackupService {
  private readonly api = inject(ApiClient);

  getStatus(): Promise<BackupStatus> {
    return this.api.get<BackupStatus>('/api/settings/backup');
  }

  /** Where the backups go; '' for the default folder next to the database. */
  setFolder(folder: string): Promise<BackupStatus> {
    return this.api.send<BackupStatus>('PATCH', '/api/settings/backup', { folder });
  }

  /** Connects a NAS share on the Pi and makes it the backup folder. Rejects with what went wrong (a wrong login). */
  connectNetworkFolder(share: string, username: string, password: string): Promise<BackupStatus> {
    return this.api.send<BackupStatus>('POST', '/api/settings/backup/network', { share, username, password });
  }

  /** Disconnects it; the backups go back to the default folder. */
  disconnectNetworkFolder(): Promise<BackupStatus> {
    return this.api.send<BackupStatus>('DELETE', '/api/settings/backup/network');
  }

  /** Makes a backup now. Rejects with what went wrong. */
  runNow(): Promise<BackupStatus> {
    return this.api.send<BackupStatus>('POST', '/api/settings/backup/run');
  }
}
