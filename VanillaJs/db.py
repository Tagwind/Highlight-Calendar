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
    sync_direction TEXT NOT NULL DEFAULT 'pull',  -- 'pull' | 'two_way' (two_way not yet implemented)
    UNIQUE(provider, email)
);

CREATE TABLE IF NOT EXISTS synced_calendars (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES calendar_accounts(id) ON DELETE CASCADE,
    calendar_id TEXT NOT NULL,        -- provider's own calendar id
    summary TEXT,
    color TEXT,
    sync_enabled INTEGER DEFAULT 1,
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
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- A calendar belongs to at most one profile (the primary key enforces it), so an
-- event's color is never ambiguous. Deleting either side removes the link.
CREATE TABLE IF NOT EXISTS profile_calendars (
    synced_calendar_id INTEGER PRIMARY KEY REFERENCES synced_calendars(id) ON DELETE CASCADE,
    profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_profile_calendars_profile ON profile_calendars(profile_id);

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


def init_db():
    db = get_db()
    db.executescript(SCHEMA)

    # Migration: sync_direction was added after calendar_accounts already
    # existed on some installs — CREATE TABLE IF NOT EXISTS won't add a
    # column to a table that's already there, so add it explicitly if missing.
    existing_cols = [row["name"] for row in db.execute("PRAGMA table_info(calendar_accounts)")]
    if "sync_direction" not in existing_cols:
        db.execute("ALTER TABLE calendar_accounts ADD COLUMN sync_direction TEXT NOT NULL DEFAULT 'pull'")

    db.execute(
        "INSERT OR IGNORE INTO app_settings (key, value) VALUES ('auto_sync_enabled', '1')"
    )
    db.commit()
    db.close()