"""Event reminders against a throwaway database and a fake provider: stored on create and edit (local, synced,
repeating), validated, listed by /api/events/reminders, sent to the provider (and taken back off) on push, and
brought in from the provider on pull. Also how the Google provider reads and writes them."""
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
from calendar_providers.base import CalendarProvider, AlreadyExistsError, NotFoundError
from calendar_providers.google_calendar import _normalize, _to_google_body
from db import get_db, init_db
from token_crypto import encrypt_token
from blueprints.events import events_bp
from sync_engine import run_sync, _checked_event


class Fake(CalendarProvider):
    """Keeps what each write asked for, so the test can see which reminders reached the provider. Holds reminders
    the way Google does: a write sets or resets one, or leaves it; every listed event reports its own."""
    key = "fake"
    supports_write = True

    def __init__(self):
        self.events = {}
        self.writes = []  # (event_id, payload) per create/update

    def _store(self, eid, ev):
        self.writes.append((eid, dict(ev)))
        reminder = self.events.get(eid, {}).get("reminder_minutes")
        if ev.get("reminder_minutes") is not None:
            reminder = ev["reminder_minutes"]
        elif ev.get("clear_reminders"):
            reminder = None
        self.events[eid] = {"event_id": eid, "title": ev["title"], "description": ev["description"],
                            "start": ev["start"], "end": ev["end"], "all_day": ev["all_day"],
                            "etag": f"e{len(self.writes)}", "updated": datetime.now(timezone.utc).isoformat(),
                            "reminder_minutes": reminder}
        return dict(self.events[eid])

    def edit_remotely(self, eid, **changes):
        """A change made at the provider (in Google's own app), with a new etag."""
        self.writes.append((eid, None))
        self.events[eid].update(changes, etag=f"e{len(self.writes)}")

    def get_auth_url(self, *a): ...
    def exchange_code(self, *a): ...
    def refresh_access_token(self, *a): return {"access_token": "tok2", "expires_in": 3600}
    def has_write_scope(self, scopes): return True
    def list_calendars(self, token):
        return [{"calendar_id": "A", "summary": "A", "color": "#123456", "access_role": "owner"}]
    def list_events(self, token, cal, tmin, tmax=None): return list(self.events.values())
    def create_event(self, token, cal, eid, ev):
        if eid in self.events:
            raise AlreadyExistsError("taken")
        return self._store(eid, ev)
    def update_event(self, token, cal, eid, ev, etag=None):
        if eid not in self.events:
            raise NotFoundError("gone")
        return self._store(eid, ev)
    def get_event(self, token, cal, eid): return dict(self.events[eid])
    def delete_event(self, token, cal, eid): self.events.pop(eid, None)

    def last(self, eid):
        return [p for e, p in self.writes if e == eid and p is not None][-1]


fake = Fake()
calendar_providers.PROVIDERS["fake"] = fake

init_db()
db = get_db()
future = (datetime.now(timezone.utc) + timedelta(days=30)).isoformat()
db.execute("INSERT INTO calendar_accounts (provider, email, access_token, refresh_token, expiry, sync_direction, scopes)"
           " VALUES ('fake', 'a@b', ?, ?, ?, 'two_way', 'all')",
           (encrypt_token("tok"), encrypt_token("ref"), future))
db.execute("INSERT INTO synced_calendars (account_id, calendar_id, summary, color, access_role) "
           "VALUES (1, 'A', 'A', '#123456', 'owner')")
db.commit()

app = Flask(__name__)
app.register_blueprint(events_bp)
c = app.test_client()

iso = lambda d: d.strftime("%Y-%m-%dT%H:%M:%SZ")
ok = lambda r, code=200: (r.status_code == code) or sys.exit(f"HTTP {r.status_code}: {r.get_json()}")
soon = (datetime.now(timezone.utc) + timedelta(hours=3)).replace(microsecond=0)


def remote_id(event_id):
    return db.execute("SELECT remote_event_id FROM events WHERE id=?", (event_id,)).fetchone()[0]


def reminders():
    r = c.get("/api/events/reminders")
    ok(r)
    return {e["title"]: e["reminder_minutes"] for e in r.get_json()}


# --- local events -------------------------------------------------------------------------------------------
r = c.post("/api/events", json={"title": "Local", "start": iso(soon), "end": iso(soon + timedelta(hours=1)),
                                "reminder_minutes": 15})
