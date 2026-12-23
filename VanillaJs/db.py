"""
Shared SQLite connection helper and schema.
"""

import json
import logging
import os
import sqlite3
from datetime import datetime

# Next to this file unless CALENDAR_DB_PATH says otherwise, so starting the app from another folder (a systemd unit,
# a different shell) never makes a new, empty database.
DB_PATH = os.environ.get("CALENDAR_DB_PATH") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "calendar.db")
# How long a connection waits for another one to finish writing before giving up with "database is locked".
# The scheduler, background pushes and requests all write, so this has to be more than a moment.
BUSY_TIMEOUT_SECONDS = 15

logger = logging.getLogger(__name__)

# The schema as it stood when versioned migrations began: migration 1 (_v1_baseline) creates it. Don't change it;
# add a migration at the end of MIGRATIONS instead.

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

-- Every change to a profile's stars: positive when earned, negative when spent on a reward (reward_id, added by
-- migration 12). A profile's balance is the sum of its rows. Deleting a task keeps the stars it already earned.
CREATE TABLE IF NOT EXISTS star_ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    amount INTEGER NOT NULL,
    reason TEXT NOT NULL,              -- 'task' | 'reward' | 'manual' (given or taken away by hand) | 'word_game'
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


def schema_version(db):
    """The number of the last migration this database has had (0 = none: new, or from before migrations)."""
    return db.execute("PRAGMA user_version").fetchone()[0]


def _columns(db, table):
    # table_xinfo, not table_info: it also lists generated columns
    return {row["name"]: row for row in db.execute(f"PRAGMA table_xinfo({table})")}


def _add_column(db, table, column, ddl):
    if column not in _columns(db, table):
        db.execute(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}")


def _statements(script):
    """The SQL statements in a script, one by one."""
    statement = ""
    for line in script.splitlines(keepends=True):
        statement += line
        if sqlite3.complete_statement(statement):
            yield statement.strip()
            statement = ""


def _json_list(text):
    try:
        value = json.loads(text or "[]")
    except ValueError:
        return []
    return value if isinstance(value, list) else []


# ---------------------------------------------------------------------------
# Migrations
#
# Each one moves the database up one version (PRAGMA user_version), inside a transaction, so it is done fully or
# not at all. To change the schema, add a function at the end of MIGRATIONS; never edit one that has been released,
# since databases out there have already had it. SCHEMA above is the starting point (version 1) and stays frozen.
# ---------------------------------------------------------------------------

def _drop_shared_tasks(db):
    """Tasks used to be one row shared by several profiles (task_profiles). They are one row per profile now, and
    the few test tasks made that way are wiped, along with their stars (the backup taken first still has them)."""
    cols = _columns(db, "tasks")
    if cols and "group_id" not in cols:
        for table in ("star_ledger", "task_completions", "task_profiles", "tasks"):
            db.execute(f"DROP TABLE IF EXISTS {table}")


def _migrate_tasks(db):
    """Tasks made before the up for grabs list: a task could not be without a profile, and a completion did not
    record who did it. Existing tasks and completions are kept."""
    task_cols = _columns(db, "tasks")
    if task_cols and task_cols["profile_id"]["notnull"]:
        # SQLite can't loosen a column, so the table is rebuilt (foreign keys are off during this migration, or
        # dropping the old table would delete every completion that points at it)
        db.execute(
            """CREATE TABLE tasks_new (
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
            )"""
        )
        db.execute(
            """INSERT INTO tasks_new
               SELECT id, group_id, profile_id, title, emoji, kind, bucket, start_date, start_time, stars,
                      recurrence, created_at
               FROM tasks"""
        )
        db.execute("DROP TABLE tasks")
        db.execute("ALTER TABLE tasks_new RENAME TO tasks")
    completion_cols = _columns(db, "task_completions")
    if completion_cols and "completed_by" not in completion_cols:
        db.execute(
            "ALTER TABLE task_completions ADD COLUMN completed_by INTEGER REFERENCES profiles(id) ON DELETE SET NULL"
        )


def _v1_baseline(db):
    """Brings a database of any shape from before versioned migrations (or an empty one) to SCHEMA."""
    _drop_shared_tasks(db)
    _migrate_tasks(db)
    for statement in _statements(SCHEMA):  # not executescript: it would commit the migration's transaction
        db.execute(statement)
    # CREATE TABLE IF NOT EXISTS won't add columns to tables that already exist, so add anything newer than the
    # oldest install explicitly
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
    _add_column(db, "events", "occurrence", "TEXT")  # the occurrence's original local start, kept if it is moved
    _add_column(db, "events", "countdown", "INTEGER NOT NULL DEFAULT 0")  # shown in the header's countdown
    _add_column(db, "tasks", "list", "TEXT")  # 'honey_do' for the honey do list
    _add_column(db, "tasks", "season", "TEXT")  # the season a honey do chore comes back in
    _add_column(db, "event_series", "countdown", "INTEGER NOT NULL DEFAULT 0")
    db.execute("CREATE INDEX IF NOT EXISTS idx_events_group ON events(group_id) WHERE group_id IS NOT NULL")
    db.execute("CREATE INDEX IF NOT EXISTS idx_events_dirty ON events(account_id) WHERE dirty = 1")
    db.execute("CREATE INDEX IF NOT EXISTS idx_events_series ON events(series_id) WHERE series_id IS NOT NULL")
    db.execute("INSERT OR IGNORE INTO app_settings (key, value) VALUES ('auto_sync_enabled', '1')")


