"""
Event read/write API. Serves both locally-created events and events imported
from calendar providers (Google, etc.) — the `source` column distinguishes them,
but the frontend consumes one unified shape either way.

Two-way sync: creating, editing or deleting an event that belongs to a synced
calendar (account on sync_direction='two_way', writable calendar) marks the row
dirty and pushes it to the provider straight away. If the push can't run or fails
the change stays queued (dirty=1) and the background sync retries it.

Register with:
    from blueprints.events import events_bp
    app.register_blueprint(events_bp)
"""

from datetime import date, datetime, timedelta

from flask import Blueprint, request, jsonify
from db import get_db
from sync_engine import run_sync, writable_calendar, new_remote_event_id, WRITABLE_ROLES

events_bp = Blueprint("events", __name__)


def _row_to_event(row):
    synced = row["account_id"] is not None
    editable = (not synced) or (
        row["sync_direction"] == "two_way"
        and row["access_role"] in (None, *WRITABLE_ROLES)
    )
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
        # Which synced calendar (synced_calendars.id) the event lives on; null for local events.
        "synced_calendar_id": row["synced_calendar_id"],
        "editable": editable,
        "sync_pending": bool(row["dirty"]),
        "sync_error": row["sync_error"],
    }


EVENT_SELECT = """
    SELECT e.*, p.id AS profile_id, COALESCE(p.color, e.color) AS display_color,
           sc.id AS synced_calendar_id, sc.access_role, a.sync_direction
    FROM events e
    LEFT JOIN synced_calendars sc ON sc.account_id = e.account_id AND sc.calendar_id = e.remote_calendar_id
    LEFT JOIN calendar_accounts a ON a.id = e.account_id
    LEFT JOIN profile_calendars pc ON pc.synced_calendar_id = sc.id
    LEFT JOIN profiles p ON p.id = pc.profile_id
"""


def _get_event_row(db, event_id):
    return db.execute(EVENT_SELECT + " WHERE e.id=? AND e.deleted=0", (event_id,)).fetchone()


# ---------------------------------------------------------------------------
# Validation / push helpers
# ---------------------------------------------------------------------------

