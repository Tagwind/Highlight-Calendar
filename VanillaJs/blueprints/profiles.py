"""
Profile API: people who use the calendar, each with an avatar (icon + color),
a name, an optional birth date, and the synced calendars linked to them.

A linked calendar's events are shown in the profile's color; that is resolved
in blueprints/events.py when events are read, so nothing here touches events.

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


def _links_by_profile(db, profile_id=None):
    query = "SELECT profile_id, synced_calendar_id FROM profile_calendars"
    params = ()
    if profile_id is not None:
        query += " WHERE profile_id=?"
        params = (profile_id,)
    links = {}
    for r in db.execute(query + " ORDER BY synced_calendar_id", params):
        links.setdefault(r["profile_id"], []).append(r["synced_calendar_id"])
    return links


def _to_dict(row, links):
    return {
        "id": row["id"],
        "name": row["name"],
        "icon": row["icon"],
        "color": row["color"],
        "birth_date": row["birth_date"],
        "calendar_ids": links.get(row["id"], []),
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

    if "calendar_ids" in data:
        ids = data["calendar_ids"]
        if not isinstance(ids, list) or not all(isinstance(i, int) and not isinstance(i, bool) for i in ids):
            return None, "calendar_ids must be a list of calendar row ids"
        clean["calendar_ids"] = list(dict.fromkeys(ids))  # drop duplicates, keep order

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


def _load(db, profile_id):
    row = db.execute("SELECT * FROM profiles WHERE id=?", (profile_id,)).fetchone()
    if row is None:
        return None
    return _to_dict(row, _links_by_profile(db, profile_id))


# ---------------------------------------------------------------------------
# Profiles
# ---------------------------------------------------------------------------

@profiles_bp.route("/api/profiles")
def list_profiles():
    db = get_db()
    try:
        links = _links_by_profile(db)
        rows = db.execute("SELECT * FROM profiles ORDER BY name COLLATE NOCASE, id").fetchall()
        return jsonify([_to_dict(r, links) for r in rows])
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
        missing = _missing_calendars(db, calendar_ids)
        if missing:
            return _error(f"Unknown calendar ids: {missing}")

        cur = db.execute(
            "INSERT INTO profiles (name, icon, color, birth_date) VALUES (?, ?, ?, ?)",
            (clean["name"], clean.get("icon"), clean["color"], clean.get("birth_date")),
        )
        _set_calendars(db, cur.lastrowid, calendar_ids)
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

        if "calendar_ids" in clean:
            missing = _missing_calendars(db, clean["calendar_ids"])
            if missing:
                return _error(f"Unknown calendar ids: {missing}")

        columns = [c for c in ("name", "icon", "color", "birth_date") if c in clean]
        if columns:
            db.execute(
                f"UPDATE profiles SET {', '.join(c + '=?' for c in columns)} WHERE id=?",
                [clean[c] for c in columns] + [profile_id],
            )
        if "calendar_ids" in clean:
            _set_calendars(db, profile_id, clean["calendar_ids"])
        db.commit()
        return jsonify(_load(db, profile_id))
    finally:
        db.close()


@profiles_bp.route("/api/profiles/<int:profile_id>", methods=["DELETE"])
def delete_profile(profile_id):
    """Removes the profile, its calendar links and its settings (all via ON DELETE CASCADE).
    Events keep their calendar's own color again, because the profile color is applied at read time."""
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
