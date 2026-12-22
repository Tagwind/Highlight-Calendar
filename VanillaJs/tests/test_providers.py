"""Providers: provider metadata, form sign-in, incremental pulls, event validation, duplicate calendars."""
import os
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from urllib.parse import quote

tmp = tempfile.mkdtemp()
os.environ["CALENDAR_DB_PATH"] = os.path.join(tmp, "test.db")
os.environ.setdefault("FLASK_SECRET_KEY", "test")
os.environ["GOOGLE_CLIENT_ID"] = "client-x"
os.environ["GOOGLE_CLIENT_SECRET"] = "secret-x"
os.environ["OAUTH_REDIRECT_BASE"] = "https://cal.example/"
from cryptography.fernet import Fernet
os.environ["TOKEN_ENCRYPTION_KEY"] = Fernet.generate_key().decode()
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # VanillaJs
sys.path.insert(0, ROOT)

from flask import Flask
import calendar_providers
from calendar_providers.base import CalendarProvider, FullSyncRequiredError, InvalidCredentialsError
from db import get_db, init_db
from sync_engine import run_sync
from blueprints.events import events_bp
from blueprints.calendar_accounts import calendar_bp

NOW = datetime.now(timezone.utc).replace(microsecond=0)
iso = lambda d: d.strftime("%Y-%m-%dT%H:%M:%SZ")  # noqa: E731


class Dav(CalendarProvider):
    """A provider that signs in with a form and lists changes since a cursor (a logical clock)."""
    key = "dav"
    label = "Test DAV"
    icon = "server"
    auth_type = "form"
    supports_changes = True
    form_fields = (
        {"name": "server", "label": "Server", "type": "url"},
        {"name": "username", "label": "Username", "type": "text"},
        {"name": "password", "label": "App password", "type": "password"},
    )

    def __init__(self):
        self.events = {"home": {}, "shared": {}}
        self.deleted = []  # (calendar, event id, clock)
        self.clock = 0
        self.cursors, self.auths = [], []
        self.full_required = False
        self.extra = []  # raw items added to the next lists
        self.revoked = None

    def put(self, cal, eid, title, start, hours=1):
        self.clock += 1
        self.events[cal][eid] = {"event_id": eid, "title": title, "start": iso(start),
                                 "end": iso(start + timedelta(hours=hours)), "all_day": False,
                                 "etag": f"{eid}-{self.clock}", "updated": iso(NOW), "changed": self.clock}

    def drop(self, cal, eid):
        self.clock += 1
        del self.events[cal][eid]
        self.deleted.append((cal, eid, self.clock))

    def connect(self, fields):
        if fields["password"] != "right":
            raise InvalidCredentialsError("Wrong username or app password")
        return {"account_name": f"{fields['username']}@{fields['server']}",
                "credentials": {"user": fields["username"], "password": fields["password"]}}

    def revoke_access(self, credential):
        self.revoked = credential
        return True

    def list_calendars(self, auth):
        self.auths.append(auth)
        return [{"calendar_id": c, "summary": c, "color": "#00ff00", "access_role": "reader"} for c in self.events]

    def list_events(self, *a):
        raise AssertionError("a provider with list_changes is never asked for list_events")

    def list_changes(self, auth, cal, cursor, tmin, tmax=None):
        self.auths.append(auth)
        self.cursors.append(cursor)
        if cursor and self.full_required:
            self.full_required = False
            raise FullSyncRequiredError("too old")
        if cursor is None:
            items = list(self.events[cal].values())
        else:
            items = [e for e in self.events[cal].values() if e["changed"] > int(cursor)]
            items += [{"event_id": eid, "cancelled": True} for c, eid, t in self.deleted
                      if c == cal and t > int(cursor)]
        return [dict(e) for e in items] + [dict(e) for e in self.extra], str(self.clock)


class Unset(Dav):
    key = "unset"
    label = "Not set up"

    def is_configured(self):
        return False


dav, unset = Dav(), Unset()
calendar_providers.PROVIDERS["dav"] = dav
calendar_providers.PROVIDERS["unset"] = unset

