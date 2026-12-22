"""Connecting a Google account from another device (a phone, a computer), where Google can't come back to localhost
(blueprints/calendar_accounts.py, "Signing in from another device"): through the forwarding page when the client
lists it, else by pasting the address the sign-in ended on; the waiting wizard learns how it went; a state works
once; and checking whether the client lists an address asks Google's sign-in page, not the token endpoint."""
import base64
import os
import sys
import tempfile
from urllib.parse import parse_qs, quote, urlsplit

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # VanillaJs
sys.path.insert(0, ROOT)
tmp = tempfile.mkdtemp()
os.environ["CALENDAR_DB_PATH"] = os.path.join(tmp, "test.db")
os.environ["FLASK_SECRET_KEY"] = "test"
os.environ["GOOGLE_CLIENT_ID"] = "client-x.apps.googleusercontent.com"
os.environ["GOOGLE_CLIENT_SECRET"] = "secret-x"
from cryptography.fernet import Fernet  # noqa: E402
os.environ["TOKEN_ENCRYPTION_KEY"] = Fernet.generate_key().decode()

import app as appmod  # noqa: E402
import mdns  # noqa: E402
from blueprints import calendar_accounts as accounts  # noqa: E402
from blueprints import google_setup  # noqa: E402
from calendar_providers import PROVIDERS  # noqa: E402
from calendar_providers import google_calendar  # noqa: E402

c = appmod.app.test_client()
google = PROVIDERS["google"]
PHONE = {"REMOTE_ADDR": "192.168.1.77"}
HOME = f"{mdns.announced_host()}:5000"  # the address the phone opened the calendar at

exchanged = []
google.exchange_code = lambda code, uri: exchanged.append((code, uri)) or {
    "access_token": "a", "refresh_token": "r", "expires_in": 3600, "email": f"{code}@x", "scopes": None}
google.list_calendars = lambda auth: [{"calendar_id": "main", "summary": "Main", "color": None,
                                       "access_role": "owner"}]
registered = {"forward": True}
google.redirect_registered = lambda uri: registered["forward"] if uri == accounts.FORWARD_URI else True


def start(direction="two_way"):
    r = c.post("/api/calendar-accounts/oauth/start", json={"provider": "google", "sync_direction": direction},
               environ_base=PHONE, headers={"Host": HOME})
    assert r.status_code == 200, r.get_json()
    started = r.get_json()
    auth = {k: v[0] for k, v in parse_qs(urlsplit(started["url"]).query).items()}
    return started, auth


def result(sign_in):
    return c.get(f"/api/calendar-accounts/oauth/{sign_in}").get_json()


# --- through the forwarding page --------------------------------------------------------------------------------
started, auth = start()
assert started["via"] == "forward" and auth["redirect_uri"] == accounts.FORWARD_URI, (started, auth)
prefix, _, signed = auth["state"].partition("~")
origin = base64.urlsafe_b64decode(prefix + "=" * (-len(prefix) % 4)).decode()
assert origin == f"http://{HOME}", origin  # where the forwarding page sends the browser
assert result(started["sign_in"]) == {"state": "waiting"}
# The forwarding page sends the phone's browser on to the calendar with Google's code and state as they were
r = c.get(f"/auth/google/callback?code=forwarded&state={quote(auth['state'])}", environ_base=PHONE,
          headers={"Host": HOME})
assert r.status_code == 200 and "forwarded@x is connected" in r.get_data(as_text=True), r.get_data(as_text=True)
assert exchanged[-1] == ("forwarded", accounts.FORWARD_URI), exchanged
done = result(started["sign_in"])
assert done["state"] == "done" and done["account_id"], done
print("1 ok: through the forwarding page, the sign-in comes back to the calendar and the waiting wizard hears")

# --- pasting, when the client doesn't list the forwarding page ----------------------------------------------------
registered["forward"] = False
accounts.forget_forward_checks()
started, auth = start("pull")
assert started["via"] == "paste" and auth["redirect_uri"] == "http://localhost:5000/auth/google/callback", auth
assert "~" not in auth["state"]
ended_on = f"http://localhost:5000/auth/google/callback?state={quote(auth['state'])}&code=pasted&scope=email"
r = c.post("/api/calendar-accounts/oauth/finish", json={"address": f"  {ended_on} "}, environ_base=PHONE)
assert r.status_code == 200 and r.get_json()["account_id"], r.get_json()
assert exchanged[-1] == ("pasted", "http://localhost:5000/auth/google/callback"), exchanged
assert result(started["sign_in"])["state"] == "done"
r = c.post("/api/calendar-accounts/oauth/finish", json={"address": ended_on}, environ_base=PHONE)
assert r.status_code == 400 and "already used" in r.get_json()["error"], r.get_json()
print("2 ok: without it, the address the sign-in ended on is pasted into the wizard, once")

