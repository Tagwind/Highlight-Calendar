import json
import os
import re
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from flask import Blueprint, jsonify, request
from werkzeug.security import check_password_hash, generate_password_hash

from api_utils import json_object
from db import get_db
from seasons import SETTINGS_KEY as SEASONS_KEY, clean_starts, read_starts
from scheduler import scheduler

settings_bp = Blueprint("settings", __name__)


@settings_bp.route("/api/settings/auto-sync")
def get_auto_sync():
    db = get_db()
    row = db.execute(
        "SELECT value FROM app_settings WHERE key='auto_sync_enabled'"
    ).fetchone()
    db.close()
    enabled = row["value"] == "1" if row else True
    return jsonify({"enabled": enabled})


@settings_bp.route("/api/settings/auto-sync", methods=["POST"])
def set_auto_sync():
    data = json_object()
    enabled = bool(data.get("enabled", True))

    db = get_db()
    db.execute(
        "UPDATE app_settings SET value=? WHERE key='auto_sync_enabled'",
        ("1" if enabled else "0",),
    )
    db.commit()
    db.close()

    # Apply immediately to the live scheduler, not just on next restart
    if enabled:
        scheduler.resume_job("calendar_sync")
    else:
        scheduler.pause_job("calendar_sync")

    return jsonify({"enabled": enabled})


# --- First-run setup -----------------------------------------------------------------------------------------------
# setup_complete is '1' once the setup wizard is finished or skipped (db._v22_setup_complete marks databases already
# in use). The app opens the wizard while it is false; Settings can run it again without changing this.

@settings_bp.route("/api/settings/setup")
def get_setup():
    """Whether setup is done, whether this browser is on the calendar's own machine (the wall display, which shows
    a QR code to do setup on a phone), and the addresses a phone can open the app at: the .local name and the IP."""
    db = get_db()
    try:
        row = db.execute("SELECT value FROM app_settings WHERE key='setup_complete'").fetchone()
    finally:
        db.close()
    return jsonify({
        "complete": bool(row and row["value"] == "1"),
        "on_server": _on_server(),
        "wall_display": _on_wall_display(),
        "addresses": _phone_addresses(),
    })


def _on_server():
    import mdns
    return (request.remote_addr or "") in mdns.own_addresses()


def _on_wall_display():
    """This browser is the installed calendar's own screen (the kiosk): on the server's machine, and the server runs
    as the highlight service. A PC running the backend for development isn't one, so its own browser gets what a
    phone gets (adding a photo, for one)."""
    from blueprints.updates import under_service
    return under_service() and _on_server()


def _phone_addresses():
    """The app's addresses for other devices on the home network, the name first (it survives an IP change)."""
    import mdns
    port = (os.environ.get("PORT") or "5000").strip()
    suffix = "" if port == "80" else f":{port}"
    addresses = []
    host = mdns.announced_host()
    if host:
        addresses.append(f"http://{host}{suffix}")
    ip = mdns._lan_ip()
    if ip:
        addresses.append(f"http://{ip}{suffix}")
    return addresses


@settings_bp.route("/api/settings/setup", methods=["PUT"])
def set_setup():
    complete = json_object().get("complete")
    if not isinstance(complete, bool):
        return jsonify({"error": "complete must be true or false"}), 400
    db = get_db()
    try:
        db.execute(
            "INSERT INTO app_settings (key, value) VALUES ('setup_complete', ?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            ("1" if complete else "0",),
        )
        db.commit()
    finally:
        db.close()
    return jsonify({"complete": complete})


CALENDAR_NAME_MAX = 40


@settings_bp.route("/api/settings/calendar-name")
def get_calendar_name():
    db = get_db()
    row = db.execute(
        "SELECT value FROM app_settings WHERE key='calendar_name'"
    ).fetchone()
    db.close()
    # Empty string means "never set"; the frontend shows its own default then
    return jsonify({"name": row["value"] if row else ""})