init_db()
db = get_db()
app = Flask(__name__)
app.secret_key = "test"
for bp in (events_bp, calendar_bp):
    app.register_blueprint(bp)
c = app.test_client()


def ok(r, code=200):
    assert r.status_code == code, (r.status_code, r.get_data(as_text=True)[:300])
    return r.get_json()


def rows(cal):
    return {r["remote_event_id"]: r["title"] for r in db.execute(
        "SELECT remote_event_id, title FROM events WHERE remote_calendar_id=?", (cal,))}


# --- provider metadata --------------------------------------------------------------------------------------
providers = {p["key"]: p for p in ok(c.get("/api/calendar-accounts/providers"))}
assert "unset" not in providers, providers
assert providers["google"]["auth_type"] == "oauth" and providers["google"]["supports_write"] is True
assert providers["google"]["label"] == "Google Calendar" and providers["google"]["fields"] == []
assert providers["dav"]["auth_type"] == "form" and [f["name"] for f in providers["dav"]["fields"]] == \
    ["server", "username", "password"]
assert providers["google"]["connects_here"] and providers["dav"]["connects_here"], providers
# Google returning to localhost: from another device (a phone) it comes back through the forwarding page when the
# client lists it, else by pasting the address; on the wall display, straight back. A form needs neither
from blueprints import calendar_accounts as accounts  # noqa: E402
saved_base = os.environ["OAUTH_REDIRECT_BASE"]
os.environ["OAUTH_REDIRECT_BASE"] = "http://localhost:5000"
for registered, via in ((False, "paste"), (True, "forward")):
    accounts.forget_forward_checks()
    calendar_providers.PROVIDERS["google"].redirect_registered = lambda uri, registered=registered: registered
    phone = {p["key"]: p for p in ok(c.get("/api/calendar-accounts/providers",
                                           environ_base={"REMOTE_ADDR": "203.0.113.9"}))}
    assert phone["google"]["connect_via"] == via and phone["google"]["connects_here"], phone
    assert "connect_via" not in phone["dav"], phone
here = {p["key"]: p for p in ok(c.get("/api/calendar-accounts/providers"))}  # 127.0.0.1: the wall display
assert here["google"]["connect_via"] == "here", here
os.environ["OAUTH_REDIRECT_BASE"] = saved_base
print("4 ok: providers endpoint describes each configured provider, and where it can connect")

# --- OAuth redirect address comes from OAUTH_REDIRECT_BASE; wrong kinds of provider are 404 -----------------
r = c.get("/auth/google/login?sync_direction=pull")
assert r.status_code == 302
assert "redirect_uri=" + quote("https://cal.example/auth/google/callback", safe="") in r.headers["Location"], \
    r.headers["Location"]
assert c.get("/auth/dav/login").status_code == 404      # signs in with a form
assert c.get("/auth/unset/login").status_code == 404    # not set up here
assert c.get("/auth/nope/login").status_code == 404     # unknown
assert c.post("/api/calendar-accounts/connect/google", json={}).status_code == 404
del os.environ["GOOGLE_CLIENT_SECRET"]
assert "google" not in {p["key"] for p in ok(c.get("/api/calendar-accounts/providers"))}
assert c.get("/auth/google/login").status_code == 404
os.environ["GOOGLE_CLIENT_SECRET"] = "secret-x"
print("4 ok: redirect URI from the environment; providers not set up or of another kind are refused")

# --- connecting with a form ----------------------------------------------------------------------------------
form = {"server": "dav.example", "username": "kim", "password": "wrong"}
err = ok(c.post("/api/calendar-accounts/connect/dav", json={"fields": {**form, "username": " "}}), 400)
assert "Username" in err["error"], err
err = ok(c.post("/api/calendar-accounts/connect/dav", json={"fields": form}), 400)
assert err["error"] == "Wrong username or app password", err
err = ok(c.post("/api/calendar-accounts/connect/dav", json={"fields": {**form, "password": "right"},
                                                           "sync_direction": "two_way"}), 400)