ok(r, 201)
local = r.get_json()
assert local["reminder_minutes"] == 15, local

r = c.post("/api/events", json={"title": "None", "start": iso(soon), "end": iso(soon + timedelta(hours=1))})
ok(r, 201)
assert r.get_json()["reminder_minutes"] is None
print("ok: a local event keeps its reminder; one without has none")

for bad in (-1, 40321, "10", True, 1.5):
    r = c.post("/api/events", json={"title": "Bad", "start": iso(soon), "end": iso(soon + timedelta(hours=1)),
                                    "reminder_minutes": bad})
    assert r.status_code == 400 and "reminder_minutes" in r.get_json()["error"], (bad, r.get_json())
r = c.put(f"/api/events/{local['id']}", json={"reminder_minutes": -5})
assert r.status_code == 400, r.get_json()
print("ok: reminders outside 0..40320 minutes, or not whole numbers, are refused")

r = c.put(f"/api/events/{local['id']}", json={"title": "Local renamed"})
ok(r)
assert r.get_json()["reminder_minutes"] == 15, "an edit that doesn't mention the reminder keeps it"
r = c.put(f"/api/events/{local['id']}", json={"reminder_minutes": 0})
ok(r)
assert r.get_json()["reminder_minutes"] == 0
print("ok: editing keeps the reminder unless it is changed; 0 minutes is allowed (at the start)")

# --- the list of reminders ----------------------------------------------------------------------------------
far = datetime.now(timezone.utc) + timedelta(days=10)
ok(c.post("/api/events", json={"title": "Far", "start": iso(far), "end": iso(far + timedelta(hours=1)),
                               "reminder_minutes": 10}), 201)
week = datetime.now(timezone.utc) + timedelta(days=6)
ok(c.post("/api/events", json={"title": "Week ahead", "start": iso(week), "end": iso(week + timedelta(hours=1)),
                               "reminder_minutes": 7 * 1440}), 201)
past = datetime.now(timezone.utc) - timedelta(days=3)
ok(c.post("/api/events", json={"title": "Over", "start": iso(past), "end": iso(past + timedelta(hours=1)),
                               "reminder_minutes": 10}), 201)
listed = reminders()
assert listed == {"Local renamed": 0, "Week ahead": 7 * 1440}, listed
print("ok: /api/events/reminders lists the ones due soon (a long reminder counts from when it goes off)")

# --- synced events: the provider gets the reminder ----------------------------------------------------------
r = c.post("/api/events", json={"title": "Synced", "start": iso(soon), "end": iso(soon + timedelta(hours=1)),
                                "synced_calendar_ids": [1], "reminder_minutes": 30})
ok(r, 201)
synced = r.get_json()
assert synced["sync"]["status"] == "synced", synced["sync"]
rid = remote_id(synced["id"])
sent = fake.last(rid)
assert sent["reminder_minutes"] == 30 and not sent["clear_reminders"], sent
assert db.execute("SELECT reminder_pushed FROM events WHERE id=?", (synced["id"],)).fetchone()[0] == 1
print("ok: a new event on a synced calendar is sent with its reminder")

ok(c.put(f"/api/events/{synced['id']}", json={"reminder_minutes": 5}))
assert fake.last(rid)["reminder_minutes"] == 5
ok(c.put(f"/api/events/{synced['id']}", json={"reminder_minutes": None}))
sent = fake.last(rid)
assert sent["reminder_minutes"] is None and sent["clear_reminders"], sent
ok(c.put(f"/api/events/{synced['id']}", json={"title": "Synced again"}))
sent = fake.last(rid)
assert sent["reminder_minutes"] is None and not sent["clear_reminders"], "reset once, then left alone"
print("ok: changing the reminder is pushed; turning it off clears the provider's reminders once")

r = c.post("/api/events", json={"title": "Plain", "start": iso(soon), "end": iso(soon + timedelta(hours=1)),
                                "synced_calendar_ids": [1]})
ok(r, 201)
sent = fake.last(remote_id(r.get_json()["id"]))
assert sent["reminder_minutes"] is None and not sent["clear_reminders"], sent
print("ok: an event without a reminder leaves the provider's reminders alone")

# A local event with a reminder put on a calendar takes the reminder with it
ok(c.put(f"/api/events/{local['id']}", json={"synced_calendar_ids": [1]}))
moved = c.get("/api/events").get_json()
moved = next(e for e in moved if e["title"] == "Local renamed")
assert moved["reminder_minutes"] == 0 and fake.last(remote_id(moved["id"]))["reminder_minutes"] == 0, moved
print("ok: a local event moved onto a calendar takes its reminder to the provider")

