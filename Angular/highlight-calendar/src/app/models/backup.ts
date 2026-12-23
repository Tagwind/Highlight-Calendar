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

/** What restoring a backup did (POST /api/settings/backup/restore, /restore-upload). */
export interface RestoreResult {
  restored_at: string;
  /** Where the calendar as it was before is kept, on the server. */
  kept: string;
  /** False when calendar sign-ins in it were made with another TOKEN_ENCRYPTION_KEY: connect those accounts again. */
  sign_ins_readable: boolean;
  /** The server restarts to start afresh (on the Pi); the page reloads once it answers again. */
  restarting: boolean;
}

/** The network folder the backups go to (VanillaJs/smb_share.py: written over SMB, nothing mounted). */
export interface NetworkFolderStatus {
  /** The connected share, such as \\nas\backups\calendar; null when none is. */
  share: string | null;
  /** Why it can't be reached right now (the NAS is off, say), or null. */
  error: string | null;
}