assert "one way" in err["error"], err
assert db.execute("SELECT COUNT(*) FROM calendar_accounts").fetchone()[0] == 0
acc_id = ok(c.post("/api/calendar-accounts/connect/dav", json={"fields": {**form, "password": "right"}}),
            201)["account_id"]
acc = db.execute("SELECT * FROM calendar_accounts WHERE id=?", (acc_id,)).fetchone()
assert acc["auth_type"] == "form" and acc["email"] == "kim@dav.example" and acc["access_token"] is None
assert "right" not in acc["credentials"], "credentials are stored encrypted"
assert dav.auths[-1] == {"user": "kim", "password": "right"}
cals = {r["calendar_id"]: r for r in db.execute("SELECT * FROM synced_calendars WHERE account_id=?", (acc_id,))}
assert set(cals) == {"home", "shared"} and not any(r["sync_enabled"] for r in cals.values())
# Connecting again with the same name updates the account instead of adding another
again = ok(c.post("/api/calendar-accounts/connect/dav", json={"fields": {**form, "password": "right"}}), 201)
assert again["account_id"] == acc_id and db.execute("SELECT COUNT(*) FROM calendar_accounts").fetchone()[0] == 1
info = ok(c.get("/api/calendar-accounts"))[0]
assert info["auth_type"] == "form" and info["provider_label"] == "Test DAV" and info["supports_write"] is False
print("4 ok: form sign-in checks the fields, stores credentials encrypted, lists calendars switched off")

# --- incremental pulls ---------------------------------------------------------------------------------------
dav.put("home", "e1", "One", NOW + timedelta(days=1))
dav.put("home", "e2", "Two", NOW + timedelta(days=2))
dav.put("home", "e3", "Three", NOW + timedelta(days=3))
ok(c.post(f"/api/calendar-accounts/{acc_id}/calendars/select", json={"keep": [cals["home"]["id"]]}))
dav.cursors.clear()
out = run_sync(wait=True)
assert not out["errors"], out
assert dav.cursors == [None] and rows("home") == {"e1": "One", "e2": "Two", "e3": "Three"}
home = lambda: db.execute("SELECT * FROM synced_calendars WHERE id=?", (cals["home"]["id"],)).fetchone()  # noqa
first_cursor = home()["sync_cursor"]
assert first_cursor and home()["full_pull_at"]

dav.put("home", "e1", "One renamed", NOW + timedelta(days=1))
dav.drop("home", "e2")
dav.put("home", "e4", "Four", NOW + timedelta(days=4))
out = run_sync(wait=True)
assert dav.cursors[-1] == first_cursor, dav.cursors
assert rows("home") == {"e1": "One renamed", "e3": "Three", "e4": "Four"}, rows("home")
assert out["removed"] == 1, out
# Nothing changed: nothing comes back, and nothing is removed for not being listed
out = run_sync(wait=True)
assert out["imported"] == 0 and out["removed"] == 0 and len(rows("home")) == 3, out
print("4 ok: pulls after the first fetch only changes, and deletions reported as cancelled remove the event")

# A cursor the provider can't use any more: the pull falls back to a full one
dav.full_required = True
dav.cursors.clear()
run_sync(wait=True)
assert dav.cursors[0] is not None and dav.cursors[1] is None, dav.cursors
# Full pulls also happen every FULL_PULL_EVERY, and they remove events missing from the full list
db.execute("UPDATE synced_calendars SET full_pull_at=datetime('now', '-7 hours') WHERE id=?", (cals["home"]["id"],))
db.execute("INSERT INTO events (title, start_time, end_time, source, account_id, remote_calendar_id, remote_event_id, "
           "updated_at) VALUES ('Missed', ?, ?, 'dav', ?, 'home', 'ghost', datetime('now', '-1 hour'))",
           (iso(NOW + timedelta(days=5)), iso(NOW + timedelta(days=5, hours=1)), acc_id))
