"""Smart Home: off on a new install, turned on and off from Settings, and "Sign in with Home Assistant" against a
stand-in for HA: the code traded for a login, a long-lived token made and kept encrypted, the short login revoked,
a bad or replayed sign-in refused, signing in again replacing the old token, and disconnecting deleting it in HA."""
import json
import os
import sys
import tempfile
from urllib.parse import parse_qs, urlsplit

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # VanillaJs
sys.path.insert(0, ROOT)
tmp = tempfile.mkdtemp()
# Set before app.py loads .env, which never overrides what is already set
os.environ["CALENDAR_DB_PATH"] = os.path.join(tmp, "test.db")
os.environ["FLASK_SECRET_KEY"] = "test"
os.environ["HERMES_WEBHOOK_URL"] = ""
from cryptography.fernet import Fernet  # noqa: E402
os.environ.setdefault("TOKEN_ENCRYPTION_KEY", Fernet.generate_key().decode())

import app as appmod  # noqa: E402
import home_assistant as ha  # noqa: E402
from db import get_db  # noqa: E402

c = appmod.app.test_client()


# --- a stand-in for Home Assistant -------------------------------------------------------------------------------
class FakeHA:
    def __init__(self):
        self.codes = {}  # code -> client_id it was given to
        self.refresh_tokens = set()  # short logins (from /auth/token) still valid
        self.long_lived = {}  # token -> id, the long-lived tokens that exist
        self.posts = []
        self.reachable = True
        self.drop_on_delete = False  # HA closing the socket before answering a delete

    def post(self, url, data=None, timeout=None):
        self.posts.append((url, data))
        if not self.reachable:
            raise ha.requests.ConnectionError("down")
        if url == "http://ha.test:8123/auth/token":
            if self.codes.pop(data.get("code"), None) != data.get("client_id"):
                return FakeResponse(400, {"error": "invalid_request"})
            refresh = f"refresh-{len(self.posts)}"
            self.refresh_tokens.add(refresh)
            return FakeResponse(200, {"access_token": "short-access", "refresh_token": refresh, "expires_in": 1800})
        if url == "http://ha.test:8123/auth/revoke":
            self.refresh_tokens.discard(data["token"])
            return FakeResponse(200, {})
        raise AssertionError(url)

    def connect(self, url, timeout=None):
        assert url == "ws://ha.test:8123/api/websocket", url
        if not self.reachable:
            raise ConnectionRefusedError()
        return FakeSocket(self)


class FakeResponse:
    def __init__(self, status, body):
        self.status_code, self._body = status, body

    def json(self):
        return self._body


class FakeSocket:
    def __init__(self, home):
        self.home, self.token, self.outbox = home, None, [{"type": "auth_required"}]

    def recv(self):
        if not self.outbox:
            raise ha.websocket.WebSocketConnectionClosedException("closed")
        return json.dumps(self.outbox.pop(0))

    def send(self, raw):
        msg = json.loads(raw)
        if msg["type"] == "auth":
            ok = msg["access_token"] == "short-access" or msg["access_token"] in self.home.long_lived
            self.token = msg["access_token"]
            self.outbox.append({"type": "auth_ok" if ok else "auth_invalid"})
            return
        result = self.answer(msg)
        if result is not None:
            self.outbox.append({"id": msg["id"], "type": "result", "success": True, "result": result})

    def answer(self, msg):
        if msg["type"] == "auth/long_lived_access_token":
            assert msg["client_name"] == "Highlight Calendar" and msg["lifespan"] == 3650
            token = f"long-{len(self.home.long_lived) + 1}"
            self.home.long_lived[token] = f"id-{token}"
            return token
        if msg["type"] == "auth/current_user":
            return {"name": "Taylor"}
        if msg["type"] == "get_config":
            return {"location_name": "Our House"}
        if msg["type"] == "auth/refresh_tokens":
            return [{"id": i, "is_current": t == self.token} for t, i in self.home.long_lived.items()]
        if msg["type"] == "auth/delete_refresh_token":
            self.home.long_lived = {t: i for t, i in self.home.long_lived.items() if i != msg["refresh_token_id"]}
            return None if self.home.drop_on_delete else {}
        raise AssertionError(msg)

    def close(self):
        pass


home = FakeHA()
ha.requests.post = home.post
ha.websocket.create_connection = home.connect


def sign_in(address="ha.test:8123"):
    """Clicks "Sign in with Home Assistant" and signs in on HA. Returns where the browser lands."""
    r = c.get("/auth/home-assistant/login", query_string={"url": address})
    assert r.status_code == 302, r.status_code
    to = urlsplit(r.headers["Location"])
    assert f"{to.scheme}://{to.netloc}{to.path}" == "http://ha.test:8123/auth/authorize", r.headers["Location"]
    q = {k: v[0] for k, v in parse_qs(to.query).items()}
    assert q["response_type"] == "code" and q["client_id"] == "http://localhost/", q
    assert q["redirect_uri"] == "http://localhost/auth/home-assistant/callback", q
    code = f"code-{len(home.posts)}"
    home.codes[code] = q["client_id"]  # the person signs in on HA
    return c.get("/auth/home-assistant/callback", query_string={"code": code, "state": q["state"]})


def settings():
    return c.get("/api/settings/smart-home").get_json()