@settings_bp.route("/api/settings/calendar-name", methods=["PUT"])
def set_calendar_name():
    data = json_object()
    name = str(data.get("name", "")).strip()
    if len(name) > CALENDAR_NAME_MAX:
        return jsonify({"error": f"Name must be {CALENDAR_NAME_MAX} characters or fewer"}), 400

    db = get_db()
    db.execute(
        "INSERT INTO app_settings (key, value) VALUES ('calendar_name', ?) "
        "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        (name,),
    )
    db.commit()
    db.close()
    return jsonify({"name": name})


TIME_FORMATS = ("12", "24")


def _valid_time_zone(name):
    # tzdata is in requirements.txt, so this works the same on Windows, Linux and the Pi.
    # The clock itself never uses the server's zone: the browser formats the time.
    try:
        ZoneInfo(name)
        return True
    except (ZoneInfoNotFoundError, ValueError, OSError):
        return False


def _read_time_settings(db):
    rows = db.execute(
        "SELECT key, value FROM app_settings WHERE key IN ('time_zone', 'time_format')"
    ).fetchall()
    saved = {row["key"]: row["value"] for row in rows}
    return {
        # Empty time_zone means "use the zone of the device showing the calendar"
        "time_zone": saved.get("time_zone", ""),
        "time_format": saved.get("time_format", "12"),
    }


@settings_bp.route("/api/settings/time")
def get_time_settings():
    db = get_db()
    result = _read_time_settings(db)
    db.close()
    return jsonify(result)


@settings_bp.route("/api/settings/time", methods=["PATCH"])
def update_time_settings():
    data = json_object()
    changes = {}

    if "time_zone" in data:
        zone = str(data["time_zone"]).strip()
        if zone and not _valid_time_zone(zone):
            return jsonify({"error": f"Unknown time zone: {zone}"}), 400
        changes["time_zone"] = zone

    if "time_format" in data:
        time_format = str(data["time_format"])
        if time_format not in TIME_FORMATS:
            return jsonify({"error": "time_format must be '12' or '24'"}), 400
        changes["time_format"] = time_format

    db = get_db()
    for key, value in changes.items():
        db.execute(
            "INSERT INTO app_settings (key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (key, value),
        )
    db.commit()
    result = _read_time_settings(db)
    db.close()
    return jsonify(result)


WEATHER_UNITS = ("imperial", "metric")


def _clean_location(raw):
    """Keeps only the fields we use from a chosen city; None if it isn't a usable location."""
    if not isinstance(raw, dict):
        return None
    try:
        name = str(raw["name"]).strip()[:100]
        latitude = float(raw["latitude"])
        longitude = float(raw["longitude"])
    except (KeyError, TypeError, ValueError):
        return None
    # NaN fails these comparisons too, so it is rejected
    if not name or not (-90 <= latitude <= 90) or not (-180 <= longitude <= 180):
        return None

    cleaned = {"name": name, "latitude": latitude, "longitude": longitude}
    for key in ("admin1", "country", "timezone"):
        value = raw.get(key)
        if isinstance(value, str) and value.strip():
            cleaned[key] = value.strip()[:100]
    place_id = raw.get("id")
    if isinstance(place_id, int) and not isinstance(place_id, bool):
        cleaned["id"] = place_id
    return cleaned


def _read_weather_settings(db):
    rows = db.execute(
        "SELECT key, value FROM app_settings "
        "WHERE key IN ('weather_enabled', 'weather_units', 'weather_location')"
    ).fetchall()
    saved = {row["key"]: row["value"] for row in rows}

    location = None
    if saved.get("weather_location"):
        try:
            location = _clean_location(json.loads(saved["weather_location"]))
        except ValueError:
            location = None

    return {
        "enabled": saved.get("weather_enabled", "0") == "1",
        "units": saved.get("weather_units", "imperial"),
        "location": location,
    }


@settings_bp.route("/api/settings/weather")
def get_weather_settings():
    db = get_db()
    result = _read_weather_settings(db)
    db.close()
    return jsonify(result)


