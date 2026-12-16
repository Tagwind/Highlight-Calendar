"""Sync engine scenarios against a throwaway database and a fake provider: pausing calendars, repeating events,
recreating events deleted remotely, account failures and notifications, push backoff, the sync lock."""
import os
import sys
import tempfile
from datetime import datetime, timedelta, timezone

tmp = tempfile.mkdtemp()
os.environ["CALENDAR_DB_PATH"] = os.path.join(tmp, "test.db")
os.environ.setdefault("FLASK_SECRET_KEY", "test")
os.environ.setdefault("GOOGLE_CLIENT_ID", "x")
os.environ.setdefault("GOOGLE_CLIENT_SECRET", "x")
from cryptography.fernet import Fernet
os.environ["TOKEN_ENCRYPTION_KEY"] = Fernet.generate_key().decode()
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # VanillaJs
sys.path.insert(0, ROOT)

from flask import Flask
import calendar_providers
from calendar_providers.base import (
    CalendarProvider, NotFoundError, AlreadyExistsError, AuthExpiredError, ProviderError, UnauthorizedError,
)
from db import get_db, init_db, DB_PATH
from token_crypto import encrypt_token
from sync_engine import run_sync
from blueprints.events import events_bp, extend_all_series
from blueprints.calendar_accounts import calendar_bp
from blueprints.profiles import profiles_bp

assert DB_PATH == os.environ["CALENDAR_DB_PATH"], DB_PATH


class Fake(CalendarProvider):
    key = "fake"
    supports_write = True

    def __init__(self):
        self.cals = {"A": {}, "B": {}}
        self.used = set()
        self.n = 0
        self.refresh_error = None   # raised by refresh_access_token when set
        self.update_error = None    # raised by update_event when set
        self.list_error = None      # raised by list_events when set
        self.calls = {"refresh": 0, "update": 0, "list_events": 0}

    def _ev(self, cal, eid):
        e = self.cals[cal][eid]
        self.n += 1
        e["etag"] = f"e{self.n}"
        e["updated"] = datetime.now(timezone.utc).isoformat()
        return dict(e)

    def get_auth_url(self, *a): ...
    def exchange_code(self, *a): ...
    def refresh_access_token(self, *a):
        self.calls["refresh"] += 1
        if self.refresh_error:
            raise self.refresh_error
        return {"access_token": "tok2", "expires_in": 3600}
    def revoke_access(self, *a): return True
    def has_write_scope(self, scopes): return True
    def list_calendars(self, token):
        return [{"calendar_id": c, "summary": c, "color": "#123456", "access_role": "owner"} for c in self.cals]
    def list_events(self, token, cal, tmin, tmax=None):
        self.calls["list_events"] += 1
        if self.list_error:
            raise self.list_error
        if cal not in self.cals:
            raise NotFoundError("no such calendar")
        return [dict(e) for e in self.cals[cal].values()]
    def create_event(self, token, cal, eid, ev):
        if eid in self.used:
            raise AlreadyExistsError("taken")
        self.used.add(eid)
        self.cals[cal][eid] = {"event_id": eid, "title": ev["title"], "description": ev["description"],
                               "start": ev["start"], "end": ev["end"], "all_day": ev["all_day"]}
        return self._ev(cal, eid)
    def update_event(self, token, cal, eid, ev, etag=None):
        self.calls["update"] += 1
        if self.update_error:
            raise self.update_error
        if eid not in self.cals[cal]:
            raise NotFoundError("gone")
        self.cals[cal][eid].update(title=ev["title"], description=ev["description"], start=ev["start"], end=ev["end"])
        return self._ev(cal, eid)
    def get_event(self, token, cal, eid):
        if eid not in self.cals[cal]:
            raise NotFoundError("gone")
        return dict(self.cals[cal][eid])
    def delete_event(self, token, cal, eid):
        self.cals[cal].pop(eid, None)


fake = Fake()
calendar_providers.PROVIDERS["fake"] = fake

