"""Smart Home: a screen for Home Assistant (lights, scenes, who is in which room).

Off until turned on in Settings (app_settings 'smart_home_enabled'). While it is off the screen is not in the side menu
and can't be opened.

Connecting is "Sign in with Home Assistant" (home_assistant.py explains the flow): /auth/home-assistant/login sends the
browser to HA, HA sends it back to /auth/home-assistant/callback, and the calendar keeps a long-lived token of its own,
encrypted (token_crypto). The token never goes to the browser.

Security notes:
  - The sign-in's `state` is made per attempt, kept in the Flask session and checked on the way back (CSRF).
  - The app's own address (the request's host) is its client_id. HA shows it on its sign-in page.
"""
import json
import logging
import re
import secrets
import threading
import time
from urllib.parse import urlencode

from flask import Blueprint, jsonify, redirect, request, session

from api_utils import json_object
from db import get_db
import home_assistant as ha
import house_map
from token_crypto import decrypt_token, encrypt_token

logger = logging.getLogger(__name__)
smart_home_bp = Blueprint("smart_home", __name__)

# app_settings
ENABLED_KEY = "smart_home_enabled"  # '1' on, anything else (or no row) off
URL_KEY = "smart_home_url"  # HA's address, kept after disconnecting so it needn't be typed again
TOKEN_KEY = "smart_home_token"  # the long-lived token, encrypted
USER_KEY = "smart_home_user"  # the HA user who signed in
HOME_KEY = "smart_home_home"  # the home's name in HA
CONNECTION_KEYS = (TOKEN_KEY, USER_KEY, HOME_KEY)

SETTINGS_PAGE = "/settings#smart-home"


def _get(db, key):
    row = db.execute("SELECT value FROM app_settings WHERE key=?", (key,)).fetchone()
    return row["value"] if row else None


def _set(db, key, value):
    db.execute(
        "INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        (key, value),
    )


def _settings(db):
    connected = bool(_get(db, TOKEN_KEY))
    return {
        "enabled": _get(db, ENABLED_KEY) == "1",
        "url": _get(db, URL_KEY) or "",
        "connected": connected,
        "user": (_get(db, USER_KEY) or "") if connected else "",
        "home": (_get(db, HOME_KEY) or "") if connected else "",
    }


def connection(db):
    """HA's address and the token, for talking to it, or None while it isn't connected."""
    url, token = _get(db, URL_KEY), _get(db, TOKEN_KEY)
    return (url, decrypt_token(token)) if url and token else None


@smart_home_bp.route("/api/settings/smart-home")
def get_settings():
    db = get_db()
    try:
        return jsonify(_settings(db))
    finally:
        db.close()


@smart_home_bp.route("/api/settings/smart-home", methods=["PATCH"])
def update_settings():
    data = json_object()
    db = get_db()
    try:
        if "enabled" in data:
            if not isinstance(data["enabled"], bool):
                return jsonify({"error": "enabled must be true or false"}), 400
            _set(db, ENABLED_KEY, "1" if data["enabled"] else "0")
            db.commit()
        return jsonify(_settings(db))
    finally:
        db.close()


@smart_home_bp.route("/api/smart-home/connection", methods=["DELETE"])
def disconnect():
    """Forgets the connection, and deletes the calendar's token in HA when HA can be reached. `token_deleted` false
    means it's still listed in HA (Profile › Security) for deleting by hand."""
    db = get_db()
    try:
        current = connection(db)
        deleted = ha.delete_own_token(*current) if current else True
        for key in CONNECTION_KEYS:
            db.execute("DELETE FROM app_settings WHERE key=?", (key,))
        db.commit()
        return jsonify({**_settings(db), "token_deleted": deleted})
    finally:
        db.close()


# ── Sign in with Home Assistant ──────────────────────────────────────────────────────────────────────────────────

def _client_id():
    # The address the app was opened at, e.g. http://highlight-calendar.local:5000/ (http://localhost:4200/ through the dev proxy)
    return request.host_url


def _redirect_uri():
    return request.host_url + "auth/home-assistant/callback"


def _back_with_error(message):
    return redirect(f"/settings#{urlencode({'smart-home': 'error', 'message': message})}")


@smart_home_bp.route("/auth/home-assistant/login")
def login():
    url = ha.normalize_url(request.args.get("url"))
    if not url:
        return _back_with_error("That doesn't look like a Home Assistant address, e.g. http://homeassistant.local:8123")
    state = secrets.token_urlsafe(32)
    session["ha_state"] = state
    session["ha_url"] = url
    session["ha_client_id"] = _client_id()
    return redirect(ha.authorize_url(url, _client_id(), _redirect_uri(), state))


