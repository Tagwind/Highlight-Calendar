"""Versioned migrations. Builds databases with older versions of db.py (from git), fills them, then runs the
new init_db and checks nothing was lost and the new schema works."""
import glob
import importlib.util
import os
import sqlite3
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # VanillaJs
HERE = ROOT
sys.path.insert(0, ROOT)
TMP = tempfile.mkdtemp(prefix="hlmig-")
os.environ["CALENDAR_DB_PATH"] = os.path.join(TMP, "unused.db")

import db as newdb  # noqa: E402


def load_old(commit):
    source = subprocess.run(["git", "show", f"{commit}:VanillaJs/db.py"], capture_output=True, text=True,
                            check=True, cwd=HERE).stdout
    path = os.path.join(TMP, f"old_db_{commit}.py")
    open(path, "w", encoding="utf-8").write(source)
    spec = importlib.util.spec_from_file_location(f"old_db_{commit}", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def cols(conn, table):
    return {r[1] for r in conn.execute(f"PRAGMA table_xinfo({table})")}


def insert(conn, table, **values):
    have = cols(conn, table)
    values = {k: v for k, v in values.items() if k in have}
    keys = ", ".join(values)
    marks = ", ".join("?" * len(values))
    return conn.execute(f"INSERT INTO {table} ({keys}) VALUES ({marks})", list(values.values())).lastrowid


def seed(path):
    conn = sqlite3.connect(path)
    conn.execute("PRAGMA foreign_keys = ON")
    acc = insert(conn, "calendar_accounts", provider="google", email="a@b", access_token="x", refresh_token="y",
                 expiry="2030-01-01T00:00:00+00:00", sync_direction="two_way")
    cal1 = insert(conn, "synced_calendars", account_id=acc, calendar_id="cal-1", summary="One", sync_enabled=1)
    cal2 = insert(conn, "synced_calendars", account_id=acc, calendar_id="cal-2", summary="Two", sync_enabled=0)
    kid = insert(conn, "profiles", name="Kid", color="#ff0000")
    mom = insert(conn, "profiles", name="Mom", color="#00ff00")
    insert(conn, "profile_calendars", synced_calendar_id=cal1, profile_id=kid)
    insert(conn, "event_series", id="s1", rule="FREQ=DAILY", tz="UTC", all_day=0, first_start="2026-12-01T09:00:00",
           duration=60, title="Daily", calendar_ids=f"[{cal1}, {cal2}, 999]", profile_ids=f"[{mom}, {kid}, 777]")
    insert(conn, "event_series", id="s2", rule="FREQ=WEEKLY", tz="UTC", all_day=1, first_start="2026-12-01",
           duration=1, title="Local weekly", calendar_ids="[]", profile_ids="not json")
    e_offset = insert(conn, "events", title="Offset", start_time="2026-12-16T09:00:00-06:00",
                      end_time="2026-12-16T10:00:00-06:00", source="google", account_id=acc,
                      remote_calendar_id="cal-1", remote_event_id="r1", series_id="s1", occurrence="2026-12-16T09:00:00")
    insert(conn, "events", title="Paused copy", start_time="2026-12-16T15:00:00Z", end_time="2026-12-16T16:00:00Z",
           source="google", account_id=acc, remote_calendar_id="cal-2", remote_event_id="r2", dirty=1)
    insert(conn, "events", title="All day", start_time="2026-12-17", end_time="2026-12-18", all_day=1)
    insert(conn, "events", title="Orphan", start_time="2026-12-17T00:00:00Z", end_time="2026-12-17T01:00:00Z",
           source="google", account_id=acc, remote_calendar_id="gone", remote_event_id="r3")
    insert(conn, "event_profiles", event_id=e_offset, profile_id=kid, position=0)
    task = insert(conn, "tasks", group_id="g1", profile_id=kid, title="Dishes", kind="chore", start_date="2026-12-01",
                  stars=2)
    insert(conn, "tasks", group_id="g2", profile_id=None if "list" in cols(conn, "tasks") else kid, title="Gutters",
           kind="chore", start_date="2026-12-01", list="honey_do", season="fall")
    insert(conn, "tasks", group_id="g3", profile_id=mom, title="Stretch", kind="routine", bucket="morning",
           start_date="2026-12-01")
    done = insert(conn, "task_completions", task_id=task, day="2026-12-02", stars=2)
    insert(conn, "star_ledger", profile_id=kid, amount=2, reason="task", completion_id=done)
    conn.commit()
    counts = {t: conn.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0]
              for t in ("calendar_accounts", "synced_calendars", "events", "event_series", "profiles", "tasks",
                        "task_completions", "star_ledger", "event_profiles", "profile_calendars")}
    conn.close()
    return counts, dict(acc=acc, cal1=cal1, cal2=cal2, kid=kid, mom=mom, task=task)