def _v2_event_calendar_link(db):
    """events.synced_calendar_id: the calendar a synced event is on, as a real foreign key. Removing a calendar
    then removes its events with it, and queries join on one indexed id instead of (account, provider's id).

    Triggers keep it filled in from (account_id, remote_calendar_id), which the code sets as before, so no
    insert or update can forget it. A calendar added later picks up events already stored for it."""
    _add_column(db, "events", "synced_calendar_id", "INTEGER REFERENCES synced_calendars(id) ON DELETE CASCADE")
    db.execute(
        """UPDATE events SET synced_calendar_id =
               (SELECT sc.id FROM synced_calendars sc
                 WHERE sc.account_id = events.account_id AND sc.calendar_id = events.remote_calendar_id)
           WHERE account_id IS NOT NULL"""
    )
    db.execute("CREATE INDEX idx_events_calendar ON events(synced_calendar_id) WHERE synced_calendar_id IS NOT NULL")
    link = """UPDATE events SET synced_calendar_id =
                  (SELECT sc.id FROM synced_calendars sc
                    WHERE sc.account_id = NEW.account_id AND sc.calendar_id = NEW.remote_calendar_id)
              WHERE id = NEW.id;"""
    db.execute(f"CREATE TRIGGER events_calendar_on_insert AFTER INSERT ON events BEGIN {link} END")
    db.execute(
        f"CREATE TRIGGER events_calendar_on_move AFTER UPDATE OF account_id, remote_calendar_id ON events "
        f"BEGIN {link} END"
    )
    db.execute(
        """CREATE TRIGGER synced_calendars_link_events AFTER INSERT ON synced_calendars BEGIN
               UPDATE events SET synced_calendar_id = NEW.id
                WHERE account_id = NEW.account_id AND remote_calendar_id = NEW.calendar_id;
           END"""
    )


def _v3_series_links(db):
    """A repeating event's calendars and profiles move from JSON lists to tables with foreign keys, so deleting a
    calendar or a profile takes it off every series by itself."""
    db.execute(
        """CREATE TABLE event_series_calendars (
               series_id TEXT NOT NULL REFERENCES event_series(id) ON DELETE CASCADE,
               synced_calendar_id INTEGER NOT NULL REFERENCES synced_calendars(id) ON DELETE CASCADE,
               position INTEGER NOT NULL DEFAULT 0,
               PRIMARY KEY (series_id, synced_calendar_id)
           )"""
    )
    db.execute("CREATE INDEX idx_series_calendars_calendar ON event_series_calendars(synced_calendar_id)")
    db.execute(
        """CREATE TABLE event_series_profiles (
               series_id TEXT NOT NULL REFERENCES event_series(id) ON DELETE CASCADE,
               profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
               position INTEGER NOT NULL DEFAULT 0,
               PRIMARY KEY (series_id, profile_id)
           )"""
    )
    db.execute("CREATE INDEX idx_series_profiles_profile ON event_series_profiles(profile_id)")
    # Whether the series was made for calendars. It stays 1 when they have all been removed since, so the series
    # stops instead of quietly carrying on as local events.
    _add_column(db, "event_series", "uses_calendars", "INTEGER NOT NULL DEFAULT 0")

    for series in db.execute("SELECT id, calendar_ids, profile_ids FROM event_series").fetchall():
        calendars = _json_list(series["calendar_ids"])
        db.execute("UPDATE event_series SET uses_calendars=? WHERE id=?", (int(bool(calendars)), series["id"]))
        for position, cid in enumerate(calendars):
            db.execute(
                """INSERT OR IGNORE INTO event_series_calendars (series_id, synced_calendar_id, position)
                   SELECT ?, id, ? FROM synced_calendars WHERE id=?""",
                (series["id"], position, cid),
            )
        for position, pid in enumerate(_json_list(series["profile_ids"])):
            db.execute(
                """INSERT OR IGNORE INTO event_series_profiles (series_id, profile_id, position)
                   SELECT ?, id, ? FROM profiles WHERE id=?""",
                (series["id"], position, pid),
            )
    # Older SQLite (before 3.35, e.g. Raspberry Pi OS Bullseye) can't drop a column. The JSON columns are then just
    # left behind: nothing reads them, and they have defaults, so inserts don't need them.
    if sqlite3.sqlite_version_info >= (3, 35, 0):
        db.execute("ALTER TABLE event_series DROP COLUMN calendar_ids")
        db.execute("ALTER TABLE event_series DROP COLUMN profile_ids")


