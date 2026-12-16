"""
Shared SQLite connection helper and schema.
"""

import os
import sqlite3

# Next to this file unless CALENDAR_DB_PATH says otherwise, so starting the app from another folder (a systemd unit,
# a different shell) never makes a new, empty database.
DB_PATH = os.environ.get("CALENDAR_DB_PATH") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "calendar.db")
# How long a connection waits for another one to finish writing before giving up with "database is locked".
# The scheduler, background pushes and requests all write, so this has to be more than a moment.
BUSY_TIMEOUT_SECONDS = 15

SCHEMA = """
CREATE TABLE IF NOT EXISTS calendar_accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider TEXT NOT NULL,           -- 'google', 'outlook', ...
    email TEXT NOT NULL,
    access_token TEXT NOT NULL,
    refresh_token TEXT NOT NULL,
    expiry TEXT NOT NULL,             -- ISO8601 UTC
    sync_direction TEXT NOT NULL DEFAULT 'pull',  -- 'pull' | 'two_way'
    scopes TEXT,                      -- space-separated scopes the provider granted (NULL = unknown)
    status TEXT NOT NULL DEFAULT 'ok',-- 'ok' | 'error' (syncing fails, retried) | 'needs_reconnect' (sign-in refused)
    last_error TEXT,                  -- why the last sync of the account failed, cleared when one works
    failing_since TEXT,               -- when it started failing (SQLite UTC), to notify only once it lasts
    last_sync_at TEXT,                -- the last full sync that worked (SQLite UTC)
    calendars_checked_at TEXT,        -- the calendar list was last fetched from the provider (SQLite UTC)
    UNIQUE(provider, email)
);

CREATE TABLE IF NOT EXISTS synced_calendars (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES calendar_accounts(id) ON DELETE CASCADE,
    calendar_id TEXT NOT NULL,        -- provider's own calendar id
    summary TEXT,
    color TEXT,
    sync_enabled INTEGER DEFAULT 1,
    access_role TEXT,                 -- 'owner' | 'writer' | 'reader' | ... (NULL = not yet known)
    remote_missing INTEGER NOT NULL DEFAULT 0, -- 1 = no longer in the account at the provider (deleted, unshared)
    last_error TEXT,                  -- why its events couldn't be fetched last time, cleared when they can
    UNIQUE(account_id, calendar_id)
);

CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT,
    start_time TEXT NOT NULL,          -- ISO8601 (UTC for timed events, YYYY-MM-DD for all-day)
    end_time TEXT NOT NULL,
    all_day INTEGER DEFAULT 0,
    color TEXT,
    source TEXT NOT NULL DEFAULT 'local',   -- 'local' | 'google' | 'outlook' | ...
    account_id INTEGER REFERENCES calendar_accounts(id) ON DELETE CASCADE,
    remote_calendar_id TEXT,
    remote_event_id TEXT,
    remote_etag TEXT,                  -- provider's version tag; NULL = never confirmed by a pull/push
    remote_updated TEXT,               -- provider's last-modified timestamp
    dirty INTEGER NOT NULL DEFAULT 0,  -- 1 = local change waiting to be pushed to the provider
    deleted INTEGER NOT NULL DEFAULT 0,-- 1 = tombstone: deleted locally, delete still to be pushed
    sync_error TEXT,                   -- last push failure for this row, cleared on success
    sync_attempts INTEGER NOT NULL DEFAULT 0, -- pushes that failed in a row; each waits longer before the next
    last_attempt_at TEXT,              -- when the last failed push was (SQLite UTC)
    group_id TEXT,                     -- rows that are copies of one event on different calendars share this
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(account_id, remote_calendar_id, remote_event_id)
);

CREATE INDEX IF NOT EXISTS idx_events_start_time ON events(start_time);

-- A repeating event made here. Its occurrences are ordinary event rows (series_id + occurrence), so syncing,
-- editing one of them and conflict handling work as for any other event. This row holds the rule and what
-- is needed to extend the series as time passes.
CREATE TABLE IF NOT EXISTS event_series (
    id TEXT PRIMARY KEY,
    rule TEXT NOT NULL,                -- RRULE-style text, e.g. FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=10
    tz TEXT NOT NULL,                  -- IANA zone the rule is expanded in, so 9am stays 9am across DST
    all_day INTEGER NOT NULL DEFAULT 0,
    first_start TEXT NOT NULL,         -- local wall time of the first occurrence: YYYY-MM-DDTHH:MM:SS, or YYYY-MM-DD
    duration INTEGER NOT NULL,         -- minutes for a timed event, days for an all-day one
    title TEXT NOT NULL,
    description TEXT,
    color TEXT,
    calendar_ids TEXT NOT NULL DEFAULT '[]',  -- JSON list of synced_calendars.id every occurrence goes on
    profile_ids TEXT NOT NULL DEFAULT '[]',   -- JSON list of profiles.id the occurrences are for
    skipped TEXT NOT NULL DEFAULT '[]',       -- JSON list of occurrences deleted one at a time
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS profiles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    icon TEXT,                         -- icon name, NULL = show the name's first letter
    color TEXT NOT NULL,               -- #rrggbb, also used for events of the linked calendars
    birth_date TEXT,                   -- YYYY-MM-DD
    is_multiple INTEGER NOT NULL DEFAULT 0,  -- a profile for several people (a family): see profile_shared_calendars
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- A calendar belongs to at most one profile (the primary key enforces it), so an
-- event's color is never ambiguous. Deleting either side removes the link.
CREATE TABLE IF NOT EXISTS profile_calendars (
    synced_calendar_id INTEGER PRIMARY KEY REFERENCES synced_calendars(id) ON DELETE CASCADE,
    profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_profile_calendars_profile ON profile_calendars(profile_id);

-- Calendars a multiple-user profile (a family) can send its events to, though they belong to other profiles.
-- They are not "owned": a calendar's events keep the color of the profile that owns it (profile_calendars).
CREATE TABLE IF NOT EXISTS profile_shared_calendars (
    profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    synced_calendar_id INTEGER NOT NULL REFERENCES synced_calendars(id) ON DELETE CASCADE,
    PRIMARY KEY (profile_id, synced_calendar_id)
);

-- Who an event was made for, as chosen in the event form. When an event has rows here they decide its
-- color (several profiles split it); events without any (pulled from a calendar) get the color of the
-- profile that owns their calendar. `position` keeps the order they were picked in.
CREATE TABLE IF NOT EXISTS event_profiles (
    event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    position INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (event_id, profile_id)
);

CREATE INDEX IF NOT EXISTS idx_event_profiles_profile ON event_profiles(profile_id);

CREATE TABLE IF NOT EXISTS profile_settings (
    profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    value TEXT NOT NULL,               -- JSON-encoded
    PRIMARY KEY (profile_id, key)
);

-- Chores and routines. A task belongs to one profile. Making a task for several profiles makes one row per
-- profile, all sharing a group_id, so each copy can be edited for just that person or for the whole group.
-- A task (chore or routine) with no profile, and no list, is on the shared "up for grabs" list: whoever completes it gets its stars.
-- A chore with list = 'honey_do' (and no profile) is on the honey do list instead. Its `season` makes it come back
-- every year in that season (seasons.py); with no season it is a one off, which works like any other chore.
-- A routine falls in a morning / afternoon / evening bucket; a chore stands alone and can have a start time.
-- `recurrence` is a rule text from recurrence.py (NULL = happens once, and carries over each day until done).
CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id TEXT NOT NULL,
    profile_id INTEGER REFERENCES profiles(id) ON DELETE CASCADE,  -- NULL = on the up for grabs list
    title TEXT NOT NULL,
    emoji TEXT,
    kind TEXT NOT NULL,                -- 'chore' | 'routine'
    bucket TEXT,                       -- 'morning' | 'afternoon' | 'evening' (routines only)
    start_date TEXT NOT NULL,          -- YYYY-MM-DD, the first day it is due
    start_time TEXT,                   -- HH:MM (chores only)
    stars INTEGER NOT NULL DEFAULT 0,  -- stars awarded each time it is completed
    recurrence TEXT,
    list TEXT,                         -- NULL (a profile's, or up for grabs) | 'honey_do'
    season TEXT,                       -- 'spring' | 'summer' | 'fall' | 'winter' (honey do only; NULL = one off)
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_tasks_group ON tasks(group_id);
CREATE INDEX IF NOT EXISTS idx_tasks_profile ON tasks(profile_id);

-- One row each time a task is completed for a day. The unique key stops a double tap awarding twice.
CREATE TABLE IF NOT EXISTS task_completions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    day TEXT NOT NULL,                 -- YYYY-MM-DD the task was done for
    stars INTEGER NOT NULL DEFAULT 0,
    completed_by INTEGER REFERENCES profiles(id) ON DELETE SET NULL,  -- who did an up for grabs task
    completed_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (task_id, day)
);

-- Every change to a profile's stars: positive when earned, negative when spent (the rewards screen will add
-- those). A profile's balance is the sum of its rows. Deleting a task keeps the stars it already earned.
CREATE TABLE IF NOT EXISTS star_ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    amount INTEGER NOT NULL,
    reason TEXT NOT NULL,              -- 'task' | 'reward' | ...
    completion_id INTEGER REFERENCES task_completions(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_star_ledger_profile ON star_ledger(profile_id);

-- The notification center's list (blueprints/notifications.py). A notification with an action is clickable: the
-- frontend looks up action_type in its registered actions and runs it with action_data. Sending again with the
-- same `key` replaces the old row. Rows past expires_at are deleted when the list is read.
CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    key TEXT UNIQUE,                   -- optional, set by the sender to avoid duplicates
    title TEXT NOT NULL,
    description TEXT,
    action_type TEXT,                  -- name of a frontend action, e.g. 'show-today'; NULL = not clickable
    action_data TEXT,                  -- JSON handed to that action
    created_at TEXT NOT NULL,          -- ISO8601 UTC
    expires_at TEXT                    -- ISO8601 UTC; NULL = stays until the user dismisses it
);
"""