init_db()
db = get_db()
assert db.execute("PRAGMA journal_mode").fetchone()[0] == "wal"
future = (datetime.now(timezone.utc) + timedelta(days=30)).isoformat()
db.execute("INSERT INTO calendar_accounts (provider, email, access_token, refresh_token, expiry, sync_direction, scopes)"
           " VALUES ('fake', 'a@b', ?, ?, ?, 'two_way', 'all')",
           (encrypt_token("tok"), encrypt_token("ref"), future))
for cal in ("A", "B"):
    db.execute("INSERT INTO synced_calendars (account_id, calendar_id, summary, color, access_role) "
               "VALUES (1, ?, ?, '#123456', 'owner')", (cal, cal))
db.commit()

app = Flask(__name__)
for bp in (events_bp, calendar_bp, profiles_bp):
    app.register_blueprint(bp)
c = app.test_client()

start = (datetime.now(timezone.utc) + timedelta(days=2)).replace(microsecond=0)
iso = lambda d: d.strftime("%Y-%m-%dT%H:%M:%SZ")
ok = lambda r, code=200: (r.status_code == code) or sys.exit(f"HTTP {r.status_code}: {r.get_json()}")


def listed():
    r = c.get(f"/api/events?start={iso(start - timedelta(days=1))}&end={iso(start + timedelta(days=10))}")
    ok(r)
    return r.get_json()


# --- 1a: switching a calendar off pauses it --------------------------------------------------------------
r = c.post("/api/events", json={"title": "Group", "start": iso(start), "end": iso(start + timedelta(hours=1)),
                                "synced_calendar_ids": [1, 2]})
ok(r, 201)
ev = r.get_json()
assert ev["sync"]["status"] == "synced", ev["sync"]
assert len(fake.cals["A"]) == 1 and len(fake.cals["B"]) == 1

ok(c.post("/api/synced-calendars/2/set", json={"enabled": False}))
assert db.execute("SELECT COUNT(*) FROM events").fetchone()[0] == 2, "paused copy must be kept"
shown = listed()
assert len(shown) == 1 and shown[0]["calendar_ids"] == [1], shown

r = c.put(f"/api/events/{shown[0]['id']}", json={"title": "Renamed", "synced_calendar_ids": [1]})
ok(r)
b_row = db.execute("SELECT * FROM events WHERE remote_calendar_id='B'").fetchone()
assert b_row["title"] == "Renamed" and b_row["dirty"] == 1 and b_row["deleted"] == 0, dict(b_row)
assert list(fake.cals["B"].values())[0]["title"] == "Group", "nothing pushed to a paused calendar"

ok(c.post("/api/synced-calendars/2/set", json={"enabled": True}))
run_sync(wait=True)
assert list(fake.cals["B"].values())[0]["title"] == "Renamed"
shown = listed()
assert len(shown) == 1 and sorted(shown[0]["calendar_ids"]) == [1, 2], shown
print("1a ok: pausing keeps the copy, queues edits, resumes with the group intact")

# Deleting while paused tombstones the paused copy too, and it goes out on resume
ok(c.post("/api/synced-calendars/2/set", json={"enabled": False}))
ok(c.delete(f"/api/events/{shown[0]['id']}"))
assert not fake.cals["A"] and fake.cals["B"]
ok(c.post("/api/synced-calendars/2/set", json={"enabled": True}))
run_sync(wait=True)
assert not fake.cals["B"] and db.execute("SELECT COUNT(*) FROM events").fetchone()[0] == 0
print("1a ok: deleting while paused removes it from the paused calendar on resume")

# --- 1b: an occurrence deleted at the provider stays deleted ---------------------------------------------
r = c.post("/api/events", json={"title": "Daily", "start": iso(start), "end": iso(start + timedelta(hours=1)),
                                "synced_calendar_ids": [1],
                                "recurrence": {"freq": "daily", "ends": {"type": "after", "count": 5},
                                               "timezone": "UTC"}})