@settings_bp.route("/api/settings/weather", methods=["PATCH"])
def update_weather_settings():
    data = json_object()
    changes = {}

    if "enabled" in data:
        if not isinstance(data["enabled"], bool):
            return jsonify({"error": "enabled must be true or false"}), 400
        changes["weather_enabled"] = "1" if data["enabled"] else "0"

    if "units" in data:
        if data["units"] not in WEATHER_UNITS:
            return jsonify({"error": "units must be 'imperial' or 'metric'"}), 400
        changes["weather_units"] = data["units"]

    if "location" in data:
        if data["location"] is None:
            changes["weather_location"] = ""
        else:
            location = _clean_location(data["location"])
            if location is None:
                return jsonify({"error": "location needs a name and valid coordinates"}), 400
            changes["weather_location"] = json.dumps(location)

    db = get_db()
    for key, value in changes.items():
        db.execute(
            "INSERT INTO app_settings (key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (key, value),
        )
    db.commit()
    result = _read_weather_settings(db)
    db.close()
    return jsonify(result)


# How long each countdown stays in the header before moving to the next. 0 means "don't cycle": only the next
# event up is shown.
COUNTDOWN_CYCLE_SECONDS = (0, 5, 10, 30, 60)
DEFAULT_COUNTDOWN_CYCLE_SECONDS = 10
# The earliest time of day the "Today is the day!" pop-up appears, as HH:MM, so it doesn't go off overnight.
DEFAULT_POPUP_TIME = "06:30"
POPUP_TIME = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")


def _read_countdown_settings(db):
    rows = {
        r["key"]: r["value"]
        for r in db.execute(
            "SELECT key, value FROM app_settings WHERE key IN ('countdown_cycle_seconds', 'countdown_popup_time')"
        )
    }
    try:
        seconds = int(rows.get("countdown_cycle_seconds", DEFAULT_COUNTDOWN_CYCLE_SECONDS))
    except (TypeError, ValueError):
        seconds = DEFAULT_COUNTDOWN_CYCLE_SECONDS
    if seconds not in COUNTDOWN_CYCLE_SECONDS:
        seconds = DEFAULT_COUNTDOWN_CYCLE_SECONDS
    popup_time = rows.get("countdown_popup_time", DEFAULT_POPUP_TIME)
    if not POPUP_TIME.match(popup_time):
        popup_time = DEFAULT_POPUP_TIME
    return {"cycle_seconds": seconds, "popup_time": popup_time}


@settings_bp.route("/api/settings/countdown")
def get_countdown_settings():
    db = get_db()
    result = _read_countdown_settings(db)
    db.close()
    return jsonify(result)


@settings_bp.route("/api/settings/countdown", methods=["PATCH"])
def update_countdown_settings():
    data = json_object()
    changes = {}

    if "cycle_seconds" in data:
        seconds = data["cycle_seconds"]
        if isinstance(seconds, bool) or seconds not in COUNTDOWN_CYCLE_SECONDS:
            options = ", ".join(str(n) for n in COUNTDOWN_CYCLE_SECONDS)
            return jsonify({"error": f"cycle_seconds must be one of {options}"}), 400
        changes["countdown_cycle_seconds"] = str(seconds)

    if "popup_time" in data:
        popup_time = data["popup_time"]
        if not isinstance(popup_time, str) or not POPUP_TIME.match(popup_time):
            return jsonify({"error": "popup_time must be a time of day as HH:MM"}), 400
        changes["countdown_popup_time"] = popup_time

    db = get_db()
    for key, value in changes.items():
        db.execute(
            "INSERT INTO app_settings (key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (key, value),
        )
    db.commit()
    result = _read_countdown_settings(db)
    db.close()
    return jsonify(result)


# --- Holiday overlays ----------------------------------------------------------------------------------------------
# Decorations over Home and the calendar on the wall display around a holiday: snow and lights for Christmas,
# fireworks and confetti for the New Year, hearts for Valentine's Day, and so on. The frontend decides each one's
# dates and look (utils/holiday-overlays.ts, complex/holiday-overlay); here are the switches: all of them
# (overlays_enabled), and each one (overlay_<name>). All on unless switched off.
OVERLAYS = ("new_year", "valentines", "st_patricks", "easter", "july_4", "halloween", "thanksgiving", "christmas")