def expect_error(conn, sql, params=()):
    try:
        conn.execute(sql, params)
    except sqlite3.IntegrityError:
        conn.rollback()
        return
    raise AssertionError(f"expected a constraint error: {sql}")


def check_migrated(path, counts, ids, drops_columns=True):
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    assert conn.execute("PRAGMA user_version").fetchone()[0] == len(newdb.MIGRATIONS)
    assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    assert not conn.execute("PRAGMA foreign_key_check").fetchall()
    for table, n in counts.items():
        got = conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
        assert got == n, (table, got, n)

    # events -> calendar link, backfilled; the orphan (no such calendar) stays, unlinked
    linked = dict(conn.execute("SELECT remote_event_id, synced_calendar_id FROM events WHERE account_id IS NOT NULL"))
    assert linked == {"r1": ids["cal1"], "r2": ids["cal2"], "r3": None}, linked

    # UTC columns
    utc = dict(conn.execute("SELECT title, start_utc FROM events"))
    assert utc["Offset"] == "2026-12-16 15:00:00" and utc["All day"] == "2026-12-17 00:00:00", utc
    plan = " ".join(r[3] for r in conn.execute(
        "EXPLAIN QUERY PLAN SELECT * FROM events WHERE start_utc < datetime(?) ORDER BY start_utc", ("2027-01-01",)))
    assert "idx_events_start_utc" in plan, plan

    # series links: stale ids dropped, order kept, bad JSON tolerated
    s1_cals = [r[0] for r in conn.execute(
        "SELECT synced_calendar_id FROM event_series_calendars WHERE series_id='s1' ORDER BY position")]
    s1_profiles = [r[0] for r in conn.execute(
        "SELECT profile_id FROM event_series_profiles WHERE series_id='s1' ORDER BY position")]
    assert s1_cals == [ids["cal1"], ids["cal2"]] and s1_profiles == [ids["mom"], ids["kid"]], (s1_cals, s1_profiles)
    uses = dict(conn.execute("SELECT id, uses_calendars FROM event_series"))
    assert uses == {"s1": 1, "s2": 0}, uses
    assert ("calendar_ids" not in cols(conn, "event_series")) == drops_columns

    # tasks rebuilt with their completions and stars intact
    assert conn.execute("SELECT stars FROM task_completions WHERE task_id=?", (ids["task"],)).fetchone()[0] == 2

    # CHECK constraints
    expect_error(conn, "UPDATE calendar_accounts SET status='broken'")
    expect_error(conn, "UPDATE calendar_accounts SET sync_direction='push'")
    expect_error(conn, "UPDATE tasks SET kind='errand'")
    expect_error(conn, "UPDATE tasks SET bucket='noon' WHERE kind='routine'")
    expect_error(conn, "UPDATE tasks SET list='honey_do', season='monsoon' WHERE kind='chore'")
    expect_error(conn, "UPDATE tasks SET stars=-1")

    # triggers: a new event is linked to its calendar; moving it relinks; a calendar added later picks up orphans
    new_id = conn.execute("""INSERT INTO events (title, start_time, end_time, source, account_id, remote_calendar_id,
                             remote_event_id) VALUES ('New', '2026-12-20', '2026-12-21', 'google', ?, 'cal-1', 'r9')""",
                          (ids["acc"],)).lastrowid
    link = lambda: conn.execute("SELECT synced_calendar_id FROM events WHERE id=?", (new_id,)).fetchone()[0]  # noqa
    assert link() == ids["cal1"]
    conn.execute("UPDATE events SET remote_calendar_id='cal-2' WHERE id=?", (new_id,))
    assert link() == ids["cal2"]
    gone = conn.execute("INSERT INTO synced_calendars (account_id, calendar_id) VALUES (?, 'gone')",
                        (ids["acc"],)).lastrowid
    assert conn.execute("SELECT synced_calendar_id FROM events WHERE remote_event_id='r3'").fetchone()[0] == gone

    # cascades: removing a calendar removes its events and takes it off series; deleting a profile takes it off too
    conn.execute("DELETE FROM synced_calendars WHERE id=?", (ids["cal2"],))
    assert conn.execute("SELECT COUNT(*) FROM events WHERE remote_calendar_id='cal-2'").fetchone()[0] == 0
    assert conn.execute("SELECT COUNT(*) FROM event_series_calendars WHERE synced_calendar_id=?",
                        (ids["cal2"],)).fetchone()[0] == 0
    conn.execute("DELETE FROM profiles WHERE id=?", (ids["mom"],))
    assert [r[0] for r in conn.execute("SELECT profile_id FROM event_series_profiles WHERE series_id='s1'")] == [ids["kid"]]
    conn.execute("DELETE FROM calendar_accounts WHERE id=?", (ids["acc"],))
    assert conn.execute("SELECT COUNT(*) FROM events WHERE account_id IS NOT NULL").fetchone()[0] == 0
    assert conn.execute("SELECT COUNT(*) FROM synced_calendars").fetchone()[0] == 0
    conn.rollback()
    conn.close()


