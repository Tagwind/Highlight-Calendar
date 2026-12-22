"""Hardening: requests from other sites are refused, bad bodies get a 400 (not a 500), a failed OAuth sign-in goes
back to the wizard with the reason, only one process runs the background jobs, auto-sync off is respected."""
import os
import subprocess
import sys
import tempfile
from urllib.parse import parse_qs, urlsplit

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # VanillaJs
sys.path.insert(0, ROOT)
tmp = tempfile.mkdtemp()
# Set before app.py loads .env, which never overrides what is already set
os.environ["CALENDAR_DB_PATH"] = os.path.join(tmp, "test.db")
os.environ["FLASK_SECRET_KEY"] = "test"
os.environ["GOOGLE_CLIENT_ID"] = "client-x"
os.environ["GOOGLE_CLIENT_SECRET"] = "secret-x"
os.environ["ALLOWED_ORIGINS"] = "http://localhost:4200, https://other.example/"
from cryptography.fernet import Fernet  # noqa: E402
os.environ["TOKEN_ENCRYPTION_KEY"] = Fernet.generate_key().decode()

import app as appmod  # noqa: E402
from calendar_providers import PROVIDERS  # noqa: E402
from calendar_providers.base import ProviderError  # noqa: E402
from db import get_db, DB_PATH  # noqa: E402

assert DB_PATH == os.environ["CALENDAR_DB_PATH"]
app = appmod.app
c = app.test_client()


def status(method, url, **kw):
    return c.open(url, method=method, **kw).status_code


# --- requests from other sites ---------------------------------------------------------------------------------
body = {"enabled": True}
assert status("POST", "/api/settings/auto-sync", json=body, headers={"Origin": "http://evil.example"}) == 403
r = c.post("/api/settings/auto-sync", json=body, headers={"Origin": "http://evil.example"})
assert r.get_json() == {"error": "Requests from other sites aren't allowed"}, r.get_json()
assert status("DELETE", "/api/calendar-accounts/1", headers={"Origin": "http://evil.example"}) == 403
assert status("POST", "/api/calendar/sync", headers={"Sec-Fetch-Site": "cross-site"}) == 403
assert status("POST", "/api/calendar/sync", headers={"Origin": "null"}) == 403  # sandboxed frames, file: pages
# The app's own pages, the dev server and listed origins, and clients that say nothing (curl) are let through
assert status("POST", "/api/settings/auto-sync", json=body, headers={"Origin": "http://localhost"}) == 200
assert status("POST", "/api/settings/auto-sync", json=body, headers={"Origin": "http://localhost:4200"}) == 200
assert status("POST", "/api/settings/auto-sync", json=body, headers={"Origin": "https://other.example"}) == 200
assert status("POST", "/api/settings/auto-sync", json=body, headers={"Sec-Fetch-Site": "same-origin"}) == 200
assert status("POST", "/api/settings/auto-sync", json=body) == 200
# Reading is never blocked
assert status("GET", "/api/calendar-accounts", headers={"Origin": "http://evil.example"}) == 200
# A body that isn't JSON (what a cross-site form can send without the browser asking first)
r = c.post("/api/settings/auto-sync", data="enabled=1", content_type="application/x-www-form-urlencoded")
assert r.status_code == 415 and "JSON" in r.get_json()["error"], (r.status_code, r.get_json())
assert status("POST", "/api/settings/auto-sync", data='{"enabled": true}', content_type="text/plain") == 415
print("5 ok: requests from other sites and non-JSON bodies are refused; the app's own requests go through")

# --- bad bodies are a 400 with a message, not a 500 ------------------------------------------------------------
for method, url in (("POST", "/api/settings/auto-sync"), ("POST", "/api/events"), ("PUT", "/api/events/1"),
                    ("POST", "/api/calendar-accounts/1/sync-direction"), ("POST", "/api/synced-calendars/1/set")):
    r = c.open(url, method=method, data="{not json", content_type="application/json")
    assert r.status_code == 400 and r.get_json()["error"] == "Expected a JSON object", (url, r.status_code)
    r = c.open(url, method=method, json=[1, 2])
    assert r.status_code == 400, (url, r.status_code)
