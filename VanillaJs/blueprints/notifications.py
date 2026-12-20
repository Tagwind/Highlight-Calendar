"""
Notification API: the list behind the notification center in the side nav.

Anything in the backend can send one with send_notification(); the frontend sends them with POST /api/notifications.
A notification either drops off after drop_off_minutes or, with 0, stays until the user dismisses it.

Register with:
    from blueprints.notifications import notifications_bp
    app.register_blueprint(notifications_bp)
"""

import json
import re
from datetime import datetime, timedelta, timezone

from flask import Blueprint, jsonify, request

from changes import publish
from db import get_db

notifications_bp = Blueprint("notifications", __name__)

MAX_TITLE = 120
MAX_DESCRIPTION = 500
MAX_KEY = 200
MAX_ACTION_DATA = 10_000  # bytes of JSON
MAX_DROP_OFF_MINUTES = 365 * 24 * 60
DEFAULT_DROP_OFF_MINUTES = 60
ACTION_TYPE = re.compile(r"^[A-Za-z0-9_.:-]{1,64}$")


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _error(message, status=400):
    return jsonify({"error": message}), status


def _iso(dt):
    return dt.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _now():
    return _iso(datetime.now(timezone.utc))


def _to_dict(row):
    action = None
    if row["action_type"]:
        action = {
            "type": row["action_type"],
            "data": json.loads(row["action_data"]) if row["action_data"] else None,
        }
    return {
        "id": row["id"],
        "key": row["key"],
        "title": row["title"],
        "description": row["description"],
        "action": action,
        "created_at": row["created_at"],
        "expires_at": row["expires_at"],
    }


def _delete_expired(db):
    db.execute("DELETE FROM notifications WHERE expires_at IS NOT NULL AND expires_at <= ?", (_now(),))


def _validate(data):
    """Return (clean_fields, error)."""
    title = data.get("title")
    if not isinstance(title, str) or not title.strip():
        return None, "title is required"
    title = title.strip()
    if len(title) > MAX_TITLE:
        return None, f"title must be at most {MAX_TITLE} characters"

    description = data.get("description")
    if description is not None:
        if not isinstance(description, str):
            return None, "description must be text"
        description = description.strip() or None
        if description and len(description) > MAX_DESCRIPTION:
            return None, f"description must be at most {MAX_DESCRIPTION} characters"

    minutes = data.get("drop_off_minutes", DEFAULT_DROP_OFF_MINUTES)
    if isinstance(minutes, bool) or not isinstance(minutes, (int, float)) or not 0 <= minutes <= MAX_DROP_OFF_MINUTES:
        return None, f"drop_off_minutes must be a number from 0 to {MAX_DROP_OFF_MINUTES}"

    key = data.get("key")
    if key is not None and (not isinstance(key, str) or not key or len(key) > MAX_KEY):
        return None, f"key must be text of at most {MAX_KEY} characters"

    action_type = action_data = None
    action = data.get("action")
    if action is not None:
        if not isinstance(action, dict) or not isinstance(action.get("type"), str) or not ACTION_TYPE.match(action["type"]):
            return None, "action must be {type, data} with a short name for type"
        action_type = action["type"]
        if action.get("data") is not None:
            action_data = json.dumps(action["data"])
            if len(action_data) > MAX_ACTION_DATA:
                return None, "action data is too large"

    return {
        "title": title,
        "description": description,
        "drop_off_minutes": minutes,
        "key": key,
        "action_type": action_type,
        "action_data": action_data,
    }, None


def _insert(db, fields):
    now = datetime.now(timezone.utc)
    minutes = fields["drop_off_minutes"]
    expires = _iso(now + timedelta(minutes=minutes)) if minutes else None
    if fields["key"]:
        db.execute("DELETE FROM notifications WHERE key=?", (fields["key"],))
    cur = db.execute(
        """INSERT INTO notifications (key, title, description, action_type, action_data, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)""",
        (fields["key"], fields["title"], fields["description"], fields["action_type"], fields["action_data"],
         _iso(now), expires),
    )
    return db.execute("SELECT * FROM notifications WHERE id=?", (cur.lastrowid,)).fetchone()


def upsert_notification(db, title, description=None, drop_off_minutes=DEFAULT_DROP_OFF_MINUTES, action_type=None,
                        action_data=None, key=None):
    """Adds a notification on an open connection, without committing: for code in the middle of its own transaction
    (the sync), which would otherwise wait on itself for the database. Over-long text is cut to fit."""
    if description and len(description) > MAX_DESCRIPTION:
        description = description[: MAX_DESCRIPTION - 1] + "…"
    data = {"title": title[:MAX_TITLE], "description": description, "drop_off_minutes": drop_off_minutes, "key": key}
    if action_type:
        data["action"] = {"type": action_type, "data": action_data}
    fields, err = _validate(data)
    if err:
        raise ValueError(err)
    return _to_dict(_insert(db, fields))


def remove_notification(db, key):
    """Takes back the notification sent with `key` (the problem it was about is solved). Doesn't commit."""
    db.execute("DELETE FROM notifications WHERE key=?", (key,))


def send_notification(title, description=None, drop_off_minutes=DEFAULT_DROP_OFF_MINUTES, action_type=None,
                      action_data=None, key=None):
    """Adds a notification from the backend, e.g. a failed sync. Returns it as the API would, or raises ValueError.

        send_notification("Calendar sync failed", "Reconnect your Google account", drop_off_minutes=0,
                          key="sync-failed")
    """
    data = {"title": title, "description": description, "drop_off_minutes": drop_off_minutes, "key": key}
    if action_type:
        data["action"] = {"type": action_type, "data": action_data}
    fields, err = _validate(data)
    if err:
        raise ValueError(err)
    db = get_db()
    try:
        row = _insert(db, fields)
        db.commit()
        publish("notifications")  # open screens show it now (changes.py)
        return _to_dict(row)
    finally:
        db.close()


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------

@notifications_bp.route("/api/notifications")
def list_notifications():
    """Ones that must be dismissed first, then the ones that drop off on their own; newest first in each."""
    db = get_db()
    _delete_expired(db)
    db.commit()
    rows = db.execute(
        "SELECT * FROM notifications ORDER BY expires_at IS NOT NULL, created_at DESC, id DESC"
    ).fetchall()
    db.close()
    return jsonify([_to_dict(r) for r in rows])


@notifications_bp.route("/api/notifications", methods=["POST"])
def create_notification():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return _error("expected a JSON object")
    fields, err = _validate(data)
    if err:
        return _error(err)
    db = get_db()
    row = _insert(db, fields)
    db.commit()
    db.close()
    return jsonify(_to_dict(row)), 201


@notifications_bp.route("/api/notifications/<int:notification_id>", methods=["DELETE"])
def dismiss_notification(notification_id):
    db = get_db()
    db.execute("DELETE FROM notifications WHERE id=?", (notification_id,))
    db.commit()
    db.close()
    return jsonify({"ok": True})


@notifications_bp.route("/api/notifications", methods=["DELETE"])
def clear_notifications():
    db = get_db()
    db.execute("DELETE FROM notifications")
    db.commit()
    db.close()
    return jsonify({"ok": True})