def _parse_dt(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def _normalize_times(start, end, all_day, needs_offset):
    """Returns (start, end) ready to store, or raises ValueError with a user-facing message.
    All-day events are stored as YYYY-MM-DD with an exclusive end (Google's convention)."""
    if not isinstance(start, str) or not isinstance(end, str):
        raise ValueError("start and end must be ISO8601 strings")
    try:
        if all_day:
            s, e = date.fromisoformat(start[:10]), date.fromisoformat(end[:10])
            if e <= s:
                e = s + timedelta(days=1)
            return s.isoformat(), e.isoformat()
        s, e = _parse_dt(start), _parse_dt(end)
    except ValueError:
        raise ValueError("start and end must be valid ISO8601 dates/times")
    if (s.tzinfo is None) != (e.tzinfo is None):
        raise ValueError("start and end must both include a UTC offset, or both omit it")
    if needs_offset and s.tzinfo is None:
        raise ValueError("Timed events on a synced calendar need a UTC offset or 'Z' (e.g. 2026-12-09T15:00:00Z)")
    if e <= s:
        raise ValueError("end must be after start")
    return start, end


def _push_now(db, account_id, event_id):
    """Push this account's queued changes immediately and report how it went for `event_id`.
    Statuses: 'synced', 'pending' (queued; will retry), 'failed' (queued, with an error)."""
    db.commit()
    result = run_sync(account_id=account_id, push_only=True, wait=True)
    row = db.execute("SELECT dirty, sync_error FROM events WHERE id=?", (event_id,)).fetchone()
    if row is None or not row["dirty"]:
        return {"status": "synced", "conflicts": result.get("conflicts", [])}
    if row["sync_error"]:
        return {"status": "failed", "error": row["sync_error"]}
    return {"status": "pending", "error": "; ".join(result.get("errors", [])) or None}


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------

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

    query = EVENT_SELECT + " WHERE e.deleted = 0"  # hide events waiting for their delete to be pushed
    params = []
    if start and end:
        # datetime() converts mixed formats ("-06:00" offsets, "Z", plain dates) to UTC
        # before comparing; comparing the raw strings breaks for locally-offset events
        query += " AND datetime(e.start_time) < datetime(?) AND datetime(e.end_time) > datetime(?)"
        params = [end, start]
    query += " ORDER BY datetime(e.start_time) ASC"

    db = get_db()
    rows = db.execute(query, params).fetchall()
    db.close()

    return jsonify([_row_to_event(r) for r in rows])


@events_bp.route("/api/events", methods=["POST"])
def create_event():
    """
    Create an event.

    Without `synced_calendar_id` it is a local-only event. With it (an id from
    GET /api/calendar-accounts -> calendars[].id) the event is created on that
    calendar and pushed to the provider.

    Body: {title, start, end, description?, all_day?, color?, synced_calendar_id?}
    """
    data = request.get_json(force=True) or {}

    required = ("title", "start", "end")
    if not all(k in data for k in required) or not str(data["title"]).strip():
        return jsonify({"error": f"Missing required fields: {required}"}), 400

    db = get_db()
    try:
        account_id = cal = None
        if data.get("synced_calendar_id") is not None:
            cal = db.execute(
                """SELECT sc.calendar_id, sc.color, sc.account_id, a.provider
                   FROM synced_calendars sc JOIN calendar_accounts a ON a.id = sc.account_id
                   WHERE sc.id=?""",
                (data["synced_calendar_id"],),
            ).fetchone()
            if not cal:
                return jsonify({"error": "Unknown synced_calendar_id"}), 404
            ok, reason = writable_calendar(db, cal["account_id"], cal["calendar_id"])
            if not ok:
                return jsonify({"error": reason}), 403
            account_id = cal["account_id"]

        all_day = bool(data.get("all_day", False))
        try:
            start, end = _normalize_times(data["start"], data["end"], all_day, needs_offset=cal is not None)
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400

        if cal:
            # The id is chosen here (not by the provider) so a retried push can't create duplicates.
            cur = db.execute(
                """INSERT INTO events (title, description, start_time, end_time, all_day, color, source,
                                       account_id, remote_calendar_id, remote_event_id, dirty)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)""",
                (data["title"], data.get("description"), start, end, int(all_day), cal["color"],
                 cal["provider"], account_id, cal["calendar_id"], new_remote_event_id()),
            )
        else:
            cur = db.execute(
                """INSERT INTO events (title, description, start_time, end_time, all_day, color, source)
                   VALUES (?, ?, ?, ?, ?, ?, 'local')""",
                (data["title"], data.get("description"), start, end, int(all_day), data.get("color")),
            )
        event_id = cur.lastrowid

        sync = _push_now(db, account_id, event_id) if cal else None
        db.commit()
        body = _row_to_event(_get_event_row(db, event_id))
        if sync:
            body["sync"] = sync
        return jsonify(body), 201
    finally:
        db.close()


@events_bp.route("/api/events/<int:event_id>", methods=["PUT", "PATCH"])
def update_event(event_id):
    """
    Edit an event. Send only the fields to change: title, description, start, end, all_day
    (and color for local events). Moving an event to another calendar isn't supported.
    """
    data = request.get_json(force=True) or {}
    db = get_db()
    try:
        row = _get_event_row(db, event_id)
        if not row:
            return jsonify({"error": "Event not found"}), 404

        synced = row["account_id"] is not None
        if synced:
            ok, reason = writable_calendar(db, row["account_id"], row["remote_calendar_id"])
            if not ok:
                return jsonify({"error": reason}), 403
            if data.get("synced_calendar_id") not in (None, row["synced_calendar_id"]):
                return jsonify({"error": "Moving an event to another calendar isn't supported"}), 400

        title = data.get("title", row["title"])
        if not str(title).strip():
            return jsonify({"error": "title can't be empty"}), 400
        all_day = bool(data["all_day"]) if "all_day" in data else bool(row["all_day"])
        try:
            start, end = _normalize_times(
                data.get("start", row["start_time"]), data.get("end", row["end_time"]),
                all_day, needs_offset=synced)
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400

        description = data["description"] if "description" in data else row["description"]
        color = row["color"] if synced else data.get("color", row["color"])

        db.execute(
            """UPDATE events SET title=?, description=?, start_time=?, end_time=?, all_day=?, color=?,
                      dirty=?, sync_error=NULL, updated_at=datetime('now') WHERE id=?""",
            (title, description, start, end, int(all_day), color, int(synced), event_id),
        )
        sync = _push_now(db, row["account_id"], event_id) if synced else None
        db.commit()
        body = _row_to_event(_get_event_row(db, event_id))
        if sync:
            body["sync"] = sync
        return jsonify(body)
    finally:
        db.close()


@events_bp.route("/api/events/<int:event_id>", methods=["DELETE"])
def delete_event(event_id):
    db = get_db()
    try:
        row = _get_event_row(db, event_id)
        if not row:
            return jsonify({"ok": True})  # already gone

        if row["account_id"] is None:
            db.execute("DELETE FROM events WHERE id=?", (event_id,))
            db.commit()
            return jsonify({"ok": True})

        ok, reason = writable_calendar(db, row["account_id"], row["remote_calendar_id"])
        if not ok:
            # Deleting a pull-only copy would just bring it back on the next sync.
            return jsonify({"error": reason}), 403

        # Tombstone first, then push; the row is removed once the provider confirms.
        db.execute("UPDATE events SET deleted=1, dirty=1, sync_error=NULL WHERE id=?", (event_id,))
        sync = _push_now(db, row["account_id"], event_id)
        return jsonify({"ok": True, "sync": sync})
    finally:
        db.close()
