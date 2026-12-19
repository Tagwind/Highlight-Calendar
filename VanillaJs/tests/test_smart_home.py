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
        self.states, self.areas, self.devices, self.entities = [], {}, [], []
        self.calls, self.responses, self.pictures = [], {}, {}

    def get(self, url, headers=None, timeout=None):
        assert headers["Authorization"].removeprefix("Bearer ") in self.long_lived, headers
        entity_id = url.rsplit("/", 1)[1]
        return FakeResponse(200, None, self.pictures[entity_id])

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
    def __init__(self, status, body, content=b""):
        self.status_code, self._body, self.content = status, body, content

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
        if msg["type"] == "get_states":
            return self.home.states
        if msg["type"] == "config/area_registry/list":
            return [{"area_id": a, "name": n} for a, n in self.home.areas.items()]
        if msg["type"] == "config/device_registry/list":
            return self.home.devices
        if msg["type"] == "config/entity_registry/list":
            return self.home.entities
        if msg["type"] == "call_service":
            self.home.calls.append((msg["domain"], msg["service"], msg["target"]["entity_id"], msg["service_data"]))
            if msg.get("return_response"):
                return {"context": {}, "response": self.home.responses[(msg["domain"], msg["service"])]}
            return {"context": {}}
        if msg["type"] == "auth/delete_refresh_token":
            self.home.long_lived = {t: i for t, i in self.home.long_lived.items() if i != msg["refresh_token_id"]}
            return None if self.home.drop_on_delete else {}
        raise AssertionError(msg)

    def close(self):
        pass


home = FakeHA()
ha.requests.post = home.post
ha.requests.get = home.get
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

# --- the house -----------------------------------------------------------------------------------------------------
import io  # noqa: E402
import blueprints.smart_home as sh  # noqa: E402
import house_map  # noqa: E402
from PIL import Image, ImageDraw  # noqa: E402

assert c.get("/api/smart-home/home").status_code == 409, "not connected"
assert c.post("/api/smart-home/map/build").status_code == 409
assert c.get("/api/smart-home/map").get_json() == {"map": None}
sign_in()


def picture():
    """A vacuum map: black outside, a grey wall round two rooms (1 left, 2 right), a grey table in room 2, the
    cleaning path drawn across both, and the dock's glow in room 1."""
    im = Image.new("RGB", (560, 400), house_map.BLACK)
    d = ImageDraw.Draw(im)
    d.rectangle([40, 40, 520, 360], fill=house_map.GREY)
    d.rectangle([60, 60, 279, 340], fill=house_map.ROOM_COLOURS[1])
    d.rectangle([280, 60, 500, 340], fill=house_map.ROOM_COLOURS[2])
    d.rectangle([380, 160, 440, 240], fill=house_map.GREY)
    d.line([70, 200, 490, 200], fill=(147, 194, 238), width=3)  # close to room 2's colour: must not count as it
    d.ellipse([70, 290, 90, 310], fill=house_map.CHARGER)
    out = io.BytesIO()
    im.save(out, "PNG")
    return out.getvalue()


