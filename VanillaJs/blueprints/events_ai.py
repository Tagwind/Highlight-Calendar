"""
Events read from a photo by the AI (see ai_event_pipeline.py).

POST /api/events/from-image saves what it finds as PENDING events (blueprints/pending_events.py), not calendar
events: the app opens each one in the event form, where the user checks it and saves it through the usual
POST /api/events. Saving them before answering means a scan isn't lost if the app is closed while it runs.

Register with:
    from blueprints.events_ai import events_ai_bp
    app.register_blueprint(events_ai_bp)
"""

import base64
import binascii
from datetime import date

from flask import Blueprint, jsonify

from ai_event_pipeline import AiError, extract_events
from api_utils import json_object
from blueprints.pending_events import (
    BadSource, calendar_today, match_profiles, requested_profile_names, save_found, source_of,
)

events_ai_bp = Blueprint("events_ai", __name__)

# The app shrinks a photo to ~1280px before sending it, which comes to a few hundred KB. This leaves plenty of room
# while refusing anything absurd.
MAX_IMAGE_BYTES = 8 * 1024 * 1024
# What Ollama's vision models accept
_SIGNATURES = (b"\xff\xd8\xff", b"\x89PNG\r\n\x1a\n")


class _BadRequest(ValueError):
    pass


def _image_from(value):
    """The image's bytes, from base64 or a data: URL."""
    if not isinstance(value, str) or not value:
        raise _BadRequest("Send the photo as base64 in 'image'")
    if value.startswith("data:"):
        value = value.partition(",")[2]
    if len(value) > MAX_IMAGE_BYTES * 4 // 3 + 4:
        raise _BadRequest("The photo is too large")
    try:
        data = base64.b64decode(value, validate=True)
    except (binascii.Error, ValueError):
        raise _BadRequest("The photo isn't valid base64")
    if not data.startswith(_SIGNATURES):
        raise _BadRequest("The photo must be a JPEG or PNG")
    return data


def _today_from(value):
    if not value:
        return calendar_today()
    try:
        if isinstance(value, str):
            return date.fromisoformat(value)
    except ValueError:
        pass
    raise _BadRequest("today must be YYYY-MM-DD")


@events_ai_bp.route("/api/events/from-image", methods=["POST"])
def events_from_image():
    """
    Body: {image: base64 JPEG or PNG (a data: URL is fine), today?: "YYYY-MM-DD",
           source?: photo|email|chat (default photo), source_detail?: e.g. who sent the email,
           profiles?: names of who the events are for, a list or "Emma, Jack"}

    `today` is the date where the calendar is, used to work out dates like "next Saturday" or a date with no year.
    The app sends it; left out, it is today in the time zone chosen in Settings (or the server's, if none is).
    Hermes passes `source` "email" and the sender, so the app can show where each event came from.

    `profiles` are matched to the household's profiles (pending_events.match_profiles); every event found is for
    them. Hermes passes the names listed in an email's subject.

    Answers {events: [...], unknown_profiles: [names that matched no profile],
    corrected_profiles: [{typed, profile}: names taken as a typo of a profile's]}. `events` are the pending events
    saved, as GET /api/pending-events lists them ({id, batch_id,
    source, title, date, end_date, start_time, end_time, location, notes, ...}). Dates are YYYY-MM-DD and times
    HH:MM local to the calendar; end_date, the times, location and notes may be null (no start time means an
    all-day event). An empty list means no event was found, and nothing was saved.
    """
    data = json_object()
    try:
        image = _image_from(data.get("image"))
        today = _today_from(data.get("today"))
        source, detail = source_of(data, "photo")
        profile_ids, unknown, corrected = match_profiles(requested_profile_names(data))
    except (_BadRequest, BadSource) as exc:
        return jsonify({"error": str(exc)}), 400
    try:
        drafts = extract_events(image, today)
    except AiError as exc:
        return jsonify({"error": str(exc)}), exc.http_status
    return jsonify({"events": save_found(drafts, source, detail, profile_ids), "unknown_profiles": unknown,
                    "corrected_profiles": corrected})