def _v4_utc_times(db):
    """start_utc / end_utc: an event's times as UTC text that sorts and compares correctly, whatever form they were
    stored in ("Z", "-06:00" offsets, plain dates). Worked out by SQLite (not stored), and indexed, so a month's
    events are found without converting every row's times on each query."""
    db.execute("ALTER TABLE events ADD COLUMN start_utc TEXT GENERATED ALWAYS AS (datetime(start_time)) VIRTUAL")
    db.execute("ALTER TABLE events ADD COLUMN end_utc TEXT GENERATED ALWAYS AS (datetime(end_time)) VIRTUAL")
    db.execute("DROP INDEX IF EXISTS idx_events_start_time")  # on the raw text, which nothing sorts by any more
    db.execute("CREATE INDEX idx_events_start_utc ON events(start_utc)")
    db.execute("CREATE INDEX idx_events_countdown ON events(end_utc) WHERE countdown = 1")


def _v5_checks(db):
    """CHECK constraints on the columns that only take a few values, so a bug can't store one that the code would
    then trip over. SQLite can only add them by rebuilding the table. Any value that wouldn't pass is first set to
    the nearest one that does (the app has never written such values, so this should change nothing)."""
    db.execute("UPDATE calendar_accounts SET sync_direction='pull' WHERE sync_direction NOT IN ('pull', 'two_way')")
    db.execute("UPDATE calendar_accounts SET status='error' WHERE status NOT IN ('ok', 'error', 'needs_reconnect')")
    db.execute(
        """CREATE TABLE calendar_accounts_new (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               provider TEXT NOT NULL,
               email TEXT NOT NULL,
               access_token TEXT NOT NULL,
               refresh_token TEXT NOT NULL,
               expiry TEXT NOT NULL,
               sync_direction TEXT NOT NULL DEFAULT 'pull' CHECK (sync_direction IN ('pull', 'two_way')),
               scopes TEXT,
               status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'error', 'needs_reconnect')),
               last_error TEXT,
               failing_since TEXT,
               last_sync_at TEXT,
               calendars_checked_at TEXT,
               UNIQUE(provider, email)
           )"""
    )
    _copy_table(db, "calendar_accounts")

    db.execute("UPDATE tasks SET kind='chore' WHERE kind NOT IN ('chore', 'routine')")
    db.execute("UPDATE tasks SET list=NULL WHERE list <> 'honey_do'")
    db.execute("UPDATE tasks SET kind='chore' WHERE list = 'honey_do'")
    db.execute("UPDATE tasks SET bucket=NULL WHERE kind = 'chore'")
    db.execute(
        "UPDATE tasks SET bucket='morning' WHERE kind = 'routine' AND bucket NOT IN ('morning', 'afternoon', 'evening')"
    )
    db.execute("UPDATE tasks SET bucket='morning' WHERE kind = 'routine' AND bucket IS NULL")
    db.execute(
        """UPDATE tasks SET season=NULL
           WHERE list IS NOT 'honey_do' OR season NOT IN ('spring', 'summer', 'fall', 'winter')"""
    )
    db.execute("UPDATE tasks SET stars=0 WHERE stars < 0")
    db.execute(
        """CREATE TABLE tasks_new (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               group_id TEXT NOT NULL,
               profile_id INTEGER REFERENCES profiles(id) ON DELETE CASCADE,
               title TEXT NOT NULL,
               emoji TEXT,
               kind TEXT NOT NULL CHECK (kind IN ('chore', 'routine')),
               bucket TEXT CHECK (CASE kind WHEN 'routine' THEN bucket IN ('morning', 'afternoon', 'evening')
                                            ELSE bucket IS NULL END),
               start_date TEXT NOT NULL,
               start_time TEXT,
               stars INTEGER NOT NULL DEFAULT 0 CHECK (stars >= 0),
               recurrence TEXT,
               -- not also "and no profile": moving a group to the honey do list updates its rows before it
               -- removes the profile copies (blueprints/tasks.py update_task)
               list TEXT CHECK (list IS NULL OR (list = 'honey_do' AND kind = 'chore')),
               season TEXT CHECK (season IS NULL
                                  OR (list = 'honey_do' AND season IN ('spring', 'summer', 'fall', 'winter'))),
               created_at TEXT NOT NULL DEFAULT (datetime('now'))
           )"""
    )
    _copy_table(db, "tasks")
    db.execute("CREATE INDEX idx_tasks_group ON tasks(group_id)")
    db.execute("CREATE INDEX idx_tasks_profile ON tasks(profile_id)")