db.commit()
dav.cursors.clear()
out = run_sync(wait=True)
assert dav.cursors == [None] and "ghost" not in rows("home"), (dav.cursors, rows("home"))
# Switching a calendar off and on starts again with a full pull
ok(c.post(f"/api/synced-calendars/{cals['home']['id']}/set", json={"enabled": False}))
ok(c.post(f"/api/synced-calendars/{cals['home']['id']}/set", json={"enabled": True}))
assert home()["sync_cursor"] is None
dav.cursors.clear()
run_sync(wait=True)
assert dav.cursors == [None]
print("4 ok: full pulls when the cursor is refused, every hour, and after a calendar is switched back on")

# --- malformed events are skipped ----------------------------------------------------------------------------
db.execute("UPDATE synced_calendars SET full_pull_at=datetime('now', '-7 hours') WHERE id=?", (cals["home"]["id"],))
db.commit()
dav.extra = [
    {"event_id": "bad1", "title": "No offset", "start": "2026-12-20T09:00:00", "end": "2026-12-20T10:00:00"},
    {"event_id": "bad2", "title": "No start", "end": iso(NOW)},
    {"title": "No id", "start": iso(NOW), "end": iso(NOW)},
    {"event_id": "bad3", "title": "Bad day", "start": "someday", "end": "2026-12-21", "all_day": True},
    {"event_id": "fine", "title": None, "start": "2026-12-20", "end": "2026-12-21", "all_day": True},
]
dav.drop("home", "e3")  # would be removed by a full pull, but not while some events couldn't be read
out = run_sync(wait=True)
got = rows("home")
assert "fine" in got and got["fine"] == "(no title)" and not {"bad1", "bad2", "bad3"} & set(got), got
assert "e3" in got, "a full pull with unreadable events must not remove events it didn't see"
dav.extra = []
db.execute("UPDATE synced_calendars SET full_pull_at=datetime('now', '-7 hours') WHERE id=?", (cals["home"]["id"],))
db.execute("UPDATE events SET updated_at=datetime('now', '-1 hour')")  # past the just-pushed guard
db.commit()
run_sync(wait=True)
assert "e3" not in rows("home") and "fine" not in rows("home")
print("4 ok: malformed events are skipped, and then nothing is removed for being missing")

# --- the same calendar through two accounts ------------------------------------------------------------------
acc2 = ok(c.post("/api/calendar-accounts/connect/dav",
                 json={"fields": {"server": "dav.example", "username": "lee", "password": "right"}}), 201)["account_id"]
shared1 = cals["shared"]["id"]
shared2 = db.execute("SELECT id FROM synced_calendars WHERE account_id=? AND calendar_id='shared'",
                     (acc2,)).fetchone()[0]
ok(c.post(f"/api/synced-calendars/{shared1}/set", json={"enabled": True}))
err = ok(c.post(f"/api/synced-calendars/{shared2}/set", json={"enabled": True}), 409)
assert "kim@dav.example" in err["error"], err
picked = ok(c.post(f"/api/calendar-accounts/{acc2}/calendars/select", json={"keep": [shared2]}))
assert picked["duplicates"] == 1 and picked["kept"] == 0, picked
listed = {a["id"]: a for a in ok(c.get("/api/calendar-accounts"))}
assert [cal["calendar_id"] for cal in listed[acc2]["calendars"]] == ["shared"], "only the picked one is listed"
listed = {a["id"]: a for a in ok(c.get("/api/calendar-accounts?all=1"))}
via = {cal["calendar_id"]: cal["synced_via"] for cal in listed[acc2]["calendars"]}
assert via == {"shared": "kim@dav.example", "home": "kim@dav.example"}, via  # the fake's ids are global
# Switched off in the first account, it can be synced through the second
ok(c.post(f"/api/synced-calendars/{shared1}/set", json={"enabled": False}))
ok(c.post(f"/api/synced-calendars/{shared2}/set", json={"enabled": True}))
print("4 ok: a calendar shared with two accounts is synced through only one of them")