# The forwarding page's own address works the same, when it couldn't reach the calendar
registered["forward"] = True
accounts.forget_forward_checks()
started, auth = start()
page = f"{accounts.FORWARD_URI}?state={quote(auth['state'])}&code=fromforwardpage"
r = c.post("/api/calendar-accounts/oauth/finish", json={"address": page}, environ_base=PHONE)
assert r.status_code == 200 and exchanged[-1] == ("fromforwardpage", accounts.FORWARD_URI), r.get_json()

# --- what goes wrong ----------------------------------------------------------------------------------------------
for address, words in (("", "Paste the whole address"),
                       ("http://localhost:5000/", "isn't the address the sign-in ended on"),
                       ("http://localhost:5000/auth/google/callback?state=forged&code=x", "expired")):
    r = c.post("/api/calendar-accounts/oauth/finish", json={"address": address}, environ_base=PHONE)
    assert r.status_code == 400 and words in r.get_json()["error"], (address, r.get_json())
started, auth = start()  # cancelled at Google: the forwarding page brings back error=access_denied
r = c.get(f"/auth/google/callback?error=access_denied&state={quote(auth['state'])}", environ_base=PHONE)
assert r.status_code == 200 and "cancelled" in r.get_data(as_text=True)
failed = result(started["sign_in"])
assert failed["state"] == "failed" and "cancelled" in failed["error"], failed
r = c.post("/api/calendar-accounts/oauth/start", json={"provider": "nope"}, environ_base=PHONE)
assert r.status_code == 404
print("3 ok: a wrong paste, a forged state, a cancelled sign-in and an unknown provider are each explained")

# --- on the wall display it's still straight back to localhost, in the same tab ------------------------------------
r = c.post("/api/calendar-accounts/oauth/start", json={"provider": "google"})
assert r.get_json()["via"] == "here"
r = c.get("/auth/google/login")
assert "redirect_uri=" + quote("http://localhost:5000/auth/google/callback", safe="") in r.headers["Location"]
print("4 ok: on the device the app runs on, nothing changes")

# --- asking Google whether the client lists an address ------------------------------------------------------------
class Resp:
    def __init__(self, status, location="", body=None):
        self.status_code, self.headers, self._body = status, {"location": location}, body or {}

    def json(self):
        return self._body


asked = []


def sign_in_page(url, params=None, allow_redirects=True, timeout=None):
    asked.append(params)
    if params["redirect_uri"] == accounts.FORWARD_URI:
        return Resp(302, "https://accounts.google.com/signin/oauth/error?authError=x")
    return Resp(302, "https://accounts.google.com/v3/signin/identifier?x")


google_calendar.requests.get = sign_in_page
del google.redirect_registered  # the real one again
assert google.redirect_registered(accounts.FORWARD_URI) is False
assert google.redirect_registered("http://localhost:5000/auth/google/callback") is True
assert set(asked[0]) == {"client_id", "redirect_uri", "response_type", "scope"}  # no secret goes to it
accounts.forget_forward_checks()
status = c.get("/api/calendar-accounts/google/setup").get_json()
assert status["forward_uri"] == accounts.FORWARD_URI and status["forward_ready"] is False, status
# Saving a client checks its redirect address there too (the token endpoint refuses the made-up code first)
google_setup.requests.post = lambda *a, **k: Resp(400, body={"error": "invalid_grant"})
google_calendar.requests.get = lambda url, **k: Resp(302, "https://accounts.google.com/signin/oauth/error?x")
assert "doesn't have this calendar's redirect URI" in google_setup.check_with_google("id", "secret")
google_calendar.requests.get = sign_in_page
assert google_setup.check_with_google("id", "secret") is None
print("5 ok: whether the client lists an address is asked of Google's sign-in page, with no secret")

print("\nALL PASSED")