@smart_home_bp.route("/auth/home-assistant/callback")
def callback():
    expected_state = session.pop("ha_state", None)
    url = session.pop("ha_url", None)
    client_id = session.pop("ha_client_id", None)
    returned_state = request.args.get("state")
    if not expected_state or not returned_state or not secrets.compare_digest(returned_state, expected_state):
        # Also what an old or reloaded sign-in page gives, so it's explained as that rather than as an attack
        logger.warning("Home Assistant sign-in returned an unknown state; refused")
        return _back_with_error("That sign-in had expired or was started elsewhere. Please sign in again.")
    code = request.args.get("code")
    if not code:
        return _back_with_error("Home Assistant didn't finish the sign-in. Please try again.")

    try:
        tokens = ha.exchange_code(url, client_id, code)
        try:
            made = ha.create_long_lived_token(url, tokens["access_token"])
        finally:
            if tokens.get("refresh_token"):
                ha.revoke_refresh_token(url, tokens["refresh_token"])
    except ha.HomeAssistantError as exc:
        logger.warning("Connecting Home Assistant at %s failed: %s", url, exc)
        return _back_with_error(str(exc))

    db = get_db()
    try:
        # Signing in again replaces the old token: delete it in HA too, so the list there doesn't grow
        old = connection(db)
        if old:
            ha.delete_own_token(*old)
        _set(db, URL_KEY, url)
        _set(db, TOKEN_KEY, encrypt_token(made["token"]))
        _set(db, USER_KEY, made["user"])
        _set(db, HOME_KEY, made["home"])
        db.commit()
    finally:
        db.close()
    logger.info("Connected Home Assistant at %s", url)
    return redirect(SETTINGS_PAGE)


# ── The house: what's in it, and doing things ────────────────────────────────────────────────────────────────────

MAP_KEY = "smart_home_map"  # app_settings: the house map (house_map.build's result, plus which vacuum it's from), JSON
REGISTRY_SECONDS = 60  # how long the areas, devices and entities lists are kept before asking HA again

# Entities shown on the Smart Home screen, by what can be done with them
TOGGLES = ("light", "switch", "fan", "input_boolean")
ACTIONS = ("script", "scene", "automation")
INFO_SENSORS = ("temperature", "humidity")

# The only things the screen may ask Home Assistant to do: {action: (the entity's domain, HA domain.service)}
ALLOWED_ACTIONS = {
    "toggle": (TOGGLES, "toggle"),
    "play_pause": (("media_player",), "media_play_pause"),
    "run": (ACTIONS, None),  # script.turn_on, scene.turn_on or automation.trigger
    "vacuum_start": (("vacuum",), "start"),
    "vacuum_pause": (("vacuum",), "pause"),
    "vacuum_dock": (("vacuum",), "return_to_base"),
    "vacuum_locate": (("vacuum",), "locate"),
    "vacuum_clean_room": (("vacuum",), "send_command"),
}
RUN_SERVICES = {"script": "turn_on", "scene": "turn_on", "automation": "trigger"}
ENTITY_ID = re.compile(r"^[a-z0-9_]+\.[a-z0-9_]+$")

_registries = {"at": 0.0, "key": None, "value": None}
_registries_lock = threading.Lock()


def _not_connected():
    return jsonify({"error": "Home Assistant isn't connected. Sign in under Settings › Smart Home."}), 409


def _registry_lists(conn, url):
    """Areas, devices and entities from HA, kept for a minute (they rarely change, and the screen asks often)."""
    with _registries_lock:
        if _registries["key"] == url and time.monotonic() - _registries["at"] < REGISTRY_SECONDS:
            return _registries["value"]
    value = (
        conn.call("config/area_registry/list") or [],
        conn.call("config/device_registry/list") or [],
        conn.call("config/entity_registry/list") or [],
    )
    with _registries_lock:
        _registries.update(at=time.monotonic(), key=url, value=value)
    return value


def _shown(entity, reg):
    """Whether an entity belongs on the screen: not hidden, disabled or a settings/diagnostic extra, and for a switch
    only a device's main one (a smart plug's power, not a vacuum's "Child lock")."""
    if reg.get("hidden_by") or reg.get("disabled_by") or reg.get("entity_category"):
        return False
    domain = entity["entity_id"].split(".")[0]
    if domain == "switch" and reg.get("device_id") and reg.get("has_entity_name") and reg.get("original_name"):
        return False
    if domain == "sensor":
        return entity["attributes"].get("device_class") in INFO_SENSORS
    return domain in TOGGLES + ACTIONS + ("media_player", "vacuum", "person")