def migrate_with_new(path):
    newdb.DB_PATH = path
    newdb.init_db()


# --- old databases from each earlier db.py are migrated without losing anything ------------------------------
for commit in ("c62f98c", "fe4885b", "4f19f3a"):
    old = load_old(commit)
    path = os.path.join(TMP, f"from_{commit}.db")
    old.DB_PATH = path
    old.init_db()
    counts, ids = seed(path)
    migrate_with_new(path)
    backups = glob.glob(path + ".v0-*.bak")
    assert len(backups) == 1, backups
    b = sqlite3.connect(backups[0])
    assert b.execute("SELECT COUNT(*) FROM events").fetchone()[0] == counts["events"]
    assert b.execute("PRAGMA user_version").fetchone()[0] == 0
    b.close()
    check_migrated(path, counts, ids)
    migrate_with_new(path)  # a second start changes nothing and takes no new backup
    assert len(glob.glob(path + ".*.bak")) == 1
    print(f"ok: database made by {commit} migrated, data kept, backup taken")

# --- a new database gets every migration, without a backup ----------------------------------------------------
fresh = os.path.join(TMP, "fresh.db")
migrate_with_new(fresh)
conn = sqlite3.connect(fresh)
assert conn.execute("PRAGMA user_version").fetchone()[0] == len(newdb.MIGRATIONS)
assert conn.execute("SELECT value FROM app_settings WHERE key='auto_sync_enabled'").fetchone()[0] == "1"
assert not glob.glob(fresh + ".*.bak")
conn.close()
print("ok: new database created at the latest version, no backup")

# --- profiles still on a retired icon show their first letter; the new icons stay ----------------------------
conn = sqlite3.connect(fresh)
conn.execute("INSERT INTO profiles (name, color, icon) VALUES ('Old', '#000000', 'skyline3')")
conn.execute("INSERT INTO profiles (name, color, icon) VALUES ('New', '#000000', 'fun-fox')")
# Back to just before the icon migration, so it (and every later one) runs again
icons_at = [m for m, _ in newdb.MIGRATIONS].index(newdb._v23_retired_profile_icons)
conn.execute(f"PRAGMA user_version = {icons_at}")
conn.commit()
conn.close()
migrate_with_new(fresh)
conn = sqlite3.connect(fresh)
assert dict(conn.execute("SELECT name, icon FROM profiles")) == {"Old": None, "New": "fun-fox"}
conn.close()
print("ok: retired profile icons are cleared, new ones kept")

# --- recipe pictures: a table of their own, and each recipe may point at one; running it twice is harmless ------
conn = sqlite3.connect(fresh)
assert "image_id" in {r[1] for r in conn.execute("PRAGMA table_info(recipes)")}
assert {r[1] for r in conn.execute("PRAGMA table_info(recipe_images)")} == {"id", "data", "from_url", "created_at"}
conn.close()
print("ok: recipes can keep their pictures")

# --- older SQLite that can't DROP COLUMN: the JSON columns stay, unused ------------------------------------
old = load_old("c62f98c")
path = os.path.join(TMP, "old_sqlite.db")
old.DB_PATH = path
old.init_db()
counts, ids = seed(path)
real = sqlite3.sqlite_version_info
sqlite3.sqlite_version_info = (3, 34, 1)
try:
    migrate_with_new(path)
finally:
    sqlite3.sqlite_version_info = real
check_migrated(path, counts, ids, drops_columns=False)
print("ok: on SQLite 3.34 the old series columns are left in place")

# --- a migration that fails leaves the database as it was --------------------------------------------------
path = os.path.join(TMP, "failing.db")
migrate_with_new(path)
before = len(newdb.MIGRATIONS)


def _broken(conn):
    conn.execute("CREATE TABLE half_done (x)")
    raise ValueError("boom")


newdb.MIGRATIONS = newdb.MIGRATIONS + ((_broken, True),)
try:
    migrate_with_new(path)
    raise AssertionError("should have failed")
except ValueError:
    pass
conn = sqlite3.connect(path)
assert conn.execute("PRAGMA user_version").fetchone()[0] == before
assert not conn.execute("SELECT 1 FROM sqlite_master WHERE name='half_done'").fetchone()
assert conn.execute("PRAGMA foreign_keys").fetchone()[0] == 0  # a new connection; just checks it opens fine
conn.close()
newdb.MIGRATIONS = newdb.MIGRATIONS[:before]
print("ok: a failing migration is rolled back and the version stays")

# --- a database from a newer app is refused ---------------------------------------------------------------
conn = sqlite3.connect(path)
conn.execute(f"PRAGMA user_version = {before + 1}")
conn.commit()
conn.close()
try:
    migrate_with_new(path)
    raise AssertionError("should have refused")
except RuntimeError as exc:
    assert "newer version" in str(exc)
print("ok: a database from a newer version is refused")
print("ALL PASSED")
