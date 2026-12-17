"""
Profile API: people who use the calendar, each with an avatar (icon + color),
a name, an optional birth date, and the synced calendars linked to them.

A linked calendar's events are shown in the profile's color; that is resolved
in blueprints/events.py when events are read, so nothing here touches events.

A multiple-user profile (is_multiple, e.g. a family) can also send events to calendars that belong to other
profiles (shared_calendar_ids). Those calendars keep their own profile's color for the events they bring in.

Any linked calendar, own or shared, can be primary (primary_calendar_ids): choosing the profile in the event form
ticks those calendars straight away.

Register with:
    from blueprints.profiles import profiles_bp
    app.register_blueprint(profiles_bp)
"""

import json
import re
from datetime import date

from flask import Blueprint, jsonify, request

from db import get_db

profiles_bp = Blueprint("profiles", __name__)

HEX_COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")
ICON_NAME = re.compile(r"^[A-Za-z0-9_-]{1,40}$")
MAX_NAME = 40
MAX_SETTING_KEY = 64


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _error(message, status=400):
    return jsonify({"error": message}), status


LINK_TABLES = ("profile_calendars", "profile_shared_calendars")


def _links_by_profile(db, profile_id=None, table="profile_calendars", primary_only=False):
    query = f"SELECT profile_id, synced_calendar_id FROM {table}"
    where, params = [], []
    if profile_id is not None:
        where.append("profile_id=?")
        params.append(profile_id)
    if primary_only:
        where.append("is_primary=1")
    if where:
        query += " WHERE " + " AND ".join(where)
    links = {}
    for r in db.execute(query + " ORDER BY synced_calendar_id", params):
        links.setdefault(r["profile_id"], []).append(r["synced_calendar_id"])
    return links


def _primaries_by_profile(db, profile_id=None):
    """Primary calendars of each profile, its own and shared ones together."""
    primaries = {}
    for table in LINK_TABLES:
        for pid, ids in _links_by_profile(db, profile_id, table, primary_only=True).items():
            primaries.setdefault(pid, []).extend(ids)
    return {pid: sorted(ids) for pid, ids in primaries.items()}


def _to_dict(row, links, shared, primaries):
    return {
        "id": row["id"],
        "name": row["name"],
        "icon": row["icon"],
        "color": row["color"],
        "birth_date": row["birth_date"],
        "calendar_ids": links.get(row["id"], []),
        "is_multiple": bool(row["is_multiple"]),
        "shared_calendar_ids": shared.get(row["id"], []),
        "primary_calendar_ids": primaries.get(row["id"], []),
    }


def _validate(data, partial):
    """Return (clean_fields, error). With partial=True only the fields present are checked."""
    clean = {}

    if not partial or "name" in data:
        name = data.get("name")
        if not isinstance(name, str) or not name.strip():
            return None, "name is required"
        name = name.strip()
        if len(name) > MAX_NAME:
            return None, f"name must be at most {MAX_NAME} characters"
        clean["name"] = name

    if not partial or "color" in data:
        color = data.get("color")
        if not isinstance(color, str) or not HEX_COLOR.match(color):
            return None, "color must be a #rrggbb hex value"
        clean["color"] = color.lower()

    if "icon" in data:
        icon = data["icon"]
        if icon in (None, ""):
            clean["icon"] = None
        elif isinstance(icon, str) and ICON_NAME.match(icon):
            clean["icon"] = icon
        else:
            return None, "icon must be an icon name or null"

    if "birth_date" in data:
        raw = data["birth_date"]
        if raw in (None, ""):
            clean["birth_date"] = None
        else:
            try:
                parsed = date.fromisoformat(raw) if isinstance(raw, str) else None
            except ValueError:
                parsed = None
            if parsed is None:
                return None, "birth_date must be YYYY-MM-DD"
            if parsed > date.today():
                return None, "birth_date cannot be in the future"
            clean["birth_date"] = parsed.isoformat()

    if "is_multiple" in data:
        if not isinstance(data["is_multiple"], bool):
            return None, "is_multiple must be true or false"
        clean["is_multiple"] = data["is_multiple"]

    for key in ("calendar_ids", "shared_calendar_ids", "primary_calendar_ids"):
        if key in data:
            ids = data[key]
            if not isinstance(ids, list) or not all(isinstance(i, int) and not isinstance(i, bool) for i in ids):
                return None, f"{key} must be a list of calendar row ids"
            clean[key] = list(dict.fromkeys(ids))  # drop duplicates, keep order

    return clean, None