def get_db():
    conn = sqlite3.connect(DB_PATH, timeout=BUSY_TIMEOUT_SECONDS)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    # Safe with WAL (see init_db): a power cut can lose the last commit but never corrupts the file, and it saves
    # an fsync per commit, which matters on the Pi's SD card.
    conn.execute("PRAGMA synchronous = NORMAL")
    return conn


def _add_column(db, table, column, ddl):
    cols = [row["name"] for row in db.execute(f"PRAGMA table_info({table})")]
    if column not in cols:
        db.execute(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}")


def _drop_shared_tasks(db):
    """Tasks used to be one row shared by several profiles (task_profiles). They are one row per profile now, and
    the few test tasks made that way are simply wiped, along with their stars."""
    cols = [row["name"] for row in db.execute("PRAGMA table_info(tasks)")]
    if cols and "group_id" not in cols:
        for table in ("star_ledger", "task_completions", "task_profiles", "tasks"):
            db.execute(f"DROP TABLE IF EXISTS {table}")
        db.commit()


def _migrate_tasks(db):
    """Tasks made before the up for grabs list: a task could not be without a profile, and a completion did not
    record who did it. Existing tasks and completions are kept."""
    task_cols = {row["name"]: row for row in db.execute("PRAGMA table_info(tasks)")}
    if task_cols and task_cols["profile_id"]["notnull"]:
        # SQLite can't loosen a column, so the table is rebuilt. Foreign keys are switched off meanwhile, or
        # dropping the old table would delete every completion that points at it.
        db.commit()
        db.execute("PRAGMA foreign_keys=OFF")
        db.executescript(
            """
            BEGIN;
            CREATE TABLE tasks_new (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                group_id TEXT NOT NULL,
                profile_id INTEGER REFERENCES profiles(id) ON DELETE CASCADE,
                title TEXT NOT NULL,
                emoji TEXT,
                kind TEXT NOT NULL,
                bucket TEXT,
                start_date TEXT NOT NULL,
                start_time TEXT,
                stars INTEGER NOT NULL DEFAULT 0,
                recurrence TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            INSERT INTO tasks_new
                SELECT id, group_id, profile_id, title, emoji, kind, bucket, start_date, start_time, stars,
                       recurrence, created_at
                FROM tasks;
            DROP TABLE tasks;
            ALTER TABLE tasks_new RENAME TO tasks;
            COMMIT;
            """
        )
        db.execute("PRAGMA foreign_keys=ON")
    completion_cols = [row["name"] for row in db.execute("PRAGMA table_info(task_completions)")]
    if completion_cols and "completed_by" not in completion_cols:
        db.execute(
            "ALTER TABLE task_completions ADD COLUMN completed_by INTEGER REFERENCES profiles(id) ON DELETE SET NULL"
        )
        db.commit()