def _summary(states, areas, devices, entities):
    reg_by_id = {e["entity_id"]: e for e in entities}
    device_area = {d["id"]: d.get("area_id") for d in devices}
    # A vacuum's extras (its dock's switches and so on) belong with the vacuum, not loose in its room
    vacuum_devices = {e.get("device_id") for e in entities if e["entity_id"].startswith("vacuum.") and e.get("device_id")}
    things, actions, people, vacuums = [], [], [], []
    for s in states:
        reg = reg_by_id.get(s["entity_id"], {})
        if not _shown(s, reg):
            continue
        if reg.get("device_id") in vacuum_devices and not s["entity_id"].startswith("vacuum."):
            continue
        entity_id, attrs = s["entity_id"], s["attributes"]
        domain = entity_id.split(".")[0]
        name = attrs.get("friendly_name") or entity_id
        if domain in ACTIONS:
            if domain != "automation" or s["state"] == "on":  # a turned-off automation can't be run
                actions.append({"entity_id": entity_id, "name": name, "domain": domain})
            continue
        if domain == "person":
            people.append({"entity_id": entity_id, "name": name, "state": s["state"]})
            continue
        area_id = reg.get("area_id") or device_area.get(reg.get("device_id"))
        thing = {"entity_id": entity_id, "name": name, "domain": domain, "state": s["state"], "area_id": area_id}
        if domain == "media_player":
            thing["detail"] = attrs.get("media_title") or attrs.get("app_name") or ""
        elif domain == "sensor":
            thing["detail"] = attrs.get("unit_of_measurement") or ""
            thing["kind"] = attrs.get("device_class")
        elif domain == "light":
            thing["brightness"] = attrs.get("brightness")
        if domain == "vacuum":
            vacuums.append(thing)
        else:
            things.append(thing)
    by_name = lambda t: t["name"].lower()  # noqa: E731
    return {
        "areas": sorted(({"id": a["area_id"], "name": a["name"]} for a in areas), key=by_name),
        "people": sorted(people, key=by_name),
        "vacuums": sorted(vacuums, key=by_name),
        "things": sorted(things, key=by_name),
        "actions": sorted(actions, key=by_name),
    }


@smart_home_bp.route("/api/smart-home/home")
def get_home():
    """Everything the Smart Home screen shows, as it is right now. The screen asks every few seconds."""
    db = get_db()
    try:
        current = connection(db)
    finally:
        db.close()
    if not current:
        return _not_connected()
    url, token = current
    try:
        with ha.Connection(url, token) as conn:
            states = conn.call("get_states") or []
            areas, devices, entities = _registry_lists(conn, url)
    except ha.HomeAssistantError as exc:
        return jsonify({"error": str(exc)}), 502
    return jsonify(_summary(states, areas, devices, entities))


@smart_home_bp.route("/api/smart-home/action", methods=["POST"])
def do_action():
    """{"action", "entity_id", "segment"?}: one of ALLOWED_ACTIONS, so the screen can't run anything else."""
    data = json_object()
    action, entity_id = data.get("action"), data.get("entity_id")
    if action not in ALLOWED_ACTIONS:
        return jsonify({"error": f"Unknown action: {action}"}), 400
    if not isinstance(entity_id, str) or not ENTITY_ID.match(entity_id):
        return jsonify({"error": "entity_id is missing or malformed"}), 400
    domains, service = ALLOWED_ACTIONS[action]
    domain = entity_id.split(".")[0]
    if domain not in domains:
        return jsonify({"error": f"{action} can't be used on {entity_id}"}), 400
    service_data = None
    if action == "run":
        service = RUN_SERVICES[domain]
    elif action == "vacuum_clean_room":
        segment = data.get("segment")
        if not isinstance(segment, int) or isinstance(segment, bool) or segment < 1:
            return jsonify({"error": "segment must be a room number"}), 400
        service_data = {"command": "app_segment_clean", "params": [{"segments": [segment], "repeat": 1}]}

    db = get_db()
    try:
        current = connection(db)
    finally:
        db.close()
    if not current:
        return _not_connected()
    try:
        with ha.Connection(*current) as conn:
            conn.call_service(domain, service, entity_id, service_data)
    except ha.HomeAssistantError as exc:
        return jsonify({"error": str(exc)}), 502
    return jsonify({"ok": True})