def _v6_provider_auth(db):
    """Accounts that don't sign in with OAuth (a CalDAV server with a username and app password, a calendar
    subscription link): auth_type says which kind an account is, and `credentials` holds what a form-based one
    signed in with (encrypted JSON, like the tokens). The OAuth columns become optional, required only for OAuth.
    `email` stays the account's name as shown, which for a non-OAuth account need not be an email address.

    Calendars get what incremental pulls need: sync_cursor, the provider's marker for "changes since the last
    pull" (see CalendarProvider.list_changes), and full_pull_at, when every event was last fetched."""
    db.execute(
        """CREATE TABLE calendar_accounts_new (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               provider TEXT NOT NULL,
               email TEXT NOT NULL,
               auth_type TEXT NOT NULL DEFAULT 'oauth' CHECK (auth_type IN ('oauth', 'form')),
               access_token TEXT,
               refresh_token TEXT,
               expiry TEXT,
               credentials TEXT,
               sync_direction TEXT NOT NULL DEFAULT 'pull' CHECK (sync_direction IN ('pull', 'two_way')),
               scopes TEXT,
               status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'error', 'needs_reconnect')),
               last_error TEXT,
               failing_since TEXT,
               last_sync_at TEXT,
               calendars_checked_at TEXT,
               UNIQUE(provider, email),
               CHECK (auth_type <> 'oauth'
                      OR (access_token IS NOT NULL AND refresh_token IS NOT NULL AND expiry IS NOT NULL)),
               CHECK (auth_type <> 'form' OR credentials IS NOT NULL)
           )"""
    )
    columns = ", ".join(name for name in _columns(db, "calendar_accounts"))
    db.execute(f"INSERT INTO calendar_accounts_new ({columns}) SELECT {columns} FROM calendar_accounts")
    db.execute("DROP TABLE calendar_accounts")
    db.execute("ALTER TABLE calendar_accounts_new RENAME TO calendar_accounts")
    _add_column(db, "synced_calendars", "sync_cursor", "TEXT")
    _add_column(db, "synced_calendars", "full_pull_at", "TEXT")


def _v7_event_reminders(db):
    """Reminders: reminder_minutes is how long before an event starts its reminder goes off (NULL = no reminder),
    shown as a dialog on this device and sent to the event's calendars as a popup reminder. At most 4 weeks, as
    Google allows.

    reminder_pushed is 1 while the provider holds this app's reminder for the event. Turning the reminder off then
    hands the event back to its calendar's default reminders. An event this app never set a reminder on is left
    alone, so reminders someone added at the provider aren't wiped by an edit made here."""
    check = "CHECK (reminder_minutes IS NULL OR reminder_minutes BETWEEN 0 AND 40320)"
    db.execute(f"ALTER TABLE events ADD COLUMN reminder_minutes INTEGER {check}")
    db.execute("ALTER TABLE events ADD COLUMN reminder_pushed INTEGER NOT NULL DEFAULT 0")
    db.execute(f"ALTER TABLE event_series ADD COLUMN reminder_minutes INTEGER {check}")
    db.execute("CREATE INDEX idx_events_reminder ON events(start_utc) WHERE reminder_minutes IS NOT NULL")


def _v8_chosen_calendars(db):
    """synced_calendars.chosen: the calendar was picked in the connect wizard. Only chosen calendars are listed in
    Settings (and anywhere else calendars are picked from); the others in the account are kept out of sight, and
    ones the provider adds later come in unchosen. A calendar that is syncing, or has events here, counts as chosen.

    Also starts every calendar over with a full pull, so events pulled before their calendar's default reminders
    were read pick them up on the next sync."""
    db.execute("ALTER TABLE synced_calendars ADD COLUMN chosen INTEGER NOT NULL DEFAULT 0")
    db.execute(
        """UPDATE synced_calendars SET chosen = 1
           WHERE sync_enabled = 1 OR EXISTS (SELECT 1 FROM events e WHERE e.synced_calendar_id = synced_calendars.id)"""
    )
    db.execute("UPDATE synced_calendars SET sync_cursor = NULL")


def _v9_pending_events(db):
    """pending_events: events the AI found (in a photo now, in an email later) waiting for someone to check them.
    Saved as soon as they are found, so closing the app mid-scan loses nothing. Adding one to the calendar or
    dismissing it deletes its row. batch_id groups the events found together (one photo, one email). Dates are
    YYYY-MM-DD and times HH:MM, local to the calendar, as the AI gave them (see ai_event_pipeline.clean_events)."""
    db.execute(
        """CREATE TABLE pending_events (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               batch_id TEXT NOT NULL,
               source TEXT NOT NULL,              -- 'photo' | 'email' | ...
               source_detail TEXT,                -- e.g. who sent the email
               title TEXT NOT NULL CHECK (title <> ''),
               date TEXT NOT NULL,
               end_date TEXT,
               start_time TEXT,
               end_time TEXT,
               location TEXT,
               notes TEXT,
               created_at TEXT NOT NULL           -- ISO8601 UTC
           )"""
    )
    db.execute("CREATE INDEX idx_pending_events_created ON pending_events(created_at)")


def _v10_pending_profiles(db):
    """pending_events.profile_ids: who a found event is for, as a JSON list of profile ids (NULL = not said). Hermes
    fills it from names listed in an email's subject; the event form starts with those profiles chosen."""
    db.execute("ALTER TABLE pending_events ADD COLUMN profile_ids TEXT")


