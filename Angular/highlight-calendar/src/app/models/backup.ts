/** One copy of the database in the backup folder. */
export interface BackupFile {
  name: string;
  /** Bytes. */
  size: number;
  /** When it was made, as an ISO time. */
  at: string;
}

/** The nightly backup, as /api/settings/backup gives it. */
export interface BackupStatus {
  /** The folder chosen in Settings; '' for the default. */
  folder: string;
  /** Next to the database, on the calendar's own machine. */
  default_folder: string;
  folder_in_use: string;
  /** No folder is chosen, so the backups are on the same disk as the calendar. */
  on_this_machine: boolean;
  /** How many backups are kept; older ones are removed. */
  keep: number;
  /** The hour (0-23, the server's time) the backup runs every night. */
  hour: number;
  last_at: string | null;
  /** Why the last try failed; null once one has worked. */
  last_error: string | null;
  /** Newest first. */
  backups: BackupFile[];
  network: NetworkFolderStatus;
}

/** A NAS share the app connected itself for the backups (VanillaJs/network_folder.py). */
export interface NetworkFolderStatus {
  /** Why folders can't be connected from the app here (not a Pi, no sudo), or null. */
  problem: string | null;
  /** The connected share, such as \\nas\backups; null when none is. */
  share: string | null;
  /** Mounted right now (it mounts by itself when a backup needs it). */
  mounted: boolean;
  /** Where it's mounted on the Pi, and so the backup folder: /mnt/highlight-backups. */
  mount_point: string;
}
