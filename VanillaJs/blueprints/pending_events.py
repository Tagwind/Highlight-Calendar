"""
Events the AI found, waiting to be checked (the pending_events table, db.py _v9_pending_events).

They are saved as soon as they are found (save_found), so nothing is lost if the app is closed mid-scan, and they
can be reviewed from any device. The app opens each one in the event form; adding it to the calendar (through the
usual POST /api/events) or dismissing it removes it here.

Register with:
    from blueprints.pending_events import pending_bp
    app.register_blueprint(pending_bp)
"""

import uuid
from datetime import datetime, timezone

from flask import Blueprint, jsonify

from db import get_db

pending_bp = Blueprint("pending_events", __name__)

_FIELDS = ("title", "date", "end_date", "start_time", "end_time", "location", "notes")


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