def _missing_calendars(db, ids):
    if not ids:
        return []
    marks = ",".join("?" * len(ids))
    found = {r["id"] for r in db.execute(f"SELECT id FROM synced_calendars WHERE id IN ({marks})", ids)}
    return [i for i in ids if i not in found]


def _set_calendars(db, profile_id, ids):
    """Replace this profile's links. A calendar already linked to another profile moves here."""
    db.execute("DELETE FROM profile_calendars WHERE profile_id=?", (profile_id,))
    for cal_id in ids:
        db.execute(
            "INSERT OR REPLACE INTO profile_calendars (synced_calendar_id, profile_id) VALUES (?, ?)",
            (cal_id, profile_id),
        )


def _set_shared_calendars(db, profile_id, ids):
    """Replace the calendars this multiple-user profile can send events to."""
    db.execute("DELETE FROM profile_shared_calendars WHERE profile_id=?", (profile_id,))
    for cal_id in ids:
        db.execute(
            "INSERT INTO profile_shared_calendars (profile_id, synced_calendar_id) VALUES (?, ?)",
            (profile_id, cal_id),
        )


def _set_primaries(db, profile_id, ids):
    """Mark which of this profile's linked calendars (own or shared) are primary. Ids it isn't linked to are ignored."""
    marks = ",".join("?" * len(ids))  # SQLite allows an empty IN (), which is false
    for table in LINK_TABLES:
        db.execute(
            f"UPDATE {table} SET is_primary = (synced_calendar_id IN ({marks})) WHERE profile_id=?",
            [*ids, profile_id],
        )


def _load(db, profile_id):
    row = db.execute("SELECT * FROM profiles WHERE id=?", (profile_id,)).fetchone()
    if row is None:
        return None
    return _to_dict(
        row,
        _links_by_profile(db, profile_id),
        _links_by_profile(db, profile_id, "profile_shared_calendars"),
        _primaries_by_profile(db, profile_id),
    )


# ---------------------------------------------------------------------------
# Profiles
# ---------------------------------------------------------------------------

@profiles_bp.route("/api/profiles")
def list_profiles():
    db = get_db()
    try:
        links = _links_by_profile(db)
        shared = _links_by_profile(db, table="profile_shared_calendars")
        primaries = _primaries_by_profile(db)
        rows = db.execute("SELECT * FROM profiles ORDER BY name COLLATE NOCASE, id").fetchall()
        return jsonify([_to_dict(r, links, shared, primaries) for r in rows])
    finally:
        db.close()


@profiles_bp.route("/api/profiles/<int:profile_id>")
def get_profile(profile_id):
    db = get_db()
    try:
        profile = _load(db, profile_id)
        return jsonify(profile) if profile else _error("Profile not found", 404)
    finally:
        db.close()


@profiles_bp.route("/api/profiles", methods=["POST"])
def create_profile():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return _error("Expected a JSON object")
    clean, err = _validate(data, partial=False)
    if err:
        return _error(err)

    db = get_db()
    try:
        calendar_ids = clean.get("calendar_ids", [])
        shared_ids = clean.get("shared_calendar_ids", [])
        missing = _missing_calendars(db, calendar_ids + shared_ids)
        if missing:
            return _error(f"Unknown calendar ids: {missing}")
        if shared_ids and not clean.get("is_multiple"):
            return _error("Only a multiple-user profile can share other profiles' calendars")

        cur = db.execute(
            "INSERT INTO profiles (name, icon, color, birth_date, is_multiple) VALUES (?, ?, ?, ?, ?)",
            (clean["name"], clean.get("icon"), clean["color"], clean.get("birth_date"),
             int(clean.get("is_multiple", False))),
        )
        _set_calendars(db, cur.lastrowid, calendar_ids)
        _set_shared_calendars(db, cur.lastrowid, shared_ids)
        _set_primaries(db, cur.lastrowid, clean.get("primary_calendar_ids", []))
        db.commit()
        return jsonify(_load(db, cur.lastrowid)), 201
    finally:
        db.close()


