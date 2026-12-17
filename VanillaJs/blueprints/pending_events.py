"""
Events the AI found, waiting to be checked (the pending_events table, db.py _v9_pending_events).

They are saved as soon as they are found (save_found), so nothing is lost if the app is closed mid-scan, and they
can be reviewed from any device. The app opens each one in the event form; adding it to the calendar (through the
usual POST /api/events) or dismissing it removes it here.

They come from a photo scanned in the app (POST /api/events/from-image), or from Hermes, the AI assistant, which
reads emails and hands over what it finds through its MCP tools (integrations/hermes-mcp): a photo the same way, or
an event written in the email's text through POST /api/pending-events. Nothing from either is put on the calendar
without someone checking it.

While any are waiting, the notification center says so (one notification, key REVIEW_NOTIFICATION_KEY); clicking it
opens the review list on a large screen.

Register with:
    from blueprints.pending_events import pending_bp
    app.register_blueprint(pending_bp)
"""

import json
import logging
import uuid
from datetime import date, datetime, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from flask import Blueprint, jsonify

from ai_event_pipeline import clean_events
from api_utils import json_object
from blueprints.notifications import remove_notification, upsert_notification
from db import _json_list, get_db

pending_bp = Blueprint("pending_events", __name__)
log = logging.getLogger(__name__)

# The notification saying events are waiting (one at a time: each new batch replaces it), and the app action its
# click runs, which opens the review list (registered in the Angular app.ts)
REVIEW_NOTIFICATION_KEY = "pending-events"
REVIEW_ACTION = "open-review"
_FROM = {"photo": "From a scanned photo", "email": "Emailed", "chat": "Sent to Hermes"}

_FIELDS = ("title", "date", "end_date", "start_time", "end_time", "location", "notes")
# Where a pending event can come from: scanned in the app, or handed over by Hermes from an email or a chat
SOURCES = ("photo", "email", "chat")


# Most names one request may give, and how long each may be
MAX_PROFILE_NAMES = 20
MAX_PROFILE_NAME_LENGTH = 60


class BadSource(ValueError):
    pass


def _name_key(name):
    return " ".join(str(name).split()).casefold()


def requested_profile_names(data):
    """The profile names a request gives in `profiles`: a list, or one comma-separated string (as typed in an email
    subject, "Emma, Jack"). Items may themselves hold commas. Empty when it gives none."""
    raw = data.get("profiles")
    if raw is None:
        return []
    if isinstance(raw, str):
        raw = [raw]
    if not isinstance(raw, list) or not all(isinstance(n, str) for n in raw):
        raise BadSource("profiles must be a list of names, or names separated by commas")
    names = [" ".join(part.split()) for item in raw for part in item.split(",")]
    names = list(dict.fromkeys(n for n in names if n))
    if len(names) > MAX_PROFILE_NAMES or any(len(n) > MAX_PROFILE_NAME_LENGTH for n in names):
        raise BadSource("Too many profile names, or one is too long")
    return names


def _typo_distance(a, b):
    """How many typos apart two names are: letters missing, extra or wrong, or two neighbours swapped
    (optimal string alignment distance)."""
    prev2, prev = None, list(range(len(b) + 1))
    for i in range(1, len(a) + 1):
        row = [i] + [0] * len(b)
        for j in range(1, len(b) + 1):
            cost = 0 if a[i - 1] == b[j - 1] else 1
            row[j] = min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost)
            if i > 1 and j > 1 and a[i - 1] == b[j - 2] and a[i - 2] == b[j - 1]:
                row[j] = min(row[j], prev2[j - 2] + 1)
        prev2, prev = prev, row
    return prev[-1]


def _typos_allowed(key):
    """Typos forgiven in a typed name: none in very short ones (too easy to land on someone else), one up to
    5 letters, two beyond."""
    if len(key) < 3:
        return 0
    return 1 if len(key) <= 5 else 2


def match_profiles(names):
    """(profile ids, names not matched, corrections) for names as people type them.

    A name matches, in this order:
    - a profile with that name, ignoring case and spacing;
    - the one profile whose first name it is ("Emma" for "Emma Smith");
    - the one profile it is nearest to, if only a typo or two off its name or first name ("Emmma", "Jakc").
    A name that is a first name of several profiles, or as near to two as each other, matches none. Corrections
    are the typos, as [{"typed": "Emmma", "profile": "Emma Smith"}], so the sender can be told what was assumed."""
    if not names:
        return [], [], []
    db = get_db()
    try:
        profiles = [(r["id"], r["name"], _name_key(r["name"]))
                    for r in db.execute("SELECT id, name FROM profiles ORDER BY id")]
    finally:
        db.close()
    ids, unknown, corrected = [], [], []
    for name in names:
        key = _name_key(name)
        found = [pid for pid, _, pkey in profiles if pkey == key]
        if not found:
            by_first = [pid for pid, _, pkey in profiles if pkey.split(" ")[0] == key]
            found = by_first if len(by_first) == 1 else []
            if not by_first:
                nearest = _nearest_profile(key, profiles)
                if nearest:
                    found = [nearest[0]]
                    corrected.append({"typed": name, "profile": nearest[1]})
        if found:
            ids.extend(i for i in found if i not in ids)
        else:
            unknown.append(name)
    return ids, unknown, corrected


def _nearest_profile(key, profiles):
    """(id, name) of the one profile `key` is a typo or two away from, by full or first name, or None when none
    is near enough or two are equally near."""
    allowed = _typos_allowed(key)
    if not allowed or not profiles:
        return None
    scored = [(min(_typo_distance(key, pkey), _typo_distance(key, pkey.split(" ")[0])), pid, pname)
              for pid, pname, pkey in profiles]
    best = min(d for d, _, _ in scored)
    nearest = [(pid, pname) for d, pid, pname in scored if d == best]
    return nearest[0] if best <= allowed and len(nearest) == 1 else None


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


