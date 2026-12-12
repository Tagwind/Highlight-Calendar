"""
Shared SQLite connection helper.

If you already have a get_db() in your existing app.py, delete this file
and update the imports in blueprints/calendar_accounts.py to point at yours.
"""

import sqlite3

DB_PATH = "calendar.db"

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
    group_id TEXT,                     -- rows that are copies of one event on different calendars share this
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(account_id, remote_calendar_id, remote_event_id)
);

CREATE INDEX IF NOT EXISTS idx_events_start_time ON events(start_time);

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
"""


def get_db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def _add_column(db, table, column, ddl):
    cols = [row["name"] for row in db.execute(f"PRAGMA table_info({table})")]
    if column not in cols:
        db.execute(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}")


def init_db():
    db = get_db()
    db.executescript(SCHEMA)

    # Migrations: CREATE TABLE IF NOT EXISTS won't add columns to tables that
    # already exist, so add anything newer than the oldest install explicitly.
    _add_column(db, "profiles", "is_multiple", "INTEGER NOT NULL DEFAULT 0")
    _add_column(db, "calendar_accounts", "sync_direction", "TEXT NOT NULL DEFAULT 'pull'")
    _add_column(db, "calendar_accounts", "scopes", "TEXT")
    _add_column(db, "synced_calendars", "access_role", "TEXT")
    _add_column(db, "events", "remote_etag", "TEXT")
    _add_column(db, "events", "remote_updated", "TEXT")
    _add_column(db, "events", "dirty", "INTEGER NOT NULL DEFAULT 0")
    _add_column(db, "events", "deleted", "INTEGER NOT NULL DEFAULT 0")
    _add_column(db, "events", "sync_error", "TEXT")
    _add_column(db, "events", "group_id", "TEXT")
    # Created after the migration so it works on old databases too.
    db.execute("CREATE INDEX IF NOT EXISTS idx_events_group ON events(group_id) WHERE group_id IS NOT NULL")
    db.execute("CREATE INDEX IF NOT EXISTS idx_events_dirty ON events(account_id) WHERE dirty = 1")

    db.execute(
        "INSERT OR IGNORE INTO app_settings (key, value) VALUES ('auto_sync_enabled', '1')"
    )
    db.commit()
    db.close()