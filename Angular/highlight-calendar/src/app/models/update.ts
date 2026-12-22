/** The version of the calendar this server runs (/api/system/version). */
export interface VersionInfo {
  /** From the VERSION file, e.g. "1.0.0". */
  version: string;
  /** The git commit, short; null when this copy isn't a git checkout. */
  commit: string | null;
  /** Changes with every build of the app, so an open page can tell it is out of date. */
  build: string | null;
}

/** What GitHub has that this copy doesn't, as of the last check. */
export interface AvailableUpdate {
  /** Its VERSION; null if it has none. */
  version: string | null;
  commit: string;
  /** How many changes (commits) it is ahead. */
  count: number;
  /** Their one-line descriptions, newest first; at most 15. */
  changes: string[];
}

export type UpdateState = 'idle' | 'checking' | 'installing' | 'restarting' | 'rebooting' | 'failed';

/** Settings › General › Updates, as /api/system/update gives it. */
export interface UpdateStatus extends VersionInfo {
  /** Why this copy can't check for updates (not a git clone, no git), or null. */
  check_problem: string | null;
  /** Why the update can't be installed from the app (not the service, files changed by hand), or null. */
  install_problem: string | null;
  checked_at: string | null;
  /** Why the last check failed (no internet), or null. */
  check_error: string | null;
  available: AvailableUpdate | null;
  state: UpdateState;
  /** Why the last install failed, while state is 'failed'. */
  error: string | null;
  /**
   * Whether an update that needs the Pi restarted restarts it by itself (install.py's permission); null where this
   * copy doesn't install its own updates.
   */
  auto_restart: boolean | null;
  /** The Settings switch; off, a notification asks for the restart instead. */
  auto_restart_on: boolean;
  /** The command that turns it on, run in a terminal on the Pi. */
  auto_restart_fix: string;
  /** How to reach the Pi over ssh, e.g. pi@highlight.local. */
  ssh_login: string;
}
