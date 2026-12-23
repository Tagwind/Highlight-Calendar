import { inject, Injectable } from '@angular/core';
import { BackupStatus, RestoreResult } from '../models/backup';
import { ApiClient } from './api-client';

/** The nightly copy of the calendar's database (Settings › System › Backups). */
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

  /** Replaces everything in the calendar with one of the backups in the backup folder. */
  restore(name: string): Promise<RestoreResult> {
    return this.api.send<RestoreResult>('POST', '/api/settings/backup/restore', { name });
  }

  /** ...or with a backup file copied onto this phone or computer. */
  restoreFile(file: Blob): Promise<RestoreResult> {
    return this.api.request<RestoreResult>('/api/settings/backup/restore-upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
    });
  }

  /** Makes a backup now. Rejects with what went wrong. */
  runNow(): Promise<BackupStatus> {
    return this.api.send<BackupStatus>('POST', '/api/settings/backup/run');
  }
}