ok(r, 201)
run_sync(wait=True)  # the background push may still be running: wait for the lock and push
assert len(fake.cals["A"]) == 5, len(fake.cals["A"])
db.execute("UPDATE events SET updated_at=datetime('now', '-1 hour')")
db.commit()
third = db.execute("SELECT remote_event_id, occurrence FROM events WHERE series_id IS NOT NULL "
                   "ORDER BY occurrence LIMIT 1 OFFSET 2").fetchone()
del fake.cals["A"][third["remote_event_id"]]
out = run_sync(wait=True)
assert out["removed"] == 1, out
skipped = db.execute("SELECT skipped FROM event_series").fetchone()[0]
assert third["occurrence"] in skipped, skipped
extend_all_series()
assert db.execute("SELECT COUNT(*) FROM events WHERE series_id IS NOT NULL").fetchone()[0] == 4
run_sync(wait=True)
assert len(fake.cals["A"]) == 4
print("1b ok: occurrence deleted at the provider is not recreated")

# --- 1c: deleting a profile doesn't break extending a series ---------------------------------------------
pid = c.post("/api/profiles", json={"name": "Kid", "color": "#ff0000"}).get_json()["id"]
r = c.post("/api/events", json={"title": "Local daily", "start": iso(start), "end": iso(start + timedelta(hours=1)),
                                "profile_ids": [pid],
                                "recurrence": {"freq": "daily", "timezone": "UTC"}})
ok(r, 201)
sid = db.execute("SELECT series_id FROM events WHERE id=?", (r.get_json()["id"],)).fetchone()[0]
total = db.execute("SELECT COUNT(*) FROM events WHERE series_id=?", (sid,)).fetchone()[0]
db.execute("DELETE FROM events WHERE series_id=? AND occurrence > date('now', '+20 days')", (sid,))
db.commit()
ok(c.delete(f"/api/profiles/{pid}"))
assert db.execute("SELECT COUNT(*) FROM event_series_profiles WHERE series_id=?", (sid,)).fetchone()[0] == 0
extend_all_series()
assert db.execute("SELECT COUNT(*) FROM events WHERE series_id=?", (sid,)).fetchone()[0] == total
print("1c ok: series keeps extending after its profile is deleted")

# --- 3: a series keeps making copies for a calendar that is switched off ------------------------------------
r = c.post("/api/events", json={"title": "Weekly both", "start": iso(start), "end": iso(start + timedelta(hours=1)),
                                "synced_calendar_ids": [1, 2],
                                "recurrence": {"freq": "weekly", "timezone": "UTC"}})
ok(r, 201)
run_sync(wait=True)
sid = db.execute("SELECT series_id FROM events WHERE id=?", (r.get_json()["id"],)).fetchone()[0]
per_cal = lambda: dict(db.execute(  # noqa: E731
    "SELECT remote_calendar_id, COUNT(*) FROM events WHERE series_id=? AND deleted=0 GROUP BY 1", (sid,)))
full = per_cal()
assert full["A"] == full["B"] > 10, full
ok(c.post("/api/synced-calendars/2/set", json={"enabled": False}))
# An edit of the whole series from the form, which doesn't show calendar 2, keeps calendar 2 on the series
first = db.execute("SELECT id FROM events WHERE series_id=? AND remote_calendar_id='A' ORDER BY occurrence LIMIT 1",
                   (sid,)).fetchone()[0]
ok(c.put(f"/api/events/{first}", json={"title": "Weekly renamed", "synced_calendar_ids": [1], "scope": "all"}))
assert [r[0] for r in db.execute("SELECT synced_calendar_id FROM event_series_calendars WHERE series_id=? "
                                 "ORDER BY position", (sid,))] == [1, 2]
# Time passes: later occurrences are made, on the paused calendar too
gone = [r[0] for r in db.execute("SELECT remote_event_id FROM events WHERE series_id=? AND occurrence > date('now', "
                                 "'+60 days')", (sid,))]
db.execute("DELETE FROM events WHERE series_id=? AND occurrence > date('now', '+60 days')", (sid,))
db.commit()
for cal in fake.cals.values():
    for rid in gone:
        cal.pop(rid, None)
