"""
Event read/write API. Serves both locally-created events and events imported
from calendar providers (Google, etc.) — the `source` column distinguishes them,
but the frontend consumes one unified shape either way.

Register with:
    from blueprints.events import events_bp
    app.register_blueprint(events_bp)
"""

from flask import Blueprint, request, jsonify
from db import get_db

events_bp = Blueprint("events", __name__)


def _row_to_event(row):
    return {
        "id": row["id"],
        "title": row["title"],
        "description": row["description"],
        "start": row["start_time"],
        "end": row["end_time"],
        "all_day": bool(row["all_day"]),
        # A linked profile's color overrides the calendar's own color. It is
        # resolved at read time, so recoloring a profile needs no resync.
        "color": row["display_color"],
        "profile_id": row["profile_id"],
        "source": row["source"],
    }


EVENT_SELECT = """
    SELECT e.*, p.id AS profile_id, COALESCE(p.color, e.color) AS display_color
    FROM events e
    LEFT JOIN synced_calendars sc ON sc.account_id = e.account_id AND sc.calendar_id = e.remote_calendar_id
    LEFT JOIN profile_calendars pc ON pc.synced_calendar_id = sc.id
    LEFT JOIN profiles p ON p.id = pc.profile_id
"""


@events_bp.route("/api/events")
def list_events():
    """
    GET /api/events?start=2026-09-01T00:00:00Z&end=2026-10-01T00:00:00Z

    start/end are optional ISO8601 bounds. Omitting both returns every stored
    event — fine at small scale, but pass a range once you're loading a
    month/week view so this doesn't grow unbounded as data accumulates.
    """
    start = request.args.get("start")
    end = request.args.get("end")

    query = EVENT_SELECT
    params = []
    if start and end:
        # datetime() converts mixed formats ("-06:00" offsets, "Z", plain dates) to UTC
        # before comparing; comparing the raw strings breaks for locally-offset events
        query += " WHERE datetime(e.start_time) < datetime(?) AND datetime(e.end_time) > datetime(?)"
        params = [end, start]
    query += " ORDER BY datetime(e.start_time) ASC"

    db = get_db()
    rows = db.execute(query, params).fetchall()
    db.close()

    return jsonify([_row_to_event(r) for r in rows])


@events_bp.route("/api/events", methods=["POST"])
def create_event():
    """Create a local (non-imported) event."""
    data = request.get_json(force=True)

    required = ("title", "start", "end")
    if not all(k in data for k in required):
        return jsonify({"error": f"Missing required fields: {required}"}), 400

    db = get_db()
    cur = db.execute(
        """INSERT INTO events (title, description, start_time, end_time, all_day, color, source)
           VALUES (?, ?, ?, ?, ?, ?, 'local')""",
        (data["title"], data.get("description"), data["start"], data["end"],
         int(bool(data.get("all_day", False))), data.get("color")),
    )
    db.commit()
    event_id = cur.lastrowid
    row = db.execute(EVENT_SELECT + " WHERE e.id=?", (event_id,)).fetchone()
    db.close()

    return jsonify(_row_to_event(row)), 201


@events_bp.route("/api/events/<int:event_id>", methods=["DELETE"])
def delete_event(event_id):
    db = get_db()
    db.execute("DELETE FROM events WHERE id=?", (event_id,))
    db.commit()
    db.close()
    return jsonify({"ok": True})