@profiles_bp.route("/api/profiles/<int:profile_id>", methods=["PUT", "PATCH"])
def update_profile(profile_id):
    """Update only the fields that are present in the body."""
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return _error("Expected a JSON object")
    clean, err = _validate(data, partial=True)
    if err:
        return _error(err)

    db = get_db()
    try:
        if db.execute("SELECT 1 FROM profiles WHERE id=?", (profile_id,)).fetchone() is None:
            return _error("Profile not found", 404)

        missing = _missing_calendars(db, clean.get("calendar_ids", []) + clean.get("shared_calendar_ids", []))
        if missing:
            return _error(f"Unknown calendar ids: {missing}")
        if clean.get("shared_calendar_ids") and clean.get("is_multiple") is False:
            return _error("Only a multiple-user profile can share other profiles' calendars")

        # Replacing the links resets their flags, so the primaries are kept unless new ones are given
        primary_ids = clean.get("primary_calendar_ids")
        if primary_ids is None:
            primary_ids = _primaries_by_profile(db, profile_id).get(profile_id, [])

        if "is_multiple" in clean:
            clean["is_multiple"] = int(clean["is_multiple"])
        columns = [c for c in ("name", "icon", "color", "birth_date", "is_multiple") if c in clean]
        if columns:
            db.execute(
                f"UPDATE profiles SET {', '.join(c + '=?' for c in columns)} WHERE id=?",
                [clean[c] for c in columns] + [profile_id],
            )
        if "calendar_ids" in clean:
            _set_calendars(db, profile_id, clean["calendar_ids"])
        if "shared_calendar_ids" in clean:
            multiple = db.execute("SELECT is_multiple FROM profiles WHERE id=?", (profile_id,)).fetchone()[0]
            if clean["shared_calendar_ids"] and not multiple:
                db.rollback()
                return _error("Only a multiple-user profile can share other profiles' calendars")
            _set_shared_calendars(db, profile_id, clean["shared_calendar_ids"])
        if clean.get("is_multiple") == 0:  # no longer a multiple-user profile: nothing left to share
            _set_shared_calendars(db, profile_id, [])
        _set_primaries(db, profile_id, primary_ids)
        db.commit()
        return jsonify(_load(db, profile_id))
    finally:
        db.close()


@profiles_bp.route("/api/profiles/<int:profile_id>", methods=["DELETE"])
def delete_profile(profile_id):
    """Removes the profile, its calendar links and its settings (all via ON DELETE CASCADE).
    Events keep their calendar's own color again, because the profile color is applied at read time.
    It is taken off repeating events the same way, so their future occurrences are made for whoever is left."""
    db = get_db()
    try:
        deleted = db.execute("DELETE FROM profiles WHERE id=?", (profile_id,)).rowcount
        db.commit()
        return jsonify({"ok": True}) if deleted else _error("Profile not found", 404)
    finally:
        db.close()


# ---------------------------------------------------------------------------
# Per-profile settings (free-form key/value, values stored as JSON)
# ---------------------------------------------------------------------------

@profiles_bp.route("/api/profiles/<int:profile_id>/settings")
def get_profile_settings(profile_id):
    db = get_db()
    try:
        if db.execute("SELECT 1 FROM profiles WHERE id=?", (profile_id,)).fetchone() is None:
            return _error("Profile not found", 404)
        rows = db.execute("SELECT key, value FROM profile_settings WHERE profile_id=?", (profile_id,))
        return jsonify({r["key"]: json.loads(r["value"]) for r in rows})
    finally:
        db.close()


@profiles_bp.route("/api/profiles/<int:profile_id>/settings", methods=["PUT", "PATCH"])
def update_profile_settings(profile_id):
    """Merge the given keys into the profile's settings; a null value deletes that key."""
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return _error("Expected a JSON object")
    if any(not isinstance(k, str) or not k or len(k) > MAX_SETTING_KEY for k in data):
        return _error(f"Setting keys must be 1-{MAX_SETTING_KEY} characters")

    db = get_db()
    try:
        if db.execute("SELECT 1 FROM profiles WHERE id=?", (profile_id,)).fetchone() is None:
            return _error("Profile not found", 404)
        for key, value in data.items():
            if value is None:
                db.execute("DELETE FROM profile_settings WHERE profile_id=? AND key=?", (profile_id, key))
            else:
                db.execute(
                    "INSERT INTO profile_settings (profile_id, key, value) VALUES (?, ?, ?) "
                    "ON CONFLICT(profile_id, key) DO UPDATE SET value=excluded.value",
                    (profile_id, key, json.dumps(value)),
                )
        db.commit()
        rows = db.execute("SELECT key, value FROM profile_settings WHERE profile_id=?", (profile_id,))
        return jsonify({r["key"]: json.loads(r["value"]) for r in rows})
    finally:
        db.close()