built = house_map.build(picture(), {"1": "Laundry Room", "2": "Master bedroom"})
tiles = built["tiles"]
assert [r["name"] for r in built["rooms"]] == ["Laundry Room", "Master bedroom"], built["rooms"]
assert all(len(row) == built["width"] for row in tiles) and len(tiles) == built["height"]
assert sum(row.count("1") for row in tiles) > 50 and sum(row.count("2") for row in tiles) > 50
assert all("1" not in row[built["width"] // 2 + 2:] for row in tiles), "room 1 stays left, the path didn't spread it"
middle = tiles[built["height"] // 2]
assert "#" in middle[middle.index("2"):], "the table is blocked"
dx, dy = built["dock"]
assert tiles[dy][dx] == "1", built["dock"]
try:
    house_map.build(io.BytesIO().getvalue() or Image.new("RGB", (100, 100)).tobytes(), {})
    raise AssertionError("not a picture")
except Exception:
    pass
blank = io.BytesIO()
Image.new("RGB", (200, 200), house_map.BLACK).save(blank, "PNG")
try:
    house_map.build(blank.getvalue(), {})
    raise AssertionError("no rooms")
except ValueError:
    pass

# Areas, the vacuum and its map in HA
home.areas = {"laundry_room": "Laundry Room", "bedroom": "Bedroom", "office": "Office"}
home.devices = [{"id": "dev-vac", "area_id": "laundry_room"}, {"id": "dev-plug", "area_id": "office"},
                {"id": "dev-lamp", "area_id": "bedroom"}]
home.entities = [
    {"entity_id": "vacuum.rocky", "platform": "roborock", "device_id": "dev-vac"},
    {"entity_id": "image.rocky_main_floor", "platform": "roborock", "device_id": "dev-vac"},
    {"entity_id": "select.rocky_selected_map", "platform": "roborock", "device_id": "dev-vac"},
    {"entity_id": "switch.rocky_child_lock", "platform": "roborock", "device_id": "dev-vac",
     "has_entity_name": True, "original_name": "Child lock"},
    {"entity_id": "switch.office_plug", "platform": "tplink", "device_id": "dev-plug",
     "has_entity_name": True, "original_name": None},
    {"entity_id": "switch.office_plug_led", "platform": "tplink", "device_id": "dev-plug",
     "has_entity_name": True, "original_name": "LED"},
    {"entity_id": "light.lamp", "platform": "hue", "device_id": "dev-lamp"},
    {"entity_id": "light.hidden", "platform": "hue", "hidden_by": "user"},
    {"entity_id": "sensor.plug_power", "platform": "tplink", "device_id": "dev-plug", "entity_category": "diagnostic"},
]
home.states = [
    {"entity_id": "vacuum.rocky", "state": "docked", "attributes": {"friendly_name": "Rocky"}},
    {"entity_id": "image.rocky_main_floor", "state": "x", "attributes": {"friendly_name": "Rocky Main Floor"}},
    {"entity_id": "select.rocky_selected_map", "state": "Main Floor", "attributes": {}},
    {"entity_id": "switch.rocky_child_lock", "state": "off", "attributes": {"friendly_name": "Rocky Child lock"}},
    {"entity_id": "switch.office_plug", "state": "on", "attributes": {"friendly_name": "Desk fan"}},
    {"entity_id": "switch.office_plug_led", "state": "on", "attributes": {"friendly_name": "Desk fan LED"}},
    {"entity_id": "light.lamp", "state": "off", "attributes": {"friendly_name": "Lamp", "brightness": None}},
    {"entity_id": "light.hidden", "state": "on", "attributes": {"friendly_name": "Hidden"}},
    {"entity_id": "light.loose", "state": "on", "attributes": {"friendly_name": "Porch"}},
    {"entity_id": "sensor.plug_power", "state": "4", "attributes": {"device_class": "power"}},
    {"entity_id": "sensor.office_temp", "state": "21.5",
     "attributes": {"friendly_name": "Office temp", "device_class": "temperature", "unit_of_measurement": "°C"}},
    {"entity_id": "media_player.kids", "state": "playing",
     "attributes": {"friendly_name": "Yoto", "media_title": "Track 3"}},
    {"entity_id": "person.taylor", "state": "home", "attributes": {"friendly_name": "Taylor"}},
    {"entity_id": "script.good_night", "state": "off", "attributes": {"friendly_name": "Good night"}},
    {"entity_id": "automation.lights_on", "state": "on", "attributes": {"friendly_name": "Lights on"}},
    {"entity_id": "automation.turned_off", "state": "off", "attributes": {"friendly_name": "Turned off"}},
    {"entity_id": "weather.home", "state": "sunny", "attributes": {}},
]
home.responses[("roborock", "get_maps")] = {"vacuum.rocky": {"maps": [
    {"name": "Main Floor", "rooms": {"1": "Laundry Room", "2": "Master bedroom"}}]}}
home.pictures["image.rocky_main_floor"] = picture()
sh._registries["at"] = 0  # forget the lists kept from before

h = c.get("/api/smart-home/home").get_json()
assert [t["entity_id"] for t in h["things"]] == [
    "switch.office_plug", "light.lamp", "sensor.office_temp", "light.loose", "media_player.kids",
], [t["entity_id"] for t in h["things"]]
plug = h["things"][0]
assert plug["area_id"] == "office" and plug["state"] == "on", "a device's area comes from the device"
assert h["things"][2]["detail"] == "°C" and h["things"][2]["kind"] == "temperature"
assert h["things"][4]["detail"] == "Track 3"
assert [v["entity_id"] for v in h["vacuums"]] == ["vacuum.rocky"]
assert h["people"] == [{"entity_id": "person.taylor", "name": "Taylor", "state": "home"}]
assert [a["entity_id"] for a in h["actions"]] == ["script.good_night", "automation.lights_on"], h["actions"]
assert [a["name"] for a in h["areas"]] == ["Bedroom", "Laundry Room", "Office"]

# Drawing the map, with the rooms linked to areas by name
r = c.post("/api/smart-home/map/build")
assert r.status_code == 200, r.get_json()
m = r.get_json()["map"]
assert m["vacuum"] == "vacuum.rocky" and m["floor"] == "Main Floor"
assert [(x["name"], x["segment"], x["area_id"]) for x in m["rooms"]] == [
    ("Laundry Room", 1, "laundry_room"), ("Master bedroom", 2, "bedroom")], m["rooms"]
assert c.get("/api/smart-home/map").get_json()["map"] == m

# Linking a room by hand, and drawing again keeps the link
r = c.patch("/api/smart-home/map/rooms/2", json={"area_id": "office"})
assert r.get_json()["map"]["rooms"][1]["area_id"] == "office"
assert c.patch("/api/smart-home/map/rooms/z", json={"area_id": "office"}).status_code == 404
assert c.patch("/api/smart-home/map/rooms/2", json={"area_id": 5}).status_code == 400
assert c.post("/api/smart-home/map/build").get_json()["map"]["rooms"][1]["area_id"] == "office"
assert c.patch("/api/smart-home/map/rooms/2", json={"area_id": None}).get_json()["map"]["rooms"][1]["area_id"] is None

# Actions: only the allowed ones, on the right kind of device
home.calls.clear()
ok = lambda body: c.post("/api/smart-home/action", json=body).status_code  # noqa: E731
assert ok({"action": "toggle", "entity_id": "light.lamp"}) == 200
assert ok({"action": "play_pause", "entity_id": "media_player.kids"}) == 200
assert ok({"action": "run", "entity_id": "script.good_night"}) == 200
assert ok({"action": "run", "entity_id": "automation.lights_on"}) == 200
assert ok({"action": "vacuum_dock", "entity_id": "vacuum.rocky"}) == 200
assert ok({"action": "vacuum_clean_room", "entity_id": "vacuum.rocky", "segment": 2}) == 200
assert home.calls == [
    ("light", "toggle", "light.lamp", {}),
    ("media_player", "media_play_pause", "media_player.kids", {}),
    ("script", "turn_on", "script.good_night", {}),
    ("automation", "trigger", "automation.lights_on", {}),
    ("vacuum", "return_to_base", "vacuum.rocky", {}),
    ("vacuum", "send_command", "vacuum.rocky", {"command": "app_segment_clean",
                                                "params": [{"segments": [2], "repeat": 1}]}),
], home.calls
for bad in (
    {"action": "turn_off_everything", "entity_id": "light.lamp"},
    {"action": "toggle", "entity_id": "lock.front_door"},  # not a toggle
    {"action": "toggle", "entity_id": "light.lamp; rm"},
    {"action": "toggle"},
    {"action": "run", "entity_id": "light.lamp"},
    {"action": "vacuum_clean_room", "entity_id": "vacuum.rocky"},
    {"action": "vacuum_clean_room", "entity_id": "vacuum.rocky", "segment": True},
    {"action": "vacuum_clean_room", "entity_id": "vacuum.rocky", "segment": "2"},
):
    assert ok(bad) == 400, bad
assert len(home.calls) == 6, "nothing refused reached HA"

# HA down: the screen hears why
home.reachable = False
r = c.get("/api/smart-home/home")
assert r.status_code == 502 and "Couldn't reach" in r.get_json()["error"]
assert ok({"action": "toggle", "entity_id": "light.lamp"}) == 502
home.reachable = True

# --- the switch off ----------------------------------------------------------------------------------------------
assert c.patch("/api/settings/smart-home", json={"enabled": False}).get_json()["enabled"] is False

print("ALL PASSED")