r = c.post("/api/calendar-accounts/1/calendars/select", json={"keep": ["a"]})
assert r.status_code == 400 and "keep" in r.get_json()["error"]
# An empty body is fine where nothing is required
assert status("POST", "/api/calendar/sync") == 200
print("5 ok: malformed or non-object JSON gets a 400 with a message")


# --- a sign-in that fails goes back to the wizard with the reason ---------------------------------------------
def wizard_message(response):
    assert response.status_code == 302, response.status_code
    target = urlsplit(response.headers["Location"])
    assert target.path == "/", target
    fragment = parse_qs(target.fragment)
    assert fragment["connect-wizard"] == ["error"], fragment
    return fragment["message"][0]


def start_sign_in():
    r = c.get("/auth/google/login?sync_direction=two_way")
    assert r.status_code == 302
    return parse_qs(urlsplit(r.headers["Location"]).query)["state"][0]


state = start_sign_in()
assert "cancelled" in wizard_message(c.get(f"/auth/google/callback?error=access_denied&state={state}"))
start_sign_in()
assert "expired" in wizard_message(c.get("/auth/google/callback?state=forged&code=x"))
# The state is used once: replaying it is refused too
state = start_sign_in()
c.get(f"/auth/google/callback?error=access_denied&state={state}")
assert "expired" in wizard_message(c.get(f"/auth/google/callback?state={state}&code=x"))
state = start_sign_in()
assert "didn't send" in wizard_message(c.get(f"/auth/google/callback?state={state}"))

google = PROVIDERS["google"]
real_exchange = google.exchange_code
google.exchange_code = lambda code, uri: (_ for _ in ()).throw(ProviderError("invalid_grant"))
state = start_sign_in()
assert "invalid_grant" in wizard_message(c.get(f"/auth/google/callback?state={state}&code=x"))
# New account without a refresh token: nothing is saved, and the message says what to do
google.exchange_code = lambda code, uri: {"access_token": "a", "refresh_token": None, "expires_in": 3600,
                                          "email": "new@x", "scopes": None}
state = start_sign_in()
assert "offline access" in wizard_message(c.get(f"/auth/google/callback?state={state}&code=x"))
db = get_db()
assert not db.execute("SELECT 1 FROM calendar_accounts").fetchone()
# Connected, but the calendar list can't be fetched: the account is kept, and the message says so
google.exchange_code = lambda code, uri: {"access_token": "a", "refresh_token": "r", "expires_in": 3600,
                                          "email": "new@x", "scopes": None}
real_list = google.list_calendars
google.list_calendars = lambda auth: (_ for _ in ()).throw(ProviderError("Google is down"))
state = start_sign_in()
assert "couldn't be fetched yet" in wizard_message(c.get(f"/auth/google/callback?state={state}&code=x"))
assert db.execute("SELECT sync_direction FROM calendar_accounts WHERE email='new@x'").fetchone()[0] == "two_way"
# And when it works, on to picking calendars
google.list_calendars = lambda auth: [{"calendar_id": "new@x", "summary": "Main", "color": None,
                                       "access_role": "owner"}]
state = start_sign_in()
r = c.get(f"/auth/google/callback?state={state}&code=x")
assert r.headers["Location"].startswith("http://localhost/#connect-wizard=pick-calendars&account_id="), \
    r.headers["Location"]