# --- repeating events ---------------------------------------------------------------------------------------
r = c.post("/api/events", json={
    "title": "Weekly", "start": iso(soon), "end": iso(soon + timedelta(hours=1)), "reminder_minutes": 20,
    "recurrence": {"freq": "weekly", "ends": {"type": "after", "count": 3}, "timezone": "UTC"}})
ok(r, 201)
weekly = r.get_json()
rows = db.execute("SELECT reminder_minutes FROM events WHERE series_id=?", (weekly["series_id"],)).fetchall()
assert len(rows) == 3 and all(row[0] == 20 for row in rows), [tuple(x) for x in rows]
assert db.execute("SELECT reminder_minutes FROM event_series WHERE id=?",
                  (weekly["series_id"],)).fetchone()[0] == 20

ok(c.put(f"/api/events/{weekly['id']}", json={"scope": "all", "reminder_minutes": 45}))
rows = db.execute("SELECT reminder_minutes FROM events WHERE series_id=? AND deleted=0",
                  (weekly["series_id"],)).fetchall()
assert all(row[0] == 45 for row in rows), [tuple(x) for x in rows]
assert db.execute("SELECT reminder_minutes FROM event_series WHERE id=?",
                  (weekly["series_id"],)).fetchone()[0] == 45
print("ok: every occurrence of a repeating event has the reminder, and 'all' changes it on each")

# --- Google's request body ----------------------------------------------------------------------------------
base = {"title": "T", "description": None, "start": "2026-12-20T09:00:00Z", "end": "2026-12-20T10:00:00Z",
        "all_day": False}
assert "reminders" not in _to_google_body(base)
assert "reminders" not in _to_google_body({**base, "reminder_minutes": None, "clear_reminders": False})
assert _to_google_body({**base, "reminder_minutes": 15})["reminders"] == {
    "useDefault": False, "overrides": [{"method": "popup", "minutes": 15}]}
assert _to_google_body({**base, "reminder_minutes": None, "clear_reminders": True})["reminders"] == {
    "useDefault": False, "overrides": []}
print("ok: Google gets a popup reminder, its reminders cleared, or its reminders left alone")

# --- pulling reminders made at the provider -----------------------------------------------------------------
def pulled(eid):
    return db.execute("SELECT id, reminder_minutes, reminder_pushed, dirty FROM events WHERE remote_event_id=?",
                      (eid,)).fetchone()


fake._store("g-popup", {"title": "Made in Google", "description": None, "start": iso(soon),
                        "end": iso(soon + timedelta(hours=1)), "all_day": False, "reminder_minutes": 25})
fake._store("g-plain", {"title": "Google default", "description": None, "start": iso(soon),
                        "end": iso(soon + timedelta(hours=1)), "all_day": False})
run_sync(account_id=1, wait=True)
row = pulled("g-popup")
assert row and row["reminder_minutes"] == 25 and row["reminder_pushed"] == 1, dict(row or {})
assert pulled("g-plain")["reminder_minutes"] is None
listed = reminders()
assert listed.get("Made in Google") == 25 and "Google default" not in listed, listed
print("ok: an event made at the provider with its own reminder comes in with it; one on the defaults doesn't")

fake.edit_remotely("g-popup", reminder_minutes=40)
run_sync(account_id=1, wait=True)
assert pulled("g-popup")["reminder_minutes"] == 40
fake.edit_remotely("g-popup", reminder_minutes=None)
run_sync(account_id=1, wait=True)
row = pulled("g-popup")
assert row["reminder_minutes"] is None and row["reminder_pushed"] == 0, dict(row)
print("ok: changing or removing the reminder at the provider changes it here")

fake.edit_remotely("g-popup", reminder_minutes=15)
run_sync(account_id=1, wait=True)
gid = pulled("g-popup")["id"]
ok(c.put(f"/api/events/{gid}", json={"reminder_minutes": None}))
sent = fake.last("g-popup")
assert sent["clear_reminders"] and fake.events["g-popup"]["reminder_minutes"] is None, sent
print("ok: turning off here a reminder that came from the provider takes it off there too")