def init_db():
    db = get_db()
    # Write-ahead logging: readers never wait for a writer and a writer never waits for readers, so the background
    # sync doesn't stall page loads. It is saved in the file, so this only changes something the first time.
    # Back up with sqlite3's .backup (or copy calendar.db together with its -wal file), not calendar.db alone.
    db.execute("PRAGMA journal_mode = WAL")
    _drop_shared_tasks(db)
    _migrate_tasks(db)
    db.executescript(SCHEMA)

    # Migrations: CREATE TABLE IF NOT EXISTS won't add columns to tables that
    # already exist, so add anything newer than the oldest install explicitly.
    _add_column(db, "profiles", "is_multiple", "INTEGER NOT NULL DEFAULT 0")
    _add_column(db, "calendar_accounts", "sync_direction", "TEXT NOT NULL DEFAULT 'pull'")
    _add_column(db, "calendar_accounts", "scopes", "TEXT")
    _add_column(db, "synced_calendars", "access_role", "TEXT")
    _add_column(db, "synced_calendars", "remote_missing", "INTEGER NOT NULL DEFAULT 0")
    _add_column(db, "synced_calendars", "last_error", "TEXT")
    _add_column(db, "calendar_accounts", "status", "TEXT NOT NULL DEFAULT 'ok'")
    _add_column(db, "calendar_accounts", "last_error", "TEXT")
    _add_column(db, "calendar_accounts", "failing_since", "TEXT")
    _add_column(db, "calendar_accounts", "last_sync_at", "TEXT")
    _add_column(db, "calendar_accounts", "calendars_checked_at", "TEXT")
    _add_column(db, "events", "sync_attempts", "INTEGER NOT NULL DEFAULT 0")
    _add_column(db, "events", "last_attempt_at", "TEXT")
    _add_column(db, "events", "remote_etag", "TEXT")
    _add_column(db, "events", "remote_updated", "TEXT")
    _add_column(db, "events", "dirty", "INTEGER NOT NULL DEFAULT 0")
    _add_column(db, "events", "deleted", "INTEGER NOT NULL DEFAULT 0")
    _add_column(db, "events", "sync_error", "TEXT")
    _add_column(db, "events", "group_id", "TEXT")
    _add_column(db, "events", "series_id", "TEXT")
    _add_column(db, "events", "occurrence", "TEXT")
    _add_column(db, "events", "countdown", "INTEGER NOT NULL DEFAULT 0")  # shown in the header's countdown
    _add_column(db, "tasks", "list", "TEXT")  # 'honey_do' for the honey do list
    _add_column(db, "tasks", "season", "TEXT")  # the season a honey do chore comes back in
    _add_column(db, "event_series", "countdown", "INTEGER NOT NULL DEFAULT 0")  # the occurrence's original local start, kept if it is moved
    # Created after the migration so it works on old databases too.
    db.execute("CREATE INDEX IF NOT EXISTS idx_events_group ON events(group_id) WHERE group_id IS NOT NULL")
    db.execute("CREATE INDEX IF NOT EXISTS idx_events_dirty ON events(account_id) WHERE dirty = 1")
    db.execute("CREATE INDEX IF NOT EXISTS idx_events_series ON events(series_id) WHERE series_id IS NOT NULL")

    db.execute(
        "INSERT OR IGNORE INTO app_settings (key, value) VALUES ('auto_sync_enabled', '1')"
    )
    db.commit()
    db.close()