def _row(row, existing_profiles):
    return {
        # A profile deleted since is left out
        "profile_ids": [i for i in _json_list(row["profile_ids"]) if i in existing_profiles],
        "id": row["id"],
        "batch_id": row["batch_id"],
        "source": row["source"],
        "source_detail": row["source_detail"],
        "created_at": row["created_at"],
        **{f: row[f] for f in _FIELDS},
    }


def _existing_profiles(db):
    return {r["id"] for r in db.execute("SELECT id FROM profiles")}


def _waiting_title(count):
    return f"{count} event{'' if count == 1 else 's'} ready for review"


def _notify_waiting(db, drafts, source, source_detail):
    """Tells the notification center there are events to check, naming the newest. Kept until dismissed, or until
    nothing is waiting (_update_waiting). A failure here is logged, never allowed to lose the events."""
    try:
        count = db.execute("SELECT COUNT(*) FROM pending_events").fetchone()[0]
        origin = _FROM.get(source, "Found")
        if source == "email" and source_detail:
            origin += f" by {source_detail}"
        titles = ", ".join(d.get("title") or "Untitled" for d in drafts)
        upsert_notification(db, _waiting_title(count), f"{origin}: {titles}", drop_off_minutes=0,
                            action_type=REVIEW_ACTION, key=REVIEW_NOTIFICATION_KEY)
    except Exception:
        log.exception("Couldn't send the events-to-review notification")


def _update_waiting(db):
    """After one is checked: the notification's count follows, without counting as new again, and it goes once
    nothing is waiting."""
    try:
        count = db.execute("SELECT COUNT(*) FROM pending_events").fetchone()[0]
        if count:
            db.execute("UPDATE notifications SET title = ? WHERE key = ?",
                       (_waiting_title(count), REVIEW_NOTIFICATION_KEY))
        else:
            remove_notification(db, REVIEW_NOTIFICATION_KEY)
    except Exception:
        log.exception("Couldn't update the events-to-review notification")


def save_found(drafts, source, source_detail=None, profile_ids=None):
    """Saves events found together (one photo, one email) as one batch, and returns them as the API lists them.
    `drafts` are already cleaned (ai_event_pipeline.clean_events). `profile_ids` (see match_profiles) says who they
    are all for. Nothing is saved for an empty list."""
    if not drafts:
        return []
    batch_id = uuid.uuid4().hex
    created = _now()
    profiles = json.dumps(profile_ids) if profile_ids else None
    db = get_db()
    try:
        ids = [
            db.execute(
                f"""INSERT INTO pending_events (batch_id, source, source_detail, profile_ids, created_at,
                                                {", ".join(_FIELDS)})
                    VALUES (?, ?, ?, ?, ?, {", ".join("?" for _ in _FIELDS)})""",
                (batch_id, source, source_detail, profiles, created, *(d.get(f) for f in _FIELDS)),
            ).lastrowid
            for d in drafts
        ]
        _notify_waiting(db, drafts, source, source_detail)
        db.commit()
        marks = ", ".join("?" for _ in ids)
        rows = db.execute(f"SELECT * FROM pending_events WHERE id IN ({marks}) ORDER BY id", ids).fetchall()
        existing = _existing_profiles(db)
        return [_row(r, existing) for r in rows]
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
        existing = _existing_profiles(db)
    finally:
        db.close()
    return jsonify([_row(r, existing) for r in rows])


@pending_bp.route("/api/pending-events", methods=["POST"])
def add_pending():
    """
    Adds one event to check, for an event that isn't in a photo: Hermes uses it for an event written in an email.

    Body: {title, date: "YYYY-MM-DD", end_date?, start_time?: "HH:MM", end_time?, location?, notes?,
           source?: photo|email|chat (default chat), source_detail?: e.g. who sent it,
           profiles?: names of who it is for, a list or "Emma, Jack" (see match_profiles)}

    Checked the way the AI's photo answers are (ai_event_pipeline.clean_events): a bad time is dropped (making it
    all-day), and an end not after the start is left off. Answers 201 with {events: [the event, as GET lists it],
    unknown_profiles: [names that matched no profile],
    corrected_profiles: [{typed, profile}]}, the same shape as POST /api/events/from-image.
    """
    data = json_object()
    try:
        source, detail = source_of(data, "chat")
        profile_ids, unknown, corrected = match_profiles(requested_profile_names(data))
    except BadSource as exc:
        return jsonify({"error": str(exc)}), 400
    cleaned = clean_events({"events": [{f: data.get(f) for f in _FIELDS}]})
    if not cleaned:
        return jsonify({"error": "Give the event a title and a date as YYYY-MM-DD"}), 400
    return jsonify({"events": save_found(cleaned, source, detail, profile_ids), "unknown_profiles": unknown,
                    "corrected_profiles": corrected}), 201


@pending_bp.route("/api/pending-events/<int:pending_id>", methods=["DELETE"])
def remove_pending(pending_id):
    """Removes one: it was added to the calendar, or dismissed. 404 when it is already gone (e.g. checked on
    another device), which the app treats as done."""
    db = get_db()
    try:
        gone = db.execute("DELETE FROM pending_events WHERE id = ?", (pending_id,)).rowcount
        if gone:
            _update_waiting(db)
        db.commit()
    finally:
        db.close()
    if not gone:
        return jsonify({"error": "That event is no longer waiting to be checked"}), 404
    return jsonify({"deleted": pending_id})