# Pulled before reminders were read: same etag, but the provider has a reminder. The next full pull fixes it.
fake.events["g-plain"]["reminder_minutes"] = 50  # no new etag
run_sync(account_id=1, wait=True)
assert pulled("g-plain")["reminder_minutes"] == 50
print("ok: events pulled before reminders were read pick theirs up on the next full pull")

# A reminder changed here and not sent yet isn't overwritten by a pull
# (a failed push just now, and no edit since: its backoff holds the push back during this sync)
db.execute("UPDATE events SET reminder_minutes=5, dirty=1, last_attempt_at=datetime('now'), sync_attempts=5, "
           "updated_at=datetime('now', '-1 hour') WHERE remote_event_id='g-plain'")
db.commit()
fake.edit_remotely("g-plain", reminder_minutes=55)
run_sync(account_id=1, wait=True)
assert pulled("g-plain")["reminder_minutes"] == 5, "the local change waits for its push"
assert fake.events["g-plain"]["reminder_minutes"] == 55, "held back by its backoff, so the pull really ran past it"
db.execute("UPDATE events SET dirty=0, sync_attempts=0, last_attempt_at=NULL WHERE remote_event_id='g-plain'")
db.commit()
print("ok: a pull leaves a reminder changed here, and not yet sent, alone")

# --- Google's reminders as they come in ---------------------------------------------------------------------
raw = {"id": "x", "summary": "T", "start": {"dateTime": "2026-12-20T09:00:00Z"},
       "end": {"dateTime": "2026-12-20T10:00:00Z"}}
defaults = [{"method": "email", "minutes": 60}, {"method": "popup", "minutes": 10}]
assert _normalize(raw, defaults)["reminder_minutes"] == 10, "no reminders field: the calendar's defaults"
assert _normalize({**raw, "reminders": {"useDefault": True}}, defaults)["reminder_minutes"] == 10
assert _normalize({**raw, "reminders": {"useDefault": True}}, [])["reminder_minutes"] is None, "no defaults"
assert "reminder_minutes" not in _normalize({**raw, "reminders": {"useDefault": True}}), "defaults not known"
all_day = {**raw, "start": {"date": "2026-12-20"}, "end": {"date": "2026-12-21"}, "reminders": {"useDefault": True}}
assert _normalize(all_day, defaults)["reminder_minutes"] is None, "the timed default doesn't apply to all-day"
own = {"useDefault": False, "overrides": [{"method": "popup", "minutes": 900}]}
assert _normalize({**all_day, "reminders": own}, defaults)["reminder_minutes"] == 900, "its own does"
both = {"useDefault": False, "overrides": [{"method": "popup", "minutes": 10}, {"method": "email", "minutes": 120},
                                           {"method": "popup", "minutes": 30}]}
assert _normalize({**raw, "reminders": both}, defaults)["reminder_minutes"] == 30, "the earliest popup"
assert _normalize({**raw, "reminders": both})["reminder_minutes"] == 30, "its own: defaults not needed"
email = {"useDefault": False, "overrides": [{"method": "email", "minutes": 60}]}
assert _normalize({**raw, "reminders": email}, defaults)["reminder_minutes"] is None
assert _normalize({**raw, "reminders": {"useDefault": False}}, defaults)["reminder_minutes"] is None
event = {"event_id": "x", "start": "2026-12-20T09:00:00Z", "end": "2026-12-20T10:00:00Z", "title": "T"}
assert _checked_event({**event, "reminder_minutes": 99999})["reminder_minutes"] is None
assert _checked_event({**event, "reminder_minutes": "10"})["reminder_minutes"] is None
assert "reminder_minutes" not in _checked_event(event), "a provider that doesn't report reminders"
print("ok: Google's popup reminder is read (its own, else the calendar default's); email-only and bad values are none")

# The events list carries the calendar's defaults: an event on them gets the default popup
import calendar_providers.google_calendar as g


class _Resp:
    status_code = 200

    def __init__(self, body):
        self.body = body

    def json(self):
        return self.body


real_get = g.requests.get
g.requests.get = lambda *a, **k: _Resp({"items": [raw], "defaultReminders": [{"method": "popup", "minutes": 15}]})
try:
    listed_events = g.GoogleCalendarProvider().list_events("tok", "cal", "2026-12-01T00:00:00Z")
finally:
    g.requests.get = real_get
assert listed_events[0]["reminder_minutes"] == 15, listed_events
print("ok: events listed from Google on the calendar's defaults get its default popup reminder")

db.close()
print("ALL PASSED")