# ── The house map ────────────────────────────────────────────────────────────────────────────────────────────────

def _words(name):
    return set(re.findall(r"[a-z]+", (name or "").lower())) - {"room", "the"}


def _match_area(room_name, areas):
    """The HA area a vacuum room is, by name: the same name, else one whose words are all in the other's
    ("Master bedroom" is "Bedroom"). None when nothing matches, or more than one area does."""
    exact = [a for a in areas if a["name"].strip().lower() == room_name.strip().lower()]
    if exact:
        return exact[0]["area_id"]
    words = _words(room_name)
    close = [a for a in areas if _words(a["name"]) and (_words(a["name"]) <= words or words <= _words(a["name"]))]
    return close[0]["area_id"] if len(close) == 1 else None


def _read_map(db):
    raw = _get(db, MAP_KEY)
    return json.loads(raw) if raw else None


@smart_home_bp.route("/api/smart-home/map")
def get_map():
    db = get_db()
    try:
        return jsonify({"map": _read_map(db)})
    finally:
        db.close()


@smart_home_bp.route("/api/smart-home/map/build", methods=["POST"])
def build_map():
    """Builds the house map from the Roborock vacuum's map picture in HA, and keeps it. Run again after the vacuum
    re-maps the house; rooms already linked to an area keep their link."""
    db = get_db()
    try:
        current = connection(db)
        old = _read_map(db)
    finally:
        db.close()
    if not current:
        return _not_connected()
    url, token = current
    try:
        with ha.Connection(url, token) as conn:
            areas, _, entities = _registry_lists(conn, url)
            images = [e for e in entities if e.get("platform") == "roborock" and e["entity_id"].startswith("image.")
                      and not e.get("disabled_by")]
            vacuums = [e for e in entities if e.get("platform") == "roborock" and e["entity_id"].startswith("vacuum.")]
            if not images or not vacuums:
                return jsonify({"error": "No Roborock vacuum with a map was found in Home Assistant."}), 404
            states = {s["entity_id"]: s for s in conn.call("get_states") or []}
            vacuum = vacuums[0]["entity_id"]
            # The map the vacuum is on now, else the first: "image.<vacuum>_<map name>"
            selected = next((s["state"] for e, s in states.items()
                             if e.startswith("select.") and e.endswith("_selected_map")), None)
            image = next((i["entity_id"] for i in images
                          if selected and states.get(i["entity_id"], {}).get("attributes", {})
                          .get("friendly_name", "").endswith(selected)), images[0]["entity_id"])
            image_name = states.get(image, {}).get("attributes", {}).get("friendly_name", "")
            maps = (conn.call_service("roborock", "get_maps", vacuum, response=True) or {}).get(vacuum, {})
        picture = ha.get_image(url, token, image)
    except ha.HomeAssistantError as exc:
        return jsonify({"error": str(exc)}), 502

    floor = next((m for m in maps.get("maps", []) if m.get("name") and image_name.endswith(m["name"])), None)
    try:
        built = house_map.build(picture, (floor or {}).get("rooms"))
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 422
    links = {r["segment"]: r.get("area_id") for r in (old or {}).get("rooms", [])}
    for room in built["rooms"]:
        room["area_id"] = links.get(room["segment"]) or _match_area(room["name"], areas)
    built.update(vacuum=vacuum, image=image, floor=(floor or {}).get("name") or "")

    db = get_db()
    try:
        _set(db, MAP_KEY, json.dumps(built))
        db.commit()
    finally:
        db.close()
    return jsonify({"map": built})


@smart_home_bp.route("/api/smart-home/map/rooms/<room_id>", methods=["PATCH"])
def link_room(room_id):
    """{"area_id": "<HA area>" | null}: which HA area a room on the map is (its devices show in it)."""
    data = json_object()
    area_id = data.get("area_id")
    if area_id is not None and not isinstance(area_id, str):
        return jsonify({"error": "area_id must be a string or null"}), 400
    db = get_db()
    try:
        house = _read_map(db)
        room = next((r for r in (house or {}).get("rooms", []) if r["id"] == room_id), None)
        if not room:
            return jsonify({"error": "No such room on the map"}), 404
        room["area_id"] = area_id or None
        _set(db, MAP_KEY, json.dumps(house))
        db.commit()
        return jsonify({"map": house})
    finally:
        db.close()