# A picked calendar switched off in Settings stays listed there, to switch back on; unpicked ones stay hidden
listed = {a["id"]: a for a in ok(c.get("/api/calendar-accounts"))}
assert [cal["calendar_id"] for cal in listed[acc_id]["calendars"] if cal["id"] == shared1] == ["shared"],     "switched on in Settings once (so chosen), then off: still listed"
db.execute("INSERT INTO synced_calendars (account_id, calendar_id, summary) VALUES (?, 'later', 'Added later')",
           (acc2,))
db.commit()
listed = {a["id"]: a for a in ok(c.get("/api/calendar-accounts"))}
assert "later" not in [cal["calendar_id"] for cal in listed[acc2]["calendars"]], "new at the provider: hidden"
print("4 ok: only calendars picked in the wizard are listed, switched on or off")

# --- a change an incremental pull can't see: the Sync button still brings it in ------------------------------
# Like Google, where changing only an event's reminder gives it a new etag but not a new `updated` time, so a list
# of changes since the last pull leaves it out
home_id = cals["home"]["id"]
db.execute("UPDATE synced_calendars SET full_pull_at=datetime('now', '-7 hours') WHERE id=?", (home_id,))
db.commit()
dav.put("home", "remind", "Reminder later", NOW + timedelta(days=3))
run_sync(wait=True)  # a full pull (due): the event comes in, no reminder
reminder = lambda: db.execute(  # noqa: E731
    "SELECT reminder_minutes FROM events WHERE remote_event_id='remind'").fetchone()[0]
assert reminder() is None
dav.events["home"]["remind"].update(reminder_minutes=60, etag="remind-new")  # "changed" stays: not listed as changed
run_sync(wait=True)  # scheduled: incremental, and the full pull isn't due for an hour
assert reminder() is None, "an incremental pull can't see it"
ok(c.post(f"/api/calendar/sync?account_id={acc_id}"))
assert reminder() == 60, "the Sync button does a full pull"
assert dav.cursors[-1] is None
print("4 ok: the Sync button does a full pull, so changes an incremental pull misses come in")

# --- disconnect revokes with the stored credentials ----------------------------------------------------------
ok(c.delete(f"/api/calendar-accounts/{acc2}"))
assert dav.revoked == {"user": "lee", "password": "right"}, dav.revoked
print("4 ok: disconnecting a form account revokes with its credentials")

# --- a provider no longer set up on the server: its account fails cleanly ------------------------------------
from token_crypto import encrypt_token  # noqa: E402
db.execute("INSERT INTO calendar_accounts (provider, email, auth_type, credentials) VALUES ('unset', 'x', 'form', ?)",
           (encrypt_token("{}"),))
db.commit()
out = run_sync(wait=True)
assert any("isn't set up" in e for e in out["errors"]), out
assert db.execute("SELECT status FROM calendar_accounts WHERE provider='unset'").fetchone()[0] == "error"
print("4 ok: an account whose provider isn't set up any more is marked failing, the others still sync")

# --- switching to pull-only clears the 'changes couldn't be sent' notification ----------------------------
db.execute("INSERT INTO notifications (key, title, created_at) VALUES (?, 'x', '2026-01-01')",
           (f"push-failing:{acc_id}",))
db.commit()
ok(c.post(f"/api/calendar-accounts/{acc_id}/sync-direction", json={"direction": "pull"}))
assert not db.execute("SELECT 1 FROM notifications WHERE key=?", (f"push-failing:{acc_id}",)).fetchone()
print("4 ok: switching an account to pull-only removes its push-failing notification")

# --- the schema rejects an account without what its sign-in needs --------------------------------------------
import sqlite3  # noqa: E402
for sql in ("INSERT INTO calendar_accounts (provider, email) VALUES ('google', 'no-tokens')",
            "INSERT INTO calendar_accounts (provider, email, auth_type) VALUES ('dav', 'no-creds', 'form')",
            "INSERT INTO calendar_accounts (provider, email, auth_type, credentials) VALUES ('dav', 'y', 'magic', 'c')"):
    try:
        db.execute(sql)
        raise AssertionError(f"should be refused: {sql}")
    except sqlite3.IntegrityError:
        db.rollback()
print("4 ok: accounts must carry tokens (oauth) or credentials (form)")

db.close()
print("ALL PASSED")