extend_all_series()
assert per_cal() == full, (per_cal(), full)
ok(c.post("/api/synced-calendars/2/set", json={"enabled": True}))
run_sync(wait=True)
on_b = [e for e in fake.cals["B"].values() if e["title"] == "Weekly renamed"]
assert len(on_b) == full["B"], (len(on_b), full)
# Removing calendar 2 from the series for good takes it off; then removing calendar 1's row in the database
# (as when an account is disconnected) cascades to the series' calendars
ok(c.put(f"/api/events/{first}", json={"synced_calendar_ids": [1], "scope": "all"}))
assert [r[0] for r in db.execute("SELECT synced_calendar_id FROM event_series_calendars WHERE series_id=?",
                                 (sid,))] == [1]
run_sync(wait=True)
assert not [e for e in fake.cals["B"].values() if e["title"] == "Weekly renamed"]
for rid in [r[0] for r in db.execute("SELECT remote_event_id FROM events WHERE series_id=?", (sid,))]:
    fake.cals["A"].pop(rid, None)
db.execute("DELETE FROM events WHERE series_id=?", (sid,))
db.execute("DELETE FROM event_series WHERE id=?", (sid,))
db.commit()
assert not db.execute("SELECT 1 FROM event_series_calendars WHERE series_id=?", (sid,)).fetchone()
print("3 ok: series occurrences made while a calendar is off go on it; the form doesn't drop it from the series")

# --- 1h: an edit of an event deleted at the provider recreates it under a new id -------------------------
r = c.post("/api/events", json={"title": "Solo", "start": iso(start), "end": iso(start + timedelta(hours=1)),
                                "synced_calendar_ids": [1]})
ok(r, 201)
solo = r.get_json()["id"]
old_id = db.execute("SELECT remote_event_id FROM events WHERE id=?", (solo,)).fetchone()[0]
del fake.cals["A"][old_id]
r = c.put(f"/api/events/{solo}", json={"title": "Solo 2"})
ok(r)
assert r.get_json()["sync"]["status"] == "synced", r.get_json()["sync"]
row = db.execute("SELECT remote_event_id, dirty FROM events WHERE id=?", (solo,)).fetchone()
assert row["remote_event_id"] != old_id and row["dirty"] == 0
assert fake.cals["A"][row["remote_event_id"]]["title"] == "Solo 2"
print("1h ok: recreated under a new id, no retry loop")

# ======================= Phase 2 =======================
from sync_engine import sync_lock
import sync_engine


def acct():
    return db.execute("SELECT * FROM calendar_accounts WHERE id=1").fetchone()


def note(key):
    return db.execute("SELECT * FROM notifications WHERE key=?", (key,)).fetchone()


def expire_token():
    db.execute("UPDATE calendar_accounts SET expiry='2000-01-01T00:00:00+00:00' WHERE id=1")
    db.commit()


# --- calendar list: new calendars come in off, gone ones are marked missing ----------------------------
fake.cals["C"] = {}
db.execute("UPDATE calendar_accounts SET calendars_checked_at=NULL")
db.commit()
run_sync(wait=True)
c_row = db.execute("SELECT * FROM synced_calendars WHERE calendar_id='C'").fetchone()
assert c_row and c_row["sync_enabled"] == 0, dict(c_row)
b_events = db.execute("SELECT COUNT(*) FROM events WHERE remote_calendar_id='B'").fetchone()[0]
fake.cals["B"]["kept"] = {"event_id": "kept", "title": "On B", "description": None, "start": iso(start),
                          "end": iso(start + timedelta(hours=1)), "all_day": False, "etag": "x", "updated": None}
