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
"""


def get_db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def init_db():
    db = get_db()
    db.executescript(SCHEMA)
    db.execute(
        "INSERT OR IGNORE INTO app_settings (key, value) VALUES ('auto_sync_enabled', '1')"
    )
    db.commit()
    db.close()