def landed_with_error(r):
    to = urlsplit(r.headers["Location"])
    assert to.path == "/settings", r.headers["Location"]
    fragment = {k: v[0] for k, v in parse_qs(to.fragment).items()}
    assert fragment["smart-home"] == "error", fragment
    return fragment["message"]


# --- off on a new install, and not connected ---------------------------------------------------------------------
assert settings() == {"enabled": False, "url": "", "connected": False, "user": "", "home": ""}

# --- the switch --------------------------------------------------------------------------------------------------
r = c.patch("/api/settings/smart-home", json={"enabled": True})
assert r.status_code == 200 and r.get_json()["enabled"] is True, r.get_json()
assert settings()["enabled"] is True
assert c.patch("/api/settings/smart-home", json={}).get_json()["enabled"] is True
for bad in ({"enabled": "yes"}, {"enabled": 1}, {"enabled": None}):
    assert c.patch("/api/settings/smart-home", json=bad).status_code == 400, bad
assert c.patch("/api/settings/smart-home", json=[True]).status_code == 400
assert settings()["enabled"] is True

# --- addresses -----------------------------------------------------------------------------------------------------
assert ha.normalize_url("homeassistant.local:8123") == "http://homeassistant.local:8123"
assert ha.normalize_url(" https://HA.Example.com/lovelace/0?x=1 ") == "https://ha.example.com"
assert ha.normalize_url("192.168.1.20:8123") == "http://192.168.1.20:8123"
for bad in ("", "ftp://ha.test", "http://", "http://user:pw@ha.test", "http://ha.test:99999"):
    assert ha.normalize_url(bad) is None, bad
assert "doesn't look like" in landed_with_error(c.get("/auth/home-assistant/login", query_string={"url": "ftp://x"}))

# --- signing in --------------------------------------------------------------------------------------------------
r = sign_in()
assert r.status_code == 302 and r.headers["Location"] == "/settings#smart-home", r.headers.get("Location")
s = settings()
assert s == {"enabled": True, "url": "http://ha.test:8123", "connected": True, "user": "Taylor", "home": "Our House"}, s
assert list(home.long_lived) == ["long-1"]
assert home.refresh_tokens == set(), "the short login should be revoked"
db = get_db()
stored = db.execute("SELECT value FROM app_settings WHERE key='smart_home_token'").fetchone()["value"]
db.close()
assert "long-1" not in stored, "the token is kept encrypted"
from blueprints.smart_home import connection  # noqa: E402
db = get_db()
assert connection(db) == ("http://ha.test:8123", "long-1")
db.close()
assert "long-1" not in json.dumps(settings()), "the token never goes to the browser"

# --- a sign-in that wasn't started here, or is used twice, is refused --------------------------------------------
home.codes["stray"] = "http://localhost/"
assert "expired" in landed_with_error(c.get("/auth/home-assistant/callback", query_string={"code": "stray", "state": "x"}))
r = c.get("/auth/home-assistant/login", query_string={"url": "ha.test:8123"})
state = parse_qs(urlsplit(r.headers["Location"]).query)["state"][0]
assert "didn't finish" in landed_with_error(c.get("/auth/home-assistant/callback", query_string={"state": state}))
assert "expired" in landed_with_error(
    c.get("/auth/home-assistant/callback", query_string={"code": "stray", "state": state})
), "a state works once"
# HA refusing the code
r = c.get("/auth/home-assistant/login", query_string={"url": "ha.test:8123"})
state = parse_qs(urlsplit(r.headers["Location"]).query)["state"][0]
assert "didn't accept" in landed_with_error(
    c.get("/auth/home-assistant/callback", query_string={"code": "made-up", "state": state})
)
assert settings()["connected"] is True and list(home.long_lived) == ["long-1"], "a failed sign-in changes nothing"

# --- signing in again replaces the token, and deletes the old one in HA ------------------------------------------
assert sign_in().headers["Location"] == "/settings#smart-home"
assert list(home.long_lived) == ["long-2"], home.long_lived
db = get_db()
assert connection(db) == ("http://ha.test:8123", "long-2")
db.close()

# --- disconnecting deletes the token in HA (also when HA drops the socket as it does), and keeps the address -----
home.drop_on_delete = True
r = c.delete("/api/smart-home/connection").get_json()
assert r["token_deleted"] is True and r["connected"] is False and r["url"] == "http://ha.test:8123", r
assert home.long_lived == {}
assert settings() == {"enabled": True, "url": "http://ha.test:8123", "connected": False, "user": "", "home": ""}

# --- ...and still forgets it when HA can't be reached, saying the token is left in HA ----------------------------
home.drop_on_delete = False
sign_in()
home.reachable = False
r = c.delete("/api/smart-home/connection").get_json()
assert r["token_deleted"] is False and r["connected"] is False, r
home.reachable = True

# --- HA down while signing in --------------------------------------------------------------------------------------
r = c.get("/auth/home-assistant/login", query_string={"url": "ha.test:8123"})
state = parse_qs(urlsplit(r.headers["Location"]).query)["state"][0]
home.reachable = False
assert "Couldn't reach" in landed_with_error(
    c.get("/auth/home-assistant/callback", query_string={"code": "x", "state": state})
)
home.reachable = True
assert settings()["connected"] is False

# --- the switch off ----------------------------------------------------------------------------------------------
assert c.patch("/api/settings/smart-home", json={"enabled": False}).get_json()["enabled"] is False

print("ALL PASSED")