def _read_overlay_settings(db):
    keys = ["overlays_enabled", *(f"overlay_{name}" for name in OVERLAYS)]
    marks = ",".join("?" * len(keys))
    rows = {r["key"]: r["value"] for r in db.execute(
        f"SELECT key, value FROM app_settings WHERE key IN ({marks})", keys)}
    return {
        "enabled": rows.get("overlays_enabled") != "0",
        "overlays": {name: rows.get(f"overlay_{name}") != "0" for name in OVERLAYS},
    }


@settings_bp.route("/api/settings/overlays")
def get_overlay_settings():
    db = get_db()
    try:
        return jsonify(_read_overlay_settings(db))
    finally:
        db.close()


@settings_bp.route("/api/settings/overlays", methods=["PATCH"])
def update_overlay_settings():
    """{enabled?: bool, overlays?: {<name>?: bool}}: only what is sent changes."""
    data = json_object()
    changes = {}
    if "enabled" in data:
        if not isinstance(data["enabled"], bool):
            return jsonify({"error": "enabled must be true or false"}), 400
        changes["overlays_enabled"] = data["enabled"]
    overlays = data.get("overlays", {})
    if not isinstance(overlays, dict):
        return jsonify({"error": "overlays must be an object"}), 400
    for name, on in overlays.items():
        if name not in OVERLAYS:
            return jsonify({"error": f"overlays has no {name!r}; the overlays are {', '.join(OVERLAYS)}"}), 400
        if not isinstance(on, bool):
            return jsonify({"error": f"overlays.{name} must be true or false"}), 400
        changes[f"overlay_{name}"] = on

    db = get_db()
    try:
        for key, on in changes.items():
            db.execute("INSERT INTO app_settings (key, value) VALUES (?, ?) "
                       "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, "1" if on else "0"))
        db.commit()
        return jsonify(_read_overlay_settings(db))
    finally:
        db.close()


# --- Wall screen size ----------------------------------------------------------------------------------------------
# How big everything is on the wall display, for a smaller screen: kiosk.sh reads it each time it opens Chromium and
# starts it at that scale (--force-device-scale-factor, like a computer's display scaling), so the pages just see a
# slightly smaller screen. Phones and other computers aren't affected. A percentage, kept as display_scale.
DISPLAY_SCALES = (100, 110, 125, 150)
DEFAULT_DISPLAY_SCALE = 100


def _read_display_scale(db):
    row = db.execute("SELECT value FROM app_settings WHERE key='display_scale'").fetchone()
    try:
        scale = int(row["value"]) if row else DEFAULT_DISPLAY_SCALE
    except ValueError:
        scale = DEFAULT_DISPLAY_SCALE
    return scale if scale in DISPLAY_SCALES else DEFAULT_DISPLAY_SCALE


def _display_state(db, restarted=None):
    import system_setup
    state = {"scale": _read_display_scale(db), "scales": list(DISPLAY_SCALES),
             # Whether this calendar has a wall display to apply it to (a PC running it for development has none)
             "wall_screen": system_setup.kiosk_installed()}
    if restarted is not None:
        state["restarted"] = restarted
    return state


@settings_bp.route("/api/settings/display")
def get_display_settings():
    """{scale, scales, wall_screen}. kiosk.sh reads scale from here too."""
    db = get_db()
    try:
        return jsonify(_display_state(db))
    finally:
        db.close()


@settings_bp.route("/api/settings/display", methods=["PATCH"])
def update_display_settings():
    """{scale}: one of scales. When it changes, the wall display's browser is closed, and kiosk.sh opens it again at
    the new scale a few seconds later. The answer's `restarted` says whether that happened."""
    data = json_object()
    scale = data.get("scale")
    if isinstance(scale, bool) or scale not in DISPLAY_SCALES:
        return jsonify({"error": f"scale must be one of {', '.join(map(str, DISPLAY_SCALES))}"}), 400
    db = get_db()
    try:
        changed = scale != _read_display_scale(db)
        db.execute("INSERT INTO app_settings (key, value) VALUES ('display_scale', ?) "
                   "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (str(scale),))
        db.commit()
        restarted = False
        if changed:
            import system_setup
            restarted = system_setup.restart_browser()
        return jsonify(_display_state(db, restarted))
    finally:
        db.close()


# What happens to a task on the task screen once it is completed: 'hide' it, 'keep' it in the list (shown as
# done), or move it to a 'list' of completed tasks under the others.
COMPLETED_TASKS_MODES = ("hide", "keep", "list")
DEFAULT_COMPLETED_TASKS = "hide"
DEFAULT_UP_FOR_GRABS_NAME = "Up for grabs"
MAX_UP_FOR_GRABS_NAME = 40
DEFAULT_HONEY_DO_NAME = "Honey do"
MAX_HONEY_DO_NAME = 40


def _read_task_settings(db):
    row = db.execute("SELECT value FROM app_settings WHERE key='completed_tasks'").fetchone()
    mode = row["value"] if row else DEFAULT_COMPLETED_TASKS
    if mode not in COMPLETED_TASKS_MODES:
        mode = DEFAULT_COMPLETED_TASKS

    # The order of the profiles' lists on the task screen, as profile ids. Profiles missing from it
    # (new ones) are put after these by the app.
    row = db.execute("SELECT value FROM app_settings WHERE key='task_board_order'").fetchone()
    try:
        order = json.loads(row["value"]) if row else []
    except ValueError:
        order = []
    if not isinstance(order, list) or not all(isinstance(i, int) for i in order):
        order = []

    # Profiles turned off in the task screen's Filter: they have no list. Hidden ones are saved, not shown ones,
    # so a new profile starts out shown.
    row = db.execute("SELECT value FROM app_settings WHERE key='task_hidden_profiles'").fetchone()
    try:
        hidden = json.loads(row["value"]) if row else []
    except ValueError:
        hidden = []
    if not isinstance(hidden, list) or not all(isinstance(i, int) for i in hidden):
        hidden = []

    # The shared "up for grabs" list: whether the task screen shows it, and what it is called
    row = db.execute("SELECT value FROM app_settings WHERE key='up_for_grabs'").fetchone()
    row_name = db.execute("SELECT value FROM app_settings WHERE key='up_for_grabs_name'").fetchone()
    # The honey do list: whether it is shown, what it is called, and the day each of its seasons starts
    honey = db.execute("SELECT value FROM app_settings WHERE key='honey_do'").fetchone()
    honey_name = db.execute("SELECT value FROM app_settings WHERE key='honey_do_name'").fetchone()
    pin_on = db.execute("SELECT value FROM app_settings WHERE key='star_pin'").fetchone()
    pin_hash = db.execute("SELECT value FROM app_settings WHERE key='star_pin_hash'").fetchone()
    return {
        "completed_tasks": mode,
        "board_order": order,
        "hidden_profiles": hidden,
        "up_for_grabs": bool(row and row["value"] == "1"),
        "up_for_grabs_name": (row_name["value"] if row_name else "") or DEFAULT_UP_FOR_GRABS_NAME,
        "honey_do": bool(honey and honey["value"] == "1"),
        "honey_do_name": (honey_name["value"] if honey_name else "") or DEFAULT_HONEY_DO_NAME,
        "seasons": read_starts(db),
        # Creating a task with stars on the big screen asks for the star PIN. Never on without a PIN to ask for.
        "star_pin": bool(pin_on and pin_on["value"] == "1" and pin_hash and pin_hash["value"]),
        "star_pin_set": bool(pin_hash and pin_hash["value"]),
    }


@settings_bp.route("/api/settings/tasks")
def get_task_settings():
    db = get_db()
    result = _read_task_settings(db)
    db.close()
    return jsonify(result)


@settings_bp.route("/api/settings/tasks", methods=["PATCH"])
def update_task_settings():
    data = json_object()
    changes = {}

    if "completed_tasks" in data:
        mode = data["completed_tasks"]
        if mode not in COMPLETED_TASKS_MODES:
            options = ", ".join(COMPLETED_TASKS_MODES)
            return jsonify({"error": f"completed_tasks must be one of {options}"}), 400
        changes["completed_tasks"] = mode

    if "up_for_grabs" in data:
        if not isinstance(data["up_for_grabs"], bool):
            return jsonify({"error": "up_for_grabs must be true or false"}), 400
        changes["up_for_grabs"] = "1" if data["up_for_grabs"] else "0"

    if "up_for_grabs_name" in data:
        name = data["up_for_grabs_name"]
        if not isinstance(name, str) or len(name.strip()) > MAX_UP_FOR_GRABS_NAME:
            return jsonify({"error": f"The name can be at most {MAX_UP_FOR_GRABS_NAME} characters"}), 400
        # An empty name goes back to the default
        changes["up_for_grabs_name"] = name.strip()

    if "honey_do" in data:
        if not isinstance(data["honey_do"], bool):
            return jsonify({"error": "honey_do must be true or false"}), 400
        changes["honey_do"] = "1" if data["honey_do"] else "0"

    if "honey_do_name" in data:
        name = data["honey_do_name"]
        if not isinstance(name, str) or len(name.strip()) > MAX_HONEY_DO_NAME:
            return jsonify({"error": f"The name can be at most {MAX_HONEY_DO_NAME} characters"}), 400
        # An empty name goes back to the default
        changes["honey_do_name"] = name.strip()

    if "star_pin" in data:
        if not isinstance(data["star_pin"], bool):
            return jsonify({"error": "star_pin must be true or false"}), 400
        if data["star_pin"] and not _star_pin_hash():
            return jsonify({"error": "Create a PIN first"}), 400
        changes["star_pin"] = "1" if data["star_pin"] else "0"

    if "seasons" in data:
        starts, problem = clean_starts(data["seasons"])
        if problem:
            return jsonify({"error": problem}), 400
        changes[SEASONS_KEY] = json.dumps(starts)

    for field, key in (("board_order", "task_board_order"), ("hidden_profiles", "task_hidden_profiles")):
        if field not in data:
            continue
        ids = data[field]
        valid = (
            isinstance(ids, list)
            and len(ids) <= 500
            and all(isinstance(i, int) and not isinstance(i, bool) for i in ids)
            and len(set(ids)) == len(ids)
        )
        if not valid:
            return jsonify({"error": f"{field} must be a list of distinct profile ids"}), 400
        changes[key] = json.dumps(ids)

    db = get_db()
    for key, value in changes.items():
        db.execute(
            "INSERT INTO app_settings (key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (key, value),
        )
    db.commit()
    result = _read_task_settings(db)
    db.close()
    return jsonify(result)


# The star PIN: four digits asked for before a task with stars is created on the big screen, so children can't give
# themselves stars. Only a hash of it is kept.
STAR_PIN = re.compile(r"^\d{4}$")


def _star_pin_hash():
    db = get_db()
    row = db.execute("SELECT value FROM app_settings WHERE key='star_pin_hash'").fetchone()
    db.close()
    return row["value"] if row else ""


@settings_bp.route("/api/settings/star-pin", methods=["PUT"])
def set_star_pin():
    """Creates or replaces the star PIN, and turns asking for it on."""
    pin = json_object().get("pin")
    if not isinstance(pin, str) or not STAR_PIN.match(pin):
        return jsonify({"error": "The PIN must be 4 digits"}), 400
    db = get_db()
    for key, value in (("star_pin_hash", generate_password_hash(pin)), ("star_pin", "1")):
        db.execute(
            "INSERT INTO app_settings (key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (key, value),
        )
    db.commit()
    result = _read_task_settings(db)
    db.close()
    return jsonify(result)


@settings_bp.route("/api/settings/star-pin/check", methods=["POST"])
def check_star_pin():
    pin = json_object().get("pin")
    saved = _star_pin_hash()
    ok = isinstance(pin, str) and bool(STAR_PIN.match(pin)) and bool(saved) and check_password_hash(saved, pin)
    return jsonify({"ok": ok})