run_sync(wait=True)
assert db.execute("SELECT COUNT(*) FROM events WHERE remote_calendar_id='B'").fetchone()[0] == b_events + 1
del fake.cals["B"]
run_sync(account_id=1, wait=True)  # a requested sync checks the list straight away
b_row = db.execute("SELECT * FROM synced_calendars WHERE calendar_id='B'").fetchone()
assert b_row["remote_missing"] == 1 and b_row["sync_enabled"] == 0
assert note(f"calendar-missing:{b_row['id']}"), "notified, since it was synced"
assert db.execute("SELECT COUNT(*) FROM events WHERE remote_calendar_id='B'").fetchone()[0] == b_events + 1, "kept"
r = c.post(f"/api/synced-calendars/{b_row['id']}/set", json={"enabled": True})
assert r.status_code == 409, r.get_json()
ok(c.delete(f"/api/synced-calendars/{b_row['id']}"))
assert db.execute("SELECT COUNT(*) FROM events WHERE remote_calendar_id='B'").fetchone()[0] == 0
assert not note(f"calendar-missing:{b_row['id']}")
r = c.delete(f"/api/synced-calendars/{c_row['id']}")
assert r.status_code == 409, "a calendar still at the provider can't be removed"
print("2 ok: calendar list refresh adds new calendars switched off, marks and removes missing ones")

# --- wizard Finish switches off instead of deleting --------------------------------------------------------
ok(c.post("/api/calendar-accounts/1/calendars/select", json={"keep": [c_row["id"]]}))
rows = {r["calendar_id"]: r["sync_enabled"] for r in db.execute("SELECT * FROM synced_calendars")}
assert rows == {"A": 0, "C": 1}, rows
ok(c.post("/api/calendar-accounts/1/calendars/select", json={"keep": [1, c_row["id"]]}))
print("2 ok: wizard switches unchosen calendars off, keeps them listed")

# --- unchanged events aren't rewritten by every pull -------------------------------------------------------
run_sync(wait=True)
db.execute("UPDATE events SET updated_at='2001-01-01 00:00:00' WHERE dirty=0")
db.commit()
run_sync(wait=True)
assert db.execute("SELECT COUNT(*) FROM events WHERE dirty=0 AND updated_at != '2001-01-01 00:00:00'").fetchone()[0] == 0
some = db.execute("SELECT remote_event_id FROM events WHERE remote_calendar_id='A' AND dirty=0 LIMIT 1").fetchone()[0]
fake.cals["A"][some].update(title="Changed remotely", etag="new-etag")
run_sync(wait=True)
assert db.execute("SELECT title FROM events WHERE remote_event_id=?", (some,)).fetchone()[0] == "Changed remotely"
print("2 ok: a pull only writes events that changed")

# --- a refused sign-in: needs reconnect, notified, not retried by the scheduler ----------------------------
expire_token()
fake.refresh_error = AuthExpiredError("invalid_grant")
run_sync(wait=True)
assert acct()["status"] == "needs_reconnect", dict(acct())
assert note("account-reconnect:1")["action_type"] == "open-calendar-accounts"
before = fake.calls["refresh"]
run_sync(wait=True)
assert fake.calls["refresh"] == before, "scheduled sync skips it"
fake.refresh_error = None
run_sync(account_id=1, wait=True)  # Sync button: tried anyway, and it works
assert acct()["status"] == "ok" and acct()["last_sync_at"] and not note("account-reconnect:1")
print("2 ok: refused sign-in -> needs_reconnect + notification; cleared by a sync that works")

# --- a passing failure is quiet at first, notified once it lasts --------------------------------------------
expire_token()
fake.refresh_error = ProviderError("Google is down")
run_sync(wait=True)
assert acct()["status"] == "error" and not note("account-failing:1")
db.execute("UPDATE calendar_accounts SET failing_since=datetime('now', '-20 minutes')")
db.commit()
run_sync(wait=True)
assert note("account-failing:1"), "notified after 15 minutes"
fake.refresh_error = None
run_sync(wait=True)
assert acct()["status"] == "ok" and not note("account-failing:1") and acct()["failing_since"] is None
print("2 ok: passing failures notify only after 15 minutes, and clear")

# --- 401 forces a fresh token next run ---------------------------------------------------------------------
fake.list_error = UnauthorizedError("Invalid Credentials")
run_sync(wait=True)
assert acct()["status"] == "error" and acct()["expiry"].startswith("2000"), dict(acct())
fake.list_error = None
before = fake.calls["refresh"]
run_sync(wait=True)
assert fake.calls["refresh"] == before + 1 and acct()["status"] == "ok"
print("2 ok: a 401 makes the next run get a new token")

