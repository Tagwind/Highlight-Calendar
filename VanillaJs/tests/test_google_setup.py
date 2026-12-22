"""Setting up Google Calendar from the app (blueprints/google_setup.py): the client from the file Google downloads or
typed in, checked with Google first, saved with the secret encrypted and never sent back; Settings beats .env; and
Google is offered as soon as it's saved, without a restart."""
import json
import os
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # VanillaJs
sys.path.insert(0, ROOT)
tmp = tempfile.mkdtemp()
os.environ["CALENDAR_DB_PATH"] = os.path.join(tmp, "test.db")
os.environ["FLASK_SECRET_KEY"] = "test"
os.environ["GOOGLE_CLIENT_ID"] = ""  # set before app.py loads .env, which never overrides what is already set
os.environ["GOOGLE_CLIENT_SECRET"] = ""
from cryptography.fernet import Fernet  # noqa: E402
os.environ["TOKEN_ENCRYPTION_KEY"] = Fernet.generate_key().decode()

import app as appmod  # noqa: E402
from blueprints import google_setup  # noqa: E402
from db import get_db  # noqa: E402

c = appmod.app.test_client()
URL = "/api/calendar-accounts/google/setup"
# Made up, and built from parts so GitHub's secret scanning doesn't take them for a real client
CLIENT_ID = "123456789012-" + "abcdef0123456789" * 2 + ".apps.googleusercontent." + "com"
SECRET = "GOCSPX" + "-" + "test" * 7
REDIRECT = "http://localhost:5000/auth/google/callback"

# What Google says, without asking it
answers = {"error": None}
checked = []


def fake_check(client_id, secret):
    checked.append((client_id, secret))
    if answers["error"] == "offline":
        raise OSError("no network")
    return answers["error"]


google_setup.check_with_google = fake_check
# Whether the client lists the forwarding page, without asking Google (test_sign_in_elsewhere.py covers it)
from calendar_providers import PROVIDERS  # noqa: E402
PROVIDERS["google"].redirect_registered = lambda uri: False


def providers():
    return [p["key"] for p in c.get("/api/calendar-accounts/providers").get_json()]


def client_file(kind="web", uris=(REDIRECT,), client_id=CLIENT_ID, secret=SECRET):
    return json.dumps({kind: {"client_id": client_id, "client_secret": secret, "project_id": "highlight",
                              "redirect_uris": list(uris)}})


# --- nothing set up: Google isn't offered, and the wizard learns what to register -------------------------------
s = c.get(URL).get_json()
assert s["configured"] is False and s["source"] is None and s["redirect_uri"] == REDIRECT, s
assert providers() == []
print("1 ok: before setup, Google isn't offered and the redirect URI to register is given")

# --- what's refused before Google is asked -------------------------------------------------------------------------
for body, words in (
    ({"client_json": "not json"}, "client_secret_"),
    ({"client_json": client_file(kind="installed")}, "Desktop app"),
    ({"client_json": client_file(uris=["http://localhost:5000/other"])}, "redirect URI"),
    ({"client_id": CLIENT_ID, "client_secret": ""}, "both"),
    ({"client_id": "my-client", "client_secret": SECRET}, "apps.googleusercontent.com"),
    ({"client_id": CLIENT_ID, "client_secret": "has spaces in it"}, "GOCSPX-"),
):
    r = c.put(URL, json=body)
    assert r.status_code == 400 and words in r.get_json()["error"], (body, r.get_json())
assert checked == [] and providers() == []
print("2 ok: a wrong file, a Desktop client, a missing redirect URI or a malformed ID or secret is explained")

# --- Google refuses it: not saved ------------------------------------------------------------------------------------
answers["error"] = "Google doesn't accept that client ID and secret."
r = c.put(URL, json={"client_id": CLIENT_ID, "client_secret": SECRET})
assert r.status_code == 400 and "doesn't accept" in r.get_json()["error"]
assert c.get(URL).get_json()["configured"] is False
print("3 ok: a client Google refuses isn't saved")

# --- the downloaded file: checked, saved encrypted, offered at once ------------------------------------------------
answers["error"] = None
r = c.put(URL, json={"client_json": client_file()})
assert r.status_code == 200, r.get_json()
s = r.get_json()
assert s["configured"] and s["source"] == "settings" and s["client_id"] == CLIENT_ID and s["warning"] is None, s
assert SECRET not in json.dumps(s) and checked[-1] == (CLIENT_ID, SECRET)
db = get_db()
stored = db.execute("SELECT value FROM app_settings WHERE key='google_client_secret'").fetchone()["value"]
db.close()
assert stored != SECRET and SECRET not in stored
assert providers() == ["google"]  # no restart
from calendar_providers.google_calendar import client_settings  # noqa: E402
assert client_settings() == (CLIENT_ID, SECRET, "settings")
print("4 ok: the downloaded file is checked, saved with the secret encrypted, and Google is offered straight away")

# --- Google can't be reached: saved, with a warning ---------------------------------------------------------------
answers["error"] = "offline"
r = c.put(URL, json={"client_id": CLIENT_ID, "client_secret": SECRET})
assert r.status_code == 200 and "unchecked" in r.get_json()["warning"], r.get_json()
answers["error"] = None
print("5 ok: when Google can't be reached it's saved anyway, and says so")

# --- .env is used when nothing is saved, and Settings beats it -------------------------------------------------------
os.environ["GOOGLE_CLIENT_ID"] = "999-env.apps.googleusercontent.com"
os.environ["GOOGLE_CLIENT_SECRET"] = "env-secret"
assert c.get(URL).get_json()["source"] == "settings"
s = c.delete(URL).get_json()
assert s["source"] == "env" and s["client_id"] == "999-env.apps.googleusercontent.com", s
os.environ["GOOGLE_CLIENT_ID"] = os.environ["GOOGLE_CLIENT_SECRET"] = ""
assert c.get(URL).get_json()["configured"] is False and providers() == []
print("6 ok: Settings beats .env, and removing it goes back to .env's, or to nothing")

print("\nALL PASSED")
