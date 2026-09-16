from flask import Blueprint, jsonify, request

from db import get_db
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
    data = request.get_json(force=True)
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