# Started on the app's .local name: Google returns to localhost (a different address, so no shared cookie), and the
# browser is sent back to the .local address it started on
import mdns  # noqa: E402
local_host = f"{mdns.announced_host()}:5000"
r = c.get("/auth/google/login", headers={"Host": local_host})
assert r.status_code == 302 and "accounts.google.com" in r.headers["Location"], r.headers["Location"]
auth = parse_qs(urlsplit(r.headers["Location"]).query)
assert auth["redirect_uri"] == ["http://localhost:5000/auth/google/callback"], auth["redirect_uri"]
r = c.get(f"/auth/google/callback?state={auth['state'][0]}&code=x")  # arrives on localhost, no cookie needed
assert r.headers["Location"].startswith(f"http://{local_host}/#connect-wizard=pick-calendars"), r.headers["Location"]
# A made-up Host isn't returned to: that would make the callback a redirect to any site
r = c.get("/auth/google/login", headers={"Host": "evil.example"})
state = parse_qs(urlsplit(r.headers["Location"]).query)["state"][0]
r = c.get(f"/auth/google/callback?state={state}&code=x")
assert r.headers["Location"].startswith("/#connect-wizard=pick-calendars"), r.headers["Location"]
# A state signed by another server (another secret) is refused
from itsdangerous import URLSafeTimedSerializer  # noqa: E402
other = URLSafeTimedSerializer("other-secret", salt="calendar-oauth-state").dumps(
    {"provider": "google", "direction": None, "return_to": None, "nonce": "n"})
assert "expired" in wizard_message(c.get(f"/auth/google/callback?state={other}&code=x"))

# From a phone, /login (same tab, back to localhost) isn't the way: the wizard starts it (test_sign_in_elsewhere.py)
phone = {"REMOTE_ADDR": "192.0.2.77"}
msg = wizard_message(c.get("/auth/google/login", environ_base=phone))
assert "Connect a calendar" in msg, msg
# ...unless the redirect isn't localhost (an https address set up for it), which any device can return to
os.environ["OAUTH_REDIRECT_BASE"] = "https://calendar.example"
r = c.get("/auth/google/login", environ_base=phone)
assert "accounts.google.com" in r.headers["Location"], r.headers["Location"]
del os.environ["OAUTH_REDIRECT_BASE"]
google.exchange_code, google.list_calendars = real_exchange, real_list
print("5 ok: a failed or cancelled sign-in returns to the wizard with the reason; it works from the .local "
      "address, and from another device it's started by the wizard")

# --- only one process runs the background jobs -----------------------------------------------------------------
assert appmod.scheduler.running, "the first process to start runs the jobs"
lock = DB_PATH + ".scheduler.lock"
other = subprocess.run(
    [sys.executable, "-c", "import sys; sys.path.insert(0, sys.argv[1]); from scheduler import claim_scheduler; "
     "print(claim_scheduler(sys.argv[2]))", ROOT, lock],
    capture_output=True, text=True, timeout=60,
)
assert other.stdout.strip() == "False", (other.stdout, other.stderr)
free = os.path.join(tmp, "free.lock")
other = subprocess.run(
    [sys.executable, "-c", "import sys; sys.path.insert(0, sys.argv[1]); from scheduler import claim_scheduler; "
     "print(claim_scheduler(sys.argv[2]))", ROOT, free],
    capture_output=True, text=True, timeout=60,
)
assert other.stdout.strip() == "True", (other.stdout, other.stderr)
print("5 ok: a second process doesn't start the background jobs while the first holds the lock")

# --- the scheduled sync checks the saved setting on every run --------------------------------------------------
calls = []
real_run_sync = appmod.run_sync
appmod.run_sync = lambda *a, **k: calls.append(1)
db.execute("UPDATE app_settings SET value='0' WHERE key='auto_sync_enabled'")
db.commit()
appmod.scheduled_sync()
assert calls == []
db.execute("UPDATE app_settings SET value='1' WHERE key='auto_sync_enabled'")
db.commit()
appmod.scheduled_sync()
assert calls == [1]
appmod.run_sync = real_run_sync
print("5 ok: the scheduled sync does nothing while auto-sync is off")

# --- production server settings --------------------------------------------------------------------------------
settings = {}
with open(os.path.join(ROOT, "gunicorn.conf.py"), encoding="utf-8") as f:
    exec(f.read(), settings)
assert settings["workers"] == 1 and settings["preload_app"] is False and settings["threads"] >= 2
print("5 ok: gunicorn runs one worker, not preloaded")

db.close()
appmod.scheduler.shutdown(wait=False)
print("ALL PASSED")
sys.stdout.flush()  # os._exit skips the usual flush, and a runner reading through a pipe would miss this
os._exit(0)  # the scheduler's thread pool would otherwise keep the process alive a moment