# --- push backoff ------------------------------------------------------------------------------------------
r = c.post("/api/events", json={"title": "Flaky", "start": iso(start), "end": iso(start + timedelta(hours=1)),
                                "synced_calendar_ids": [1]})
ok(r, 201)
flaky = r.get_json()["id"]
fake.update_error = ProviderError("Backend Error")
ok(c.put(f"/api/events/{flaky}", json={"title": "Flaky 2"}))
row = db.execute("SELECT * FROM events WHERE id=?", (flaky,)).fetchone()
assert row["sync_attempts"] == 1 and row["dirty"] == 1, dict(row)
db.execute("UPDATE events SET updated_at=datetime(last_attempt_at, '-5 seconds') WHERE id=?", (flaky,))
db.commit()
before = fake.calls["update"]
run_sync(wait=True)
assert fake.calls["update"] == before, "waits before trying again"
db.execute("UPDATE events SET last_attempt_at=datetime('now', '-3 minutes'), updated_at=datetime('now', '-1 hour')"
           " WHERE id=?", (flaky,))
db.commit()
run_sync(wait=True)
assert fake.calls["update"] == before + 1
assert db.execute("SELECT sync_attempts FROM events WHERE id=?", (flaky,)).fetchone()[0] == 2
db.execute("UPDATE events SET sync_attempts=4, last_attempt_at=datetime('now', '-2 days'), "
           "updated_at=datetime('now', '-3 days') WHERE id=?", (flaky,))
db.commit()
run_sync(wait=True)
assert note("push-failing:1"), "stuck change notified after 5 attempts"
fake.update_error = None
ok(c.put(f"/api/events/{flaky}", json={"title": "Flaky 3"}))  # an edit is tried at once, and works
row = db.execute("SELECT * FROM events WHERE id=?", (flaky,)).fetchone()
assert row["dirty"] == 0 and row["sync_attempts"] == 0 and row["last_attempt_at"] is None, dict(row)
run_sync(wait=True)
assert not note("push-failing:1")
print("2 ok: failed pushes back off, an edit retries at once, stuck changes are notified then cleared")

# --- routes wait for a running sync ------------------------------------------------------------------------
import threading
held, release = threading.Event(), threading.Event()
def hold():
    with sync_lock():
        held.set()
        release.wait()
t = threading.Thread(target=hold, daemon=True)
t.start()
held.wait()
real = sync_engine._sync_lock


class QuickLock:  # the same lock, but routes give up after 0.2s instead of 30s
    def acquire(self, timeout=-1, blocking=True):
        return real.acquire(timeout=0.2)

    def release(self):
        real.release()


try:
    sync_engine._sync_lock = QuickLock()
    r = c.post("/api/synced-calendars/1/set", json={"enabled": False})
finally:
    sync_engine._sync_lock = real
    release.set()
    t.join()
assert r.status_code == 409 and "sync is running" in r.get_json()["error"], (r.status_code, r.get_json())
print("2 ok: calendar changes wait for a running sync (409 if it takes too long)")

# --- the account list shows status -------------------------------------------------------------------------
info = c.get("/api/calendar-accounts").get_json()[0]
assert info["status"] == "ok" and info["provider_label"] == "fake" and "pending_changes" in info, info
assert {"remote_missing", "last_error"} <= set(info["calendars"][0]), info["calendars"][0]

# --- disconnect clears the account's notifications ---------------------------------------------------------
db.execute("INSERT INTO notifications (key, title, created_at) VALUES ('account-failing:1', 'x', '2026-01-01')")
db.commit()
ok(c.delete("/api/calendar-accounts/1"))
assert not note("account-failing:1") and not db.execute("SELECT 1 FROM calendar_accounts").fetchone()
print("2 ok: disconnect removes the account's notifications")

db.close()
print("ALL PASSED")

