"""
Flask blueprint for AI-assisted event creation from the Pi Camera.

Register in your main app.py:

    from routes_events_ai import events_ai_bp
    app.register_blueprint(events_ai_bp)

This endpoint returns a DRAFT event -- it does not write to SQLite.
The frontend should show it in a confirmation card and let the user
edit/accept before calling your existing event-create endpoint.
"""

from datetime import date

from flask import Blueprint, jsonify, request

from pi_camera_capture import capture_and_preprocess
from ai_event_pipeline import extract_events_from_image

events_ai_bp = Blueprint("events_ai", __name__, url_prefix="/api/events")


@events_ai_bp.route("/capture", methods=["POST"])
def capture_and_extract():
    """
    Triggers the Pi Camera, captures a still, runs it through the local
    vision + text pipeline, and returns a LIST of draft events as JSON.

    Works for a single flyer (list of length 1) as well as a photo of a
    calendar/schedule with many events on it -- the frontend should
    render a confirm card per event so the user can review/edit/deselect
    each one before mass-committing them.

    Optional JSON body: {"reference_date": "YYYY-MM-DD"}
    Defaults to today if omitted -- used to resolve relative dates
    like "next Tuesday" found in the image.
    """
    body = request.get_json(silent=True) or {}
    reference_date = date.today()
    if "reference_date" in body:
        try:
            reference_date = date.fromisoformat(body["reference_date"])
        except ValueError:
            return jsonify({"error": "reference_date must be YYYY-MM-DD"}), 400

    try:
        image_path = capture_and_preprocess()
        draft_events = extract_events_from_image(image_path, reference_date=reference_date)
    except Exception as exc:  # noqa: BLE001 -- surface pipeline errors to the UI
        return jsonify({"error": str(exc)}), 500

    return jsonify({
        "draft_events": draft_events,
        "count": len(draft_events),
        "image_path": str(image_path),
    })