"""
Events the AI found, waiting to be checked (the pending_events table, db.py _v9_pending_events).

They are saved as soon as they are found (save_found), so nothing is lost if the app is closed mid-scan, and they
can be reviewed from any device. The app opens each one in the event form; adding it to the calendar (through the
usual POST /api/events) or dismissing it removes it here.

They come from a photo scanned in the app (POST /api/events/from-image), or from Hermes, the AI assistant, which
reads emails and hands over what it finds through its MCP tools (integrations/hermes-mcp): a photo the same way, or
an event written in the email's text through POST /api/pending-events. Nothing from either is put on the calendar
without someone checking it.

Register with:
    from blueprints.pending_events import pending_bp
    app.register_blueprint(pending_bp)
"""

import uuid
from datetime import date, datetime, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from flask import Blueprint, jsonify

from ai_event_pipeline import clean_events
from api_utils import json_object
from db import get_db

pending_bp = Blueprint("pending_events", __name__)

_FIELDS = ("title", "date", "end_date", "start_time", "end_time", "location", "notes")
# Where a pending event can come from: scanned in the app, or handed over by Hermes from an email or a chat
SOURCES = ("photo", "email", "chat")


class BadSource(ValueError):
    pass


def source_of(data, default):
    """(source, source_detail) from a request body. source_detail says more, e.g. who sent the email."""
    source = data.get("source", default)
    if source not in SOURCES:
        raise BadSource(f"source must be one of: {', '.join(SOURCES)}")
    detail = data.get("source_detail")
    if detail is not None and not isinstance(detail, str):
        raise BadSource("source_detail must be text")
    detail = " ".join(detail.split())[:200] if detail else None
    return source, detail or None


def calendar_today():
    """Today where the calendar is: in the time zone chosen in Settings, or the server's own when none is."""
    db = get_db()
    try:
        row = db.execute("SELECT value FROM app_settings WHERE key = 'time_zone'").fetchone()
    finally:
        db.close()
    if row and row["value"]:
        try:
            return datetime.now(ZoneInfo(row["value"])).date()
        except (ZoneInfoNotFoundError, ValueError):
            pass
    return date.today()


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _row(row):
    return {
        "id": row["id"],
        "batch_id": row["batch_id"],
        "source": row["source"],
        "source_detail": row["source_detail"],
        "created_at": row["created_at"],
        **{f: row[f] for f in _FIELDS},
    }


def save_found(drafts, source, source_detail=None):
    """Saves events found together (one photo, one email) as one batch, and returns them as the API lists them.
    `drafts` are already cleaned (ai_event_pipeline.clean_events). Nothing is saved for an empty list."""
    if not drafts:
        return []
    batch_id = uuid.uuid4().hex
    created = _now()
    db = get_db()
    try:
        ids = [
            db.execute(
                f"""INSERT INTO pending_events (batch_id, source, source_detail, created_at, {", ".join(_FIELDS)})
                    VALUES (?, ?, ?, ?, {", ".join("?" for _ in _FIELDS)})""",
                (batch_id, source, source_detail, created, *(d.get(f) for f in _FIELDS)),
            ).lastrowid
            for d in drafts
        ]
        db.commit()
        marks = ", ".join("?" for _ in ids)
        rows = db.execute(f"SELECT * FROM pending_events WHERE id IN ({marks}) ORDER BY id", ids).fetchall()
        return [_row(r) for r in rows]
    finally:
        db.close()


@pending_bp.route("/api/pending-events")
def list_pending():
    """Every event waiting to be checked: the newest batch first, and within a batch in the order found."""
    db = get_db()
    try:
        # Ids only grow, so a batch's highest id says how new it is (created_at has only whole seconds)
        rows = db.execute(
            """SELECT p.* FROM pending_events p
               JOIN (SELECT batch_id, MAX(id) AS newest FROM pending_events GROUP BY batch_id) b USING (batch_id)
               ORDER BY b.newest DESC, p.id"""
        ).fetchall()
    finally:
        db.close()
    return jsonify([_row(r) for r in rows])


@pending_bp.route("/api/pending-events", methods=["POST"])
def add_pending():
    """
    Adds one event to check, for an event that isn't in a photo: Hermes uses it for an event written in an email.

    Body: {title, date: "YYYY-MM-DD", end_date?, start_time?: "HH:MM", end_time?, location?, notes?,
           source?: photo|email|chat (default chat), source_detail?: e.g. who sent it}

    Checked the way the AI's photo answers are (ai_event_pipeline.clean_events): a bad time is dropped (making it
    all-day), and an end not after the start is left off. Answers 201 with the event as GET lists it.
    """
    data = json_object()
    try:
        source, detail = source_of(data, "chat")
    except BadSource as exc:
        return jsonify({"error": str(exc)}), 400
    cleaned = clean_events({"events": [{f: data.get(f) for f in _FIELDS}]})
    if not cleaned:
        return jsonify({"error": "Give the event a title and a date as YYYY-MM-DD"}), 400
    return jsonify(save_found(cleaned, source, detail)[0]), 201


@pending_bp.route("/api/pending-events/<int:pending_id>", methods=["DELETE"])
def remove_pending(pending_id):
    """Removes one: it was added to the calendar, or dismissed. 404 when it is already gone (e.g. checked on
    another device), which the app treats as done."""
    db = get_db()
    try:
        gone = db.execute("DELETE FROM pending_events WHERE id = ?", (pending_id,)).rowcount
        db.commit()
    finally:
        db.close()
    if not gone:
        return jsonify({"error": "That event is no longer waiting to be checked"}), 404
    return jsonify({"deleted": pending_id})