def _v11_primary_calendars(db):
    """is_primary on a profile's calendar links (its own and, for a multiple-user profile, shared ones): choosing the
    profile in the event form ticks its primary calendars straight away."""
    for table in ("profile_calendars", "profile_shared_calendars"):
        db.execute(f"ALTER TABLE {table} ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1))")


def _v12_rewards(db):
    """rewards: things a profile saves its stars up for. A reward made for several profiles is one row each, with
    nothing linking them, so each is edited on its own. Redeeming one spends its stars (a negative star_ledger row
    with reward_id set) and sets redeemed_at; from then on it is read only. Deleting a reward keeps what was spent."""
    db.execute(
        """CREATE TABLE rewards (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
               title TEXT NOT NULL CHECK (title <> ''),
               emoji TEXT,
               stars INTEGER NOT NULL CHECK (stars >= 1),  -- what it costs
               redeemed_at TEXT,                          -- ISO8601 UTC; NULL = not redeemed yet
               created_at TEXT NOT NULL DEFAULT (datetime('now'))
           )"""
    )
    db.execute("CREATE INDEX idx_rewards_profile ON rewards(profile_id)")
    db.execute("ALTER TABLE star_ledger ADD COLUMN reward_id INTEGER REFERENCES rewards(id) ON DELETE SET NULL")


def _v13_lists(db):
    """lists and list_items: the lists screen. standard names the two lists that always exist ('groceries',
    'todos'); they can't be deleted, only cleared. An item is open until done is set (completed_at says when), and
    unticking it puts it back."""
    db.execute(
        """CREATE TABLE lists (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               name TEXT NOT NULL CHECK (name <> ''),
               color TEXT NOT NULL,                       -- #rrggbb
               standard TEXT UNIQUE,                      -- 'groceries' | 'todos'; NULL = made by the user
               created_at TEXT NOT NULL DEFAULT (datetime('now'))
           )"""
    )
    db.execute(
        """CREATE TABLE list_items (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
               text TEXT NOT NULL CHECK (text <> ''),
               done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
               completed_at TEXT,                         -- ISO8601 UTC; NULL while open
               created_at TEXT NOT NULL DEFAULT (datetime('now'))
           )"""
    )
    db.execute("CREATE INDEX idx_list_items_list ON list_items(list_id)")
    db.execute(
        "INSERT INTO lists (name, color, standard) VALUES "
        "('Groceries', '#65a30d', 'groceries'), ('To-Dos', '#2563eb', 'todos')"
    )


def _v14_major_events(db):
    """major_events: the dates the home screen counts down to. kind 'holiday' is one from holidays.py (holiday holds
    its key; its date comes from the rule there), 'birthday' is a profile's birthday (profile_id; the name and date
    come from the profile, and the row is made when the profile first has a birth date), 'custom' is one the user
    added (name, date, and yearly when it comes back every year). Removing a holiday or birthday hides it (hidden), so
    it doesn't come back and can be restored; a custom one is deleted. Starts with the US holidays."""
    db.execute(
        """CREATE TABLE major_events (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               kind TEXT NOT NULL CHECK (kind IN ('holiday', 'birthday', 'custom')),
               holiday TEXT UNIQUE,                        -- holidays.py key; kind 'holiday' only
               profile_id INTEGER UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,  -- kind 'birthday' only
               name TEXT,                                  -- kind 'custom' only
               emoji TEXT,                                 -- kind 'custom' only; NULL = the default
               date TEXT,                                  -- YYYY-MM-DD; kind 'custom' only
               yearly INTEGER NOT NULL DEFAULT 0 CHECK (yearly IN (0, 1)),
               hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
               created_at TEXT NOT NULL DEFAULT (datetime('now')),
               CHECK (kind <> 'holiday' OR holiday IS NOT NULL),
               CHECK (kind <> 'birthday' OR profile_id IS NOT NULL),
               CHECK (kind <> 'custom' OR (name <> '' AND date IS NOT NULL))
           )"""
    )
    # The holidays as they were when this migration was written, so it stays the same if holidays.py grows
    for key in (
        "new_years_day", "mlk_day", "valentines_day", "presidents_day", "st_patricks_day", "easter", "mothers_day",
        "memorial_day", "fathers_day", "juneteenth", "independence_day", "labor_day", "halloween", "veterans_day",
        "thanksgiving", "christmas_eve", "christmas", "new_years_eve",
    ):
        db.execute("INSERT INTO major_events (kind, holiday) VALUES ('holiday', ?)", (key,))


def _v15_meals(db):
    """recipes and meals: the meal planner. A recipe is kept in the recipe box (typed in, or read from a web page or
    a photo by recipe_import.py); ingredients and steps are JSON lists of strings. A meal is one thing planned for a
    day and slot; it may point at a recipe, and keeps its own title so it stays on the plan if the recipe is
    deleted."""
    db.execute(
        """CREATE TABLE recipes (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               title TEXT NOT NULL CHECK (title <> ''),
               description TEXT,
               ingredients TEXT NOT NULL DEFAULT '[]',   -- JSON list of strings
               steps TEXT NOT NULL DEFAULT '[]',         -- JSON list of strings
               servings TEXT,                            -- as written: "4", "Makes 24 cookies"
               prep_minutes INTEGER CHECK (prep_minutes IS NULL OR prep_minutes >= 0),
               cook_minutes INTEGER CHECK (cook_minutes IS NULL OR cook_minutes >= 0),
               image_url TEXT,
               source_url TEXT,                          -- the web page it was read from
               source TEXT NOT NULL DEFAULT 'manual',    -- 'manual' | 'url' | 'photo' | 'email' | 'chat'
               source_detail TEXT,                       -- e.g. who emailed it
               notes TEXT,
               created_at TEXT NOT NULL DEFAULT (datetime('now')),
               updated_at TEXT NOT NULL DEFAULT (datetime('now'))
           )"""
    )
    db.execute(
        """CREATE TABLE meals (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               date TEXT NOT NULL,                       -- YYYY-MM-DD
               slot TEXT NOT NULL CHECK (slot IN ('breakfast', 'lunch', 'dinner', 'snack')),
               title TEXT NOT NULL CHECK (title <> ''),
               recipe_id INTEGER REFERENCES recipes(id) ON DELETE SET NULL,
               notes TEXT,
               created_at TEXT NOT NULL DEFAULT (datetime('now'))
           )"""
    )
    db.execute("CREATE INDEX idx_meals_date ON meals(date)")
    db.execute("CREATE INDEX idx_meals_recipe ON meals(recipe_id)")


def _v16_recipe_categories(db):
    """recipes.category: the recipe box's section (breakfast, lunch, dinner, snack, dessert), or null for none."""
    db.execute(
        "ALTER TABLE recipes ADD COLUMN category TEXT "
        "CHECK (category IS NULL OR category IN ('breakfast', 'lunch', 'dinner', 'snack', 'dessert'))"
    )


def _v17_pending_recipes(db):
    """pending_recipes: recipes read from a web page, pasted text or a photo (or sent by Hermes), waiting for someone
    to check them (blueprints/pending_recipes.py). draft is the recipe as recipe_import.clean_draft shapes it, as
    JSON, changes made so far included."""
    db.execute(
        """CREATE TABLE pending_recipes (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               draft TEXT NOT NULL,                      -- JSON: the recipe as the form edits it
               source TEXT NOT NULL,                     -- 'url' | 'photo' | 'email' | 'chat' | 'manual'
               source_detail TEXT,                       -- e.g. who emailed it
               created_at TEXT NOT NULL DEFAULT (datetime('now')),
               updated_at TEXT NOT NULL DEFAULT (datetime('now'))
           )"""
    )


def _v18_word_game(db):
    """word_game_wins: who solved the daily word game on which day (blueprints/word_game.py), and the stars it gave
    them (a 'word_game' star_ledger row each). One row per profile per day, so the stars can't be claimed twice."""
    db.execute(
        """CREATE TABLE word_game_wins (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               day TEXT NOT NULL,                                -- YYYY-MM-DD, the puzzle's day
               profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
               guesses INTEGER NOT NULL CHECK (guesses BETWEEN 1 AND 6),
               stars INTEGER NOT NULL CHECK (stars >= 1),
               created_at TEXT NOT NULL DEFAULT (datetime('now')),
               UNIQUE (day, profile_id)
           )"""
    )


def _v19_word_game_per_profile(db):
    """word_games: the daily word game is played by one profile at a time, each with its own word (blueprints/
    word_game.py). One row per profile per day holds the word, the guesses so far and how it ended, so a game can be
    picked up on any screen and can't be played twice. Replaces word_game_wins (a shared game, never used: its
    stars, if any, stay in star_ledger)."""
    db.execute("DROP TABLE word_game_wins")
    db.execute(
        """CREATE TABLE word_games (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               day TEXT NOT NULL,                                -- YYYY-MM-DD in the calendar's time zone
               profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
               kids INTEGER NOT NULL DEFAULT 0 CHECK (kids IN (0, 1)),  -- played with the kids' word list
               answer TEXT NOT NULL,
               guesses TEXT NOT NULL DEFAULT '[]',               -- JSON list of the words guessed, in order
               status TEXT NOT NULL DEFAULT 'playing' CHECK (status IN ('playing', 'won', 'lost')),
               stars INTEGER NOT NULL DEFAULT 0 CHECK (stars >= 0),
               started_at TEXT NOT NULL DEFAULT (datetime('now')),
               finished_at TEXT,
               UNIQUE (day, profile_id)
           )"""
    )
    db.execute("CREATE INDEX idx_word_games_profile ON word_games(profile_id, day)")


def _v20_word_game_difficulty(db):
    """The Daily Word has three difficulties instead of a kids' version: easy (3-letter words), medium (4-letter, what
    the kids' version was) and hard (5-letter, the regular game). word_games gets a difficulty column, filled in from
    kids (which is left in place, no longer used), and a profile's 'word_game_kids' setting becomes
    'word_game_difficulty'."""
    db.execute(
        "ALTER TABLE word_games ADD COLUMN difficulty TEXT NOT NULL DEFAULT 'hard' "
        "CHECK (difficulty IN ('easy', 'medium', 'hard'))"
    )
    db.execute("UPDATE word_games SET difficulty = CASE WHEN kids = 1 THEN 'medium' ELSE 'hard' END")
    db.execute(
        """INSERT OR REPLACE INTO profile_settings (profile_id, key, value)
           SELECT profile_id, 'word_game_difficulty', '"medium"' FROM profile_settings
           WHERE key = 'word_game_kids' AND value = 'true'"""
    )
    db.execute("DELETE FROM profile_settings WHERE key = 'word_game_kids'")


def _v21_meal_plans(db):
    """Plan with AI (blueprints/meal_plans.py). meals.suggested marks a meal Hermes suggested, shown apart on the
    plan until someone keeps it (or removes it). meal_plan_requests: each request sent to Hermes, with what was asked
    (criteria, JSON) and how it ended: 'sent' while Hermes works on it, then 'done' or 'failed' (message says why)."""
    db.execute("ALTER TABLE meals ADD COLUMN suggested INTEGER NOT NULL DEFAULT 0 CHECK (suggested IN (0, 1))")
    db.execute(
        """CREATE TABLE meal_plan_requests (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               criteria TEXT NOT NULL,                   -- JSON: days, slots, recipes_only, avoid_repeats, notes
               status TEXT NOT NULL DEFAULT 'sent' CHECK (status IN ('sent', 'done', 'failed')),
               message TEXT,                             -- why it failed, or what Hermes said about its picks
               suggested INTEGER NOT NULL DEFAULT 0,     -- how many meals it suggested
               created_at TEXT NOT NULL DEFAULT (datetime('now')),
               finished_at TEXT
           )"""
    )


def _v22_setup_complete(db):
    """app_settings.setup_complete = '1' once the first-run setup wizard is finished or skipped. A database already
    in use when this arrives counts as set up, so the wizard only greets new installs: one with any profile, event,
    calendar account, task or list item (a new database has none of these)."""
    used = db.execute(
        """SELECT EXISTS (SELECT 1 FROM profiles) OR EXISTS (SELECT 1 FROM events)
               OR EXISTS (SELECT 1 FROM calendar_accounts) OR EXISTS (SELECT 1 FROM tasks)
               OR EXISTS (SELECT 1 FROM list_items)"""
    ).fetchone()[0]
    if used:
        db.execute("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('setup_complete', '1')")


def _v23_retired_profile_icons(db):
    """The DiceBear profile icons (bots1-7, clay1-5, skyline1-5, sprout1-5) were replaced by new ones. A profile
    still set to one of them shows the first letter of its name instead, as if no icon was chosen."""
    old = [f"bots{i}" for i in range(1, 8)] + [f"{s}{i}" for s in ("clay", "skyline", "sprout") for i in range(1, 6)]
    db.execute(f"UPDATE profiles SET icon = NULL WHERE icon IN ({', '.join('?' * len(old))})", old)


def _v24_recipe_images(db):
    """recipe_images: recipe pictures kept in the database (recipe_pictures.py), so they are in the backups and
    outlive a site that takes its picture down. One is a shrunk JPEG: of the recipe's image_url (from_url says
    which address it was made from) or of the photo a recipe was read from (from_url NULL). recipes.image_id is the
    recipe's picture; a draft waiting for review (pending_recipes.draft) may name one too."""
    db.execute(
        """CREATE TABLE IF NOT EXISTS recipe_images (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               data BLOB NOT NULL,                       -- a JPEG
               from_url TEXT,                            -- the picture's web address; NULL for a photo
               created_at TEXT NOT NULL DEFAULT (datetime('now'))
           )"""
    )
    if "image_id" not in _columns(db, "recipes"):
        db.execute("ALTER TABLE recipes ADD COLUMN image_id INTEGER REFERENCES recipe_images(id) ON DELETE SET NULL")


def _copy_table(db, table):
    """The rest of a table rebuild: copy every row into {table}_new by column name (columns added by ALTER TABLE
    sit in a different order), then swap it in. Needs foreign keys off, or dropping the old table would cascade."""
    columns = ", ".join(name for name in _columns(db, f"{table}_new"))
    db.execute(f"INSERT INTO {table}_new ({columns}) SELECT {columns} FROM {table}")
    db.execute(f"DROP TABLE {table}")
    db.execute(f"ALTER TABLE {table}_new RENAME TO {table}")


# (migration, whether it rebuilds tables and so needs foreign keys off). The version a database is at after a
# migration is its position here, counted from 1.
MIGRATIONS = (
    (_v1_baseline, True),
    (_v2_event_calendar_link, False),
    (_v3_series_links, False),
    (_v4_utc_times, False),
    (_v5_checks, True),
    (_v6_provider_auth, True),
    (_v7_event_reminders, False),
    (_v8_chosen_calendars, False),
    (_v9_pending_events, False),
    (_v10_pending_profiles, False),
    (_v11_primary_calendars, False),
    (_v12_rewards, False),
    (_v13_lists, False),
    (_v14_major_events, False),
    (_v15_meals, False),
    (_v16_recipe_categories, False),
    (_v17_pending_recipes, False),
    (_v18_word_game, False),
    (_v19_word_game_per_profile, False),
    (_v20_word_game_difficulty, False),
    (_v21_meal_plans, False),
    (_v22_setup_complete, False),
    (_v23_retired_profile_icons, False),
    (_v24_recipe_images, False),
)

# Generated columns (_v4_utc_times) need SQLite 3.31 (Raspberry Pi OS Bullseye has 3.34).
MIN_SQLITE = (3, 31, 0)


# Copies taken before migrations kept next to the database; older ones are deleted. The nightly backups
# (blueprints/backups.py) are the real safety net; these cover an upgrade that goes wrong.
KEEP_MIGRATION_BACKUPS = 5


def _backup(db, version):
    """A copy of the whole database (WAL included) next to it, before migrations change it."""
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    path = f"{DB_PATH}.v{version}-{stamp}.bak"
    target = sqlite3.connect(path)
    try:
        db.backup(target)
    finally:
        target.close()
    _prune_migration_backups()
    return path


def _prune_migration_backups():
    folder, name = os.path.split(DB_PATH)
    prefix = name + ".v"
    try:
        found = [os.path.join(folder or ".", f) for f in os.listdir(folder or ".")
                 if f.startswith(prefix) and f.endswith(".bak")]
    except OSError:
        return
    for old in sorted(found, key=os.path.getmtime, reverse=True)[KEEP_MIGRATION_BACKUPS:]:
        try:
            os.remove(old)
        except OSError:
            logger.warning("Couldn't delete the old migration backup %s", old)


def _foreign_key_problems(db):
    return {tuple(row) for row in db.execute("PRAGMA foreign_key_check")}


def _run_migration(db, number, migration, rebuilds):
    if rebuilds:
        db.execute("PRAGMA foreign_keys = OFF")  # has no effect inside a transaction, so it is set first
    try:
        # IMMEDIATE: takes the write lock now, so a second process starting at the same moment waits here and
        # then sees the migration already done
        db.execute("BEGIN IMMEDIATE")
        try:
            if schema_version(db) >= number:
                db.execute("ROLLBACK")
                return
            before = _foreign_key_problems(db) if rebuilds else set()
            migration(db)
            if rebuilds and (new := _foreign_key_problems(db) - before):
                raise RuntimeError(f"Migration {number} would break foreign keys: {sorted(new)[:5]}")
            db.execute(f"PRAGMA user_version = {number}")
            db.execute("COMMIT")
        except BaseException:
            db.execute("ROLLBACK")
            raise
    finally:
        if rebuilds:
            db.execute("PRAGMA foreign_keys = ON")


def migrate(db):
    """Runs the migrations this database hasn't had yet, after backing it up. Returns the backup's path (None when
    nothing needed doing, or the database was new)."""
    target = len(MIGRATIONS)
    version = schema_version(db)
    if version > target:
        raise RuntimeError(
            f"{DB_PATH} is at schema version {version}, but this code only knows up to {target}: "
            "it was used by a newer version of the app. Update the app, or restore a backup."
        )
    if version == target:
        return None
    has_data = db.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' LIMIT 1").fetchone()
    backup = _backup(db, version) if has_data else None
    if backup:
        logger.info("Backed up %s to %s before migrating it from version %s to %s", DB_PATH, backup, version, target)
    db.commit()
    previous, db.isolation_level = db.isolation_level, None  # transactions are begun and ended by hand here
    try:
        for number, (migration, rebuilds) in enumerate(MIGRATIONS, start=1):
            if number > version:
                _run_migration(db, number, migration, rebuilds)
                logger.info("Database migrated to version %s (%s)", number, migration.__name__)
    finally:
        db.isolation_level = previous
    return backup


def init_db():
    if sqlite3.sqlite_version_info < MIN_SQLITE:
        raise RuntimeError(
            f"SQLite {sqlite3.sqlite_version} is too old: this app needs {'.'.join(map(str, MIN_SQLITE))} or newer."
        )
    db = get_db()
    try:
        # Write-ahead logging: readers never wait for a writer and a writer never waits for readers, so the
        # background sync doesn't stall page loads. It is saved in the file, so this only changes something the
        # first time. Back up with sqlite3's .backup (or copy calendar.db together with its -wal file), not
        # calendar.db alone.
        db.execute("PRAGMA journal_mode = WAL")
        migrate(db)
    finally:
        db.close()
