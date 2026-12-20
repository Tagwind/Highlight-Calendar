"""
Event read/write API. Serves both locally-created events and events imported
from calendar providers (Google, etc.) — the `source` column distinguishes them,
but the frontend consumes one unified shape either way.

An event can be on several calendars at once. Each calendar holds its own row (and its own copy
at the provider); rows that are copies of one event share a group_id. Creating, editing and deleting
act on the whole group, so one request changes every copy.

Two-way sync: creating, editing or deleting an event on a synced calendar (account on
sync_direction='two_way', writable calendar) marks its rows dirty and pushes them to the provider
straight away. If a push can't run or fails the change stays queued (dirty=1) and the background
sync retries it.

Register with:
    from blueprints.events import events_bp
    app.register_blueprint(events_bp)
"""

import json
import logging
import threading
import uuid
from datetime import date, datetime, timedelta

from flask import Blueprint, request, jsonify
from api_utils import json_object
from changes import publish
from db import get_db
from recurrence import (
    RuleError, build_rule, parse_rule, end_before, occurrences, key_of, key_date, times_for, today_in, zone,
)
from sync_engine import run_sync, writable_calendar, new_remote_event_id, skip_occurrence, WRITABLE_ROLES

logger = logging.getLogger(__name__)
events_bp = Blueprint("events", __name__)

# A repeating event is stored as one ordinary event per occurrence, made ahead of time up to this far from
# today (or from its start, if that is later). extend_all_series() keeps adding as time passes.
SERIES_HORIZON_DAYS = 180
# Most occurrences made in one go (a daily event that never ends would otherwise be hundreds of rows)
SERIES_MAX_NEW = 400


def _calendar_ids_of(row):
    if row["group_calendar_ids"]:
        return [int(i) for i in row["group_calendar_ids"].split(",")]
    return [row["synced_calendar_id"]] if row["synced_calendar_id"] is not None else []


def _row_to_event(row):
    colors = list(dict.fromkeys(row["profile_colors"].split(","))) if row["profile_colors"] else []
    synced = row["account_id"] is not None
    # Made here on a pull-only account and held back until two-way sync is switched on
    held = synced and _is_held(row) and row["sync_direction"] != "two_way"
    # Pull-only accounts are read-only, except for the events that are held back
    editable = (not synced) or (
        row["access_role"] in (None, *WRITABLE_ROLES)
        and (row["sync_direction"] == "two_way" or held)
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
        "color": colors[0] if colors else row["display_color"],
        # Every profile the event is for, in order, so the frontend can split the color between them. Empty when
        # it isn't for any profile (then `color` is the calendar's own color, or none).
        "colors": colors,
        "profile_id": row["profile_id"],
        # Who the event was made for, as picked in the event form. Empty for events pulled from a calendar
        # (those get their profile from the calendar, see profile_id)
        "profile_ids": [int(i) for i in row["local_profile_ids"].split(",")] if row["local_profile_ids"] else [],
        "source": row["source"],
        # Which synced calendar (synced_calendars.id) the event lives on; null for local events.
        "synced_calendar_id": row["synced_calendar_id"],
        # Every synced calendar this event is on (its whole group), for editing which calendars it is on
        "group_id": row["group_id"],
        "calendar_ids": _calendar_ids_of(row),
        "editable": editable,
        "sync_pending": bool(row["dirty"]),
        "sync_held": held,
        "sync_error": row["sync_error"],
        # Set on every occurrence of a repeating event; `recurrence` is the rule it repeats by
        "series_id": row["series_id"],
        "recurrence": _recurrence_of(row),
        # Shown in the header's countdown until the event ends. Kept here only; it is never sent to a provider.
        "countdown": bool(row["countdown"]),
        # Minutes before the start that the reminder goes off (shown here, and sent to the event's calendars);
        # null for none
        "reminder_minutes": row["reminder_minutes"],
    }


EVENT_SELECT = """
    SELECT e.*, p.id AS profile_id,
           -- calendar's profile first, then a local event's first profile, then the event's own color (NULL = none)
           COALESCE(p.color, (SELECT p3.color FROM event_profiles ep3 JOIN profiles p3 ON p3.id = ep3.profile_id
                              WHERE ep3.event_id = e.id ORDER BY ep3.position LIMIT 1), e.color) AS display_color,
           (SELECT group_concat(profile_id) FROM
              (SELECT profile_id FROM event_profiles WHERE event_id = e.id ORDER BY position)) AS local_profile_ids,
           -- the colors of every profile the event is for: the profiles it was made for, or if it wasn't
           -- made for any (pulled from a calendar) those of its calendars' profiles, one copy per calendar
           COALESCE(
             (SELECT group_concat(lc) FROM
                (SELECT p5.color AS lc FROM event_profiles ep5 JOIN profiles p5 ON p5.id = ep5.profile_id
                  WHERE ep5.event_id = e.id ORDER BY ep5.position)),
             (SELECT group_concat(gc) FROM
                (SELECT p4.color AS gc FROM events e4
                   JOIN synced_calendars sc4 ON sc4.id = e4.synced_calendar_id
                   JOIN profile_calendars pc4 ON pc4.synced_calendar_id = sc4.id
                   JOIN profiles p4 ON p4.id = pc4.profile_id
                  WHERE e4.group_id = e.group_id AND e4.deleted = 0 AND sc4.sync_enabled = 1 ORDER BY e4.id))
           ) AS profile_colors,
           s.rule AS series_rule, s.tz AS series_tz,
           sc.access_role, sc.sync_enabled AS calendar_enabled, a.sync_direction,
           -- only calendars that are switched on: copies on one that is off are kept, but not shown (see _paused)
           (SELECT group_concat(sc2.id) FROM events e2
              JOIN synced_calendars sc2 ON sc2.id = e2.synced_calendar_id
              WHERE e2.group_id = e.group_id AND e2.deleted = 0 AND sc2.sync_enabled = 1) AS group_calendar_ids
    FROM events e
    LEFT JOIN synced_calendars sc ON sc.id = e.synced_calendar_id
    LEFT JOIN calendar_accounts a ON a.id = e.account_id
    LEFT JOIN profile_calendars pc ON pc.synced_calendar_id = sc.id
    LEFT JOIN profiles p ON p.id = pc.profile_id
    LEFT JOIN event_series s ON s.id = e.series_id
"""


def _set_countdown(db, row_ids, on):
    """Turn the header countdown on or off for these rows (every copy of an event carries the same value)."""
    if row_ids:
        db.execute(f"UPDATE events SET countdown=? WHERE id IN ({','.join('?' * len(row_ids))})", (int(bool(on)), *row_ids))


# The longest reminder: 4 weeks, as Google allows
MAX_REMINDER_MINUTES = 40320


def _requested_reminder(data):
    """The reminder a request asks for: minutes before the start, or None to have none. Raises ValueError."""
    value = data.get("reminder_minutes")
    if value is None:
        return None
    if not isinstance(value, int) or isinstance(value, bool) or not 0 <= value <= MAX_REMINDER_MINUTES:
        raise ValueError(f"reminder_minutes must be a whole number of minutes from 0 to {MAX_REMINDER_MINUTES}")
    return value


def _set_reminder(db, row_ids, minutes):
    """Set or clear the reminder on these rows (every copy of an event carries the same value). A copy on a synced
    calendar is already marked dirty by its caller, so the push sends the change to the provider."""
    if row_ids:
        db.execute(f"UPDATE events SET reminder_minutes=? WHERE id IN ({','.join('?' * len(row_ids))})",
                   (minutes, *row_ids))


def _recurrence_of(row):
    if not row["series_id"] or not row["series_rule"]:
        return None
    return {**parse_rule(row["series_rule"]), "timezone": row["series_tz"]}


def _paused(row):
    """A copy on a calendar that is switched off. It stays in the database while the calendar is off, out of
    sight: it isn't listed, and isn't among the calendars an event is on. Edits and deletes of the event still
    reach it, queued until the calendar is switched back on."""
    return row["account_id"] is not None and not row["calendar_enabled"]


def _is_held(row):
    """A copy the provider has never seen: created here and still waiting for its first push."""
    return bool(row["dirty"]) and row["remote_etag"] is None and not row["deleted"]


def _get_event_row(db, event_id):
    return db.execute(EVENT_SELECT + " WHERE e.id=? AND e.deleted=0", (event_id,)).fetchone()


# ---------------------------------------------------------------------------
# Validation / helpers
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


def _requested_calendars(data):
    """The calendars (synced_calendars.id) a request asks for: a list, or None if it doesn't say.
    `synced_calendar_id` (one calendar) is still accepted."""
    if "synced_calendar_ids" in data:
        raw = data["synced_calendar_ids"]
    elif data.get("synced_calendar_id") is not None:
        raw = [data["synced_calendar_id"]]
    else:
        return None
    if not isinstance(raw, list) or not all(isinstance(i, int) and not isinstance(i, bool) for i in raw):
        raise ValueError("synced_calendar_ids must be a list of calendar ids")
    return list(dict.fromkeys(raw))


def _requested_profiles(data):
    """The profiles (profiles.id) a request says a local event is for: a list, or None if it doesn't say."""
    if "profile_ids" not in data:
        return None
    raw = data["profile_ids"]
    if not isinstance(raw, list) or not all(isinstance(i, int) and not isinstance(i, bool) for i in raw):
        raise ValueError("profile_ids must be a list of profile ids")
    return list(dict.fromkeys(raw))


def _check_profiles(db, ids):
    """An error message if any profile doesn't exist, else None."""
    for pid in ids or []:
        if db.execute("SELECT 1 FROM profiles WHERE id=?", (pid,)).fetchone() is None:
            return f"Unknown profile {pid}"
    return None


def _set_event_profiles(db, event_id, ids):
    """Replace who a local event is for. The order given is kept: the first profile sets the color."""
    db.execute("DELETE FROM event_profiles WHERE event_id=?", (event_id,))
    for position, pid in enumerate(ids):
        db.execute(
            "INSERT INTO event_profiles (event_id, profile_id, position) VALUES (?, ?, ?)",
            (event_id, pid, position),
        )


def _resolve_calendars(db, ids, paused_ok=False):
    """Checks that every calendar exists and can be written to. paused_ok also accepts one that is switched off
    (see writable_calendar). Returns ({id: row}, None) or (None, (message, http_status))."""
    found = {}
    for cid in ids:
        cal = db.execute(
            """SELECT sc.id, sc.calendar_id, sc.color, sc.summary, sc.account_id, a.provider
               FROM synced_calendars sc JOIN calendar_accounts a ON a.id = sc.account_id
               WHERE sc.id=?""",
            (cid,),
        ).fetchone()
        if not cal:
            return None, (f"Unknown calendar {cid}", 404)
        # queue_ok: a pull-only account accepts new events, held back until two-way sync is switched on
        ok, reason = writable_calendar(db, cal["account_id"], cal["calendar_id"], queue_ok=True, paused_ok=paused_ok)
        if not ok:
            return None, (f"{cal['summary'] or cal['calendar_id']}: {reason}", 403)
        found[cid] = cal
    return found, None


def _insert_synced(db, cal, group_id, fields, series=None):
    """New row for an event on `cal`. The remote id is chosen here (not by the provider) so a
    retried push can't create duplicates. `series` is (series_id, occurrence) for a repeating event."""
    title, description, start, end, all_day = fields
    series_id, occurrence = series or (None, None)
    return db.execute(
        """INSERT INTO events (title, description, start_time, end_time, all_day, color, source,
                               account_id, remote_calendar_id, remote_event_id, group_id, series_id, occurrence,
                               dirty)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)""",
        (title, description, start, end, all_day, cal["color"], cal["provider"],
         cal["account_id"], cal["calendar_id"], new_remote_event_id(), group_id, series_id, occurrence),
    ).lastrowid


def _insert_local(db, fields, color, series=None):
    """New local-only event row."""
    title, description, start, end, all_day = fields
    series_id, occurrence = series or (None, None)
    return db.execute(
        """INSERT INTO events (title, description, start_time, end_time, all_day, color, source,
                               series_id, occurrence)
           VALUES (?, ?, ?, ?, ?, ?, 'local', ?, ?)""",
        (title, description, start, end, all_day, color, series_id, occurrence),
    ).lastrowid


def _group_rows(db, row):
    """Every copy of this event (one row per calendar). An event not in a group is its own group."""
    if not row["group_id"]:
        return [row]
    return db.execute(EVENT_SELECT + " WHERE e.group_id=? AND e.deleted=0 ORDER BY e.id", (row["group_id"],)).fetchall()


class _Reject(Exception):
    """A request that can't be done. Carries the message and HTTP status for the response."""

    def __init__(self, message, status):
        super().__init__(message)
        self.message = message
        self.status = status


def _check_group_writable(db, rows):
    """Raises _Reject if any of these rows sits on a calendar that can't be changed."""
    for g in rows:
        if g["account_id"] is not None:
            ok, reason = writable_calendar(db, g["account_id"], g["remote_calendar_id"], queue_ok=_is_held(g),
                                           paused_ok=True)
            if not ok:
                raise _Reject(reason, 403)


def _auto_sync_enabled(db):
    """The Settings auto-sync toggle. Defaults to on when the row is missing, like /api/settings/auto-sync."""
    row = db.execute("SELECT value FROM app_settings WHERE key='auto_sync_enabled'").fetchone()
    return row["value"] == "1" if row else True


def _remove_copy(db, g):
    """Delete one copy of an event. A copy the provider never saw (held back on a pull-only account)
    is just dropped. Any other is tombstoned so the push deletes it at the provider.
    Returns True when it was tombstoned."""
    if _is_held(g) and g["sync_direction"] != "two_way":
        db.execute("DELETE FROM events WHERE id=?", (g["id"],))
        return False
    db.execute("UPDATE events SET deleted=1, dirty=1, sync_error=NULL, updated_at=datetime('now') WHERE id=?", (g["id"],))
    return True


def _push_now(db, account_ids, event_ids):
    """Push these accounts' queued changes now and report how it went for `event_ids`.
    Statuses: 'synced', 'pending' (queued; will retry), 'failed' (queued, with an error),
    'held' (on a pull-only account: kept on this device until two-way sync is switched on).
    Pull-only accounts are never pushed to. With auto-sync off nothing is sent: changes stay
    queued (dirty=1) until a manual Sync."""
    db.commit()
    conflicts = []
    if _auto_sync_enabled(db):
        for account_id in sorted(set(account_ids)):
            direction = db.execute("SELECT sync_direction FROM calendar_accounts WHERE id=?", (account_id,)).fetchone()
            if direction and direction["sync_direction"] == "two_way":
                result = run_sync(account_id=account_id, push_only=True, wait=True)
                conflicts += result.get("conflicts", [])
    if not event_ids:
        return {"status": "synced", "conflicts": conflicts}
    marks = ",".join("?" * len(event_ids))
    waiting = db.execute(
        f"""SELECT e.dirty, e.sync_error, sc.summary, a.sync_direction FROM events e
            JOIN calendar_accounts a ON a.id = e.account_id
            LEFT JOIN synced_calendars sc ON sc.id = e.synced_calendar_id
            WHERE e.id IN ({marks}) AND e.dirty = 1""",
        event_ids,
    ).fetchall()
    if not waiting:
        return {"status": "synced", "conflicts": conflicts}
    live = [r for r in waiting if r["sync_direction"] == "two_way"]
    if not live:
        return {"status": "held", "error": None,
                "reason": "Kept on this device until two-way sync is switched on for the account"}
    errors = [f"{r['summary'] or 'calendar'}: {r['sync_error']}" for r in live if r["sync_error"]]
    if errors:
        return {"status": "failed", "error": "; ".join(errors)}
    return {"status": "pending", "error": None}


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------

# Which rows are shown: not waiting to be deleted, not on a calendar that is switched off, and one row (the first
# copy) for an event that is on several calendars
_LISTED = """ WHERE e.deleted = 0 AND (e.account_id IS NULL OR sc.sync_enabled = 1)
              AND (e.group_id IS NULL OR e.id =
              (SELECT MIN(e6.id) FROM events e6
                 LEFT JOIN synced_calendars sc6 ON sc6.id = e6.synced_calendar_id
               WHERE e6.group_id = e.group_id AND e6.deleted = 0 AND (e6.account_id IS NULL OR sc6.sync_enabled = 1)))"""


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

    # Hide events waiting for their delete to be pushed. An event on several calendars has one row per
    # calendar: list it once (its first copy), its `colors` cover all of them.
    query = EVENT_SELECT + _LISTED
    params = []
    if start and end:
        # start_utc / end_utc are the stored times in UTC (db.py _v4_utc_times): comparing the raw strings
        # breaks for mixed formats ("-06:00" offsets, "Z", plain dates)
        query += " AND e.start_utc < datetime(?) AND e.end_utc > datetime(?)"
        params = [end, start]
    query += " ORDER BY e.start_utc ASC"

    db = get_db()
    rows = db.execute(query, params).fetchall()
    db.close()

    return jsonify([_row_to_event(r) for r in rows])


@events_bp.route("/api/events/countdowns")
def list_countdowns():
    """GET /api/events/countdowns: the events that show a countdown in the header and haven't ended yet,
    soonest first. The page works out exactly when each one ends in its own time zone, so this errs on the
    side of keeping an event a day too long. A repeating event is cut to its first few occurrences; the page
    shows only the next one."""
    db = get_db()
    rows = db.execute(
        EVENT_SELECT + _LISTED
        + " AND e.countdown = 1 AND e.end_utc > datetime('now', '-1 day')"
        + " ORDER BY e.start_utc ASC, e.id LIMIT 500"
    ).fetchall()
    db.close()
    per_series, events = {}, []
    for row in rows:
        if row["series_id"]:
            per_series[row["series_id"]] = per_series.get(row["series_id"], 0) + 1
            if per_series[row["series_id"]] > 3:
                continue
        events.append(_row_to_event(row))
    return jsonify(events)


@events_bp.route("/api/events/reminders")
def list_reminders():
    """GET /api/events/reminders: events with a reminder that goes off within the next day, or went off recently
    and whose event hasn't ended, soonest first. The page works out exactly when each one is due (all-day events
    start at local midnight), so this errs on the side of a day either way."""
    db = get_db()
    rows = db.execute(
        EVENT_SELECT + _LISTED
        + " AND e.reminder_minutes IS NOT NULL AND e.end_utc > datetime('now', '-1 day')"
        + " AND datetime(e.start_utc, '-' || e.reminder_minutes || ' minutes') < datetime('now', '+2 days')"
        + " ORDER BY e.start_utc ASC, e.id LIMIT 500"
    ).fetchall()
    db.close()
    return jsonify([_row_to_event(r) for r in rows])


@events_bp.route("/api/events", methods=["POST"])
def create_event():
    """
    Create an event.

    Without calendars it is a local-only event. With `synced_calendar_ids` (ids from
    GET /api/calendar-accounts -> calendars[].id) one copy is created on each calendar and
    sent to its provider. Every calendar is checked first: if one can't be written to, nothing is created.

    `profile_ids` says who the event is for (kept on every copy). Their colors are used, live: one profile
    gives its color, several split it. That is how a family profile can send an event to its members'
    calendars and still show in the family's color. With no profile and no color a local event has none, and
    the frontend draws it as an outline.

    `recurrence` makes it repeat: {freq: daily|weekly|monthly|yearly, interval?, weekdays?: ["MO", ...],
    ends?: {type: never} | {type: on, date} | {type: after, count}, timezone: "Europe/Paris"}. Each
    occurrence is then an ordinary event (see _materialize), and the response is the first one.

    `countdown: true` shows the event in the header's countdown until it ends (see list_countdowns). For a
    repeating event the countdown is for whichever occurrence is next.

    `reminder_minutes` sets a reminder that long before the start (see list_reminders). Copies on synced calendars
    get it as a popup reminder at the provider. Every occurrence of a repeating event has it.

    Body: {title, start, end, description?, all_day?, color?, synced_calendar_ids?, profile_ids?, recurrence?,
    countdown?, reminder_minutes?}
    """
    data = json_object()

    required = ("title", "start", "end")
    if not all(k in data for k in required) or not str(data["title"]).strip():
        return jsonify({"error": f"Missing required fields: {required}"}), 400
    try:
        ids = _requested_calendars(data) or []
        profiles = _requested_profiles(data) or []
        reminder = _requested_reminder(data)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    db = get_db()
    try:
        if ids and not _auto_sync_enabled(db):
            return jsonify({"error": "Auto-sync is off, so new events can't be put on a synced calendar. "
                                     "Turn it on in Settings, or save this one without a calendar."}), 409
        cals, error = _resolve_calendars(db, ids)
        if error:
            return jsonify({"error": error[0]}), error[1]
        if message := _check_profiles(db, profiles):
            return jsonify({"error": message}), 400

        all_day = bool(data.get("all_day", False))
        try:
            start, end = _normalize_times(data["start"], data["end"], all_day, needs_offset=bool(ids))
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400

        fields = (data["title"], data.get("description"), start, end, int(all_day))
        if data.get("recurrence"):
            return _create_series(db, data, ids, cals, profiles, fields, reminder)
        countdown = bool(data.get("countdown"))
        if not ids:
            new_id = _insert_local(db, fields, data.get("color"))
            _set_event_profiles(db, new_id, profiles)
            _set_countdown(db, [new_id], countdown)
            _set_reminder(db, [new_id], reminder)
            db.commit()
            body = _row_to_event(_get_event_row(db, new_id))
            return jsonify(body), 201

        group_id = uuid.uuid4().hex
        new_ids = [_insert_synced(db, cals[cid], group_id, fields) for cid in ids]
        for new_id in new_ids:
            _set_event_profiles(db, new_id, profiles)
        _set_countdown(db, new_ids, countdown)
        _set_reminder(db, new_ids, reminder)
        sync = _push_now(db, [c["account_id"] for c in cals.values()], new_ids)
        db.commit()
        body = _row_to_event(_get_event_row(db, new_ids[0]))
        body["sync"] = sync
        return jsonify(body), 201
    finally:
        db.close()


# ---------------------------------------------------------------------------
# Repeating events
# ---------------------------------------------------------------------------

def _push_in_background(db, account_ids):
    """Start sending queued changes without making the request wait: a repeating event can queue hundreds.
    Does nothing while auto-sync is off, and pull-only accounts are never pushed to."""
    if not _auto_sync_enabled(db):
        return
    two_way = [
        a for a in sorted(set(account_ids))
        if (acc := db.execute("SELECT sync_direction FROM calendar_accounts WHERE id=?", (a,)).fetchone())
        and acc["sync_direction"] == "two_way"
    ]
    if two_way:
        threading.Thread(target=_background_push, args=(two_way,), daemon=True).start()


def _background_push(account_ids):
    for account_id in account_ids:
        try:
            run_sync(account_id=account_id, push_only=True, wait=True)
        except Exception:
            logger.exception("Background push for account %s failed", account_id)


def _series_calendar_ids(db, series_id):
    return [r[0] for r in db.execute(
        "SELECT synced_calendar_id FROM event_series_calendars WHERE series_id=? ORDER BY position", (series_id,))]


def _series_profile_ids(db, series_id):
    return [r[0] for r in db.execute(
        "SELECT profile_id FROM event_series_profiles WHERE series_id=? ORDER BY position", (series_id,))]


def _set_series_calendars(db, series_id, calendar_ids):
    """The calendars a series puts its occurrences on. A calendar that is switched off stays on the series even
    when it isn't listed (the event form doesn't show it), as its copies of the event do (see _apply_update)."""
    paused = [r[0] for r in db.execute(
        """SELECT esc.synced_calendar_id FROM event_series_calendars esc
             JOIN synced_calendars sc ON sc.id = esc.synced_calendar_id
            WHERE esc.series_id=? AND sc.sync_enabled=0 ORDER BY esc.position""", (series_id,))]
    ids = list(dict.fromkeys([*calendar_ids, *paused]))
    db.execute("DELETE FROM event_series_calendars WHERE series_id=?", (series_id,))
    db.executemany(
        "INSERT INTO event_series_calendars (series_id, synced_calendar_id, position) VALUES (?, ?, ?)",
        [(series_id, cid, position) for position, cid in enumerate(ids)],
    )
    db.execute("UPDATE event_series SET uses_calendars=? WHERE id=?", (int(bool(ids)), series_id))


def _set_series_profiles(db, series_id, profile_ids):
    db.execute("DELETE FROM event_series_profiles WHERE series_id=?", (series_id,))
    db.executemany(
        "INSERT INTO event_series_profiles (series_id, profile_id, position) VALUES (?, ?, ?)",
        [(series_id, pid, position) for position, pid in enumerate(dict.fromkeys(profile_ids))],
    )


def _series_calendars(db, series):
    """The calendars a series puts its occurrences on, leaving out any that can't take them any more. One that is
    switched off still gets its copies (kept hidden, sent once it is switched back on), so the series stays
    whole on it; one that is gone from its provider doesn't."""
    found = {}
    for cid in _series_calendar_ids(db, series["id"]):
        missing = db.execute("SELECT remote_missing FROM synced_calendars WHERE id=?", (cid,)).fetchone()
        if missing and missing[0]:
            continue
        cal, error = _resolve_calendars(db, [cid], paused_ok=True)
        if error:
            logger.warning("Series %s: skipping calendar %s (%s)", series["id"], cid, error[0])
            continue
        found.update(cal)
    return found


def _materialize(db, series, cals=None):
    """Makes the occurrences of a series that don't exist yet, up to the horizon, as ordinary events: one row
    per calendar (all copies of one occurrence share a group_id) or one local row. Occurrences deleted one at a
    time are not brought back. Returns (a list of row-id lists, one per new occurrence, the accounts touched).
    `cals` are the calendars to use ({} for a local series); by default they come from the series itself."""
    tz = zone(series["tz"])
    all_day = bool(series["all_day"])
    first = date.fromisoformat(series["first_start"]) if all_day else datetime.fromisoformat(series["first_start"])
    start_day = first if all_day else first.date()
    limit = max(today_in(tz), start_day) + timedelta(days=SERIES_HORIZON_DAYS)

    wants_calendars = bool(series["uses_calendars"])
    if cals is None:
        cals = _series_calendars(db, series) if wants_calendars else {}
    if wants_calendars and not cals:
        return [], set()  # every calendar is gone: don't quietly turn the series into local events
    have = {r[0] for r in db.execute("SELECT DISTINCT occurrence FROM events WHERE series_id=?", (series["id"],))}
    skipped = set(json.loads(series["skipped"]))
    profiles = _series_profile_ids(db, series["id"])  # a profile deleted since is gone from these by itself

    created = []
    for occ in occurrences(series["rule"], first, all_day, limit):
        key = key_of(occ)
        if key in have or key in skipped:
            continue
        if len(created) >= SERIES_MAX_NEW:
            break
        start, end = times_for(occ, all_day, series["duration"], tz)
        fields = (series["title"], series["description"], start, end, int(all_day))
        tag = (series["id"], key)
        if cals:
            group_id = uuid.uuid4().hex
            row_ids = [_insert_synced(db, cal, group_id, fields, tag) for cal in cals.values()]
        else:
            row_ids = [_insert_local(db, fields, series["color"], tag)]
        for row_id in row_ids:
            _set_event_profiles(db, row_id, profiles)
        _set_countdown(db, row_ids, series["countdown"])
        _set_reminder(db, row_ids, series["reminder_minutes"])
        created.append(row_ids)
    return created, {c["account_id"] for c in cals.values()}


def _create_series(db, data, ids, cals, profiles, fields, reminder=None):
    """POST /api/events with a `recurrence`: stores the rule and makes the first occurrences."""
    title, description, start, end, all_day = fields
    spec = data["recurrence"]
    try:
        tz = zone(spec.get("timezone") if isinstance(spec, dict) else None)
        if all_day:
            first = date.fromisoformat(start)
            duration = (date.fromisoformat(end) - first).days
            first_text, first_day = first.isoformat(), first
        else:
            s, e = datetime.fromisoformat(start.replace("Z", "+00:00")), datetime.fromisoformat(end.replace("Z", "+00:00"))
            if s.tzinfo:  # the rule works in local wall time, so 9am stays 9am when the clocks change
                s, e = s.astimezone(tz), e.astimezone(tz)
            duration = max(1, int((e - s).total_seconds() // 60))
            first_text, first_day = s.replace(tzinfo=None).isoformat(timespec="seconds"), s.date()
        rule, _ = build_rule(spec, first_day)
    except RuleError as exc:
        return jsonify({"error": str(exc)}), 400

    series_id = uuid.uuid4().hex
    db.execute(
        """INSERT INTO event_series (id, rule, tz, all_day, first_start, duration, title, description, color,
                                     countdown, reminder_minutes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (series_id, rule, spec["timezone"], all_day, first_text, duration, title, description,
         data.get("color"), int(bool(data.get("countdown"))), reminder),
    )
    _set_series_calendars(db, series_id, ids)
    _set_series_profiles(db, series_id, profiles)
    series = db.execute("SELECT * FROM event_series WHERE id=?", (series_id,)).fetchone()
    created, accounts = _materialize(db, series, cals if ids else {})
    if not created:
        db.rollback()
        return jsonify({"error": "That repeat doesn't include any dates"}), 400

    status = _push_now(db, [], created[0])  # only reports where the first occurrence stands; nothing is sent here
    db.commit()
    _push_in_background(db, accounts)
    body = _row_to_event(_get_event_row(db, created[0][0]))
    body["sync"] = status
    body["occurrences"] = len(created)
    return jsonify(body), 201


def extend_all_series():
    """Keeps every repeating event made ahead up to its horizon as time passes. Meant to run now and then
    (see app.py); it also works with auto-sync off, since the new occurrences are queued like any other."""
    db = get_db()
    try:
        accounts, total = set(), 0
        for series in db.execute("SELECT * FROM event_series").fetchall():
            try:
                created, touched = _materialize(db, series)
                db.commit()  # one series at a time, so a failure undoes only that series' half-made occurrences
            except Exception:
                db.rollback()
                logger.exception("Could not extend series %s", series["id"])
                continue
            total += len(created)
            accounts |= touched
        if total:
            logger.info("Extended repeating events by %d occurrences", total)
            publish("events")
            _push_in_background(db, accounts)
        return total
    finally:
        db.close()


def _delete_rows(db, rows, batch):
    """Removes these event rows: local ones outright, synced ones by tombstone (or at once if they never left)."""
    for g in rows:
        if g["account_id"] is None:
            db.execute("DELETE FROM events WHERE id=?", (g["id"],))
        else:
            if _remove_copy(db, g):
                batch["touched"].append(g["id"])
            batch["accounts"].add(g["account_id"])


def _delete_from_series(db, row, scope, batch):
    """Delete this occurrence and every later one ('following'), or the whole series ('all')."""
    rows = db.execute(EVENT_SELECT + " WHERE e.series_id=? AND e.deleted=0 ORDER BY e.id", (row["series_id"],)).fetchall()
    if scope == "following":
        rows = [r for r in rows if r["occurrence"] >= row["occurrence"]]
    _check_group_writable(db, rows)  # all or nothing
    _delete_rows(db, rows, batch)
    series = db.execute("SELECT rule FROM event_series WHERE id=?", (row["series_id"],)).fetchone()
    if not series:
        return
    if scope == "all" or not db.execute(
        "SELECT 1 FROM events WHERE series_id=? AND deleted=0 LIMIT 1", (row["series_id"],)
    ).fetchone():
        db.execute("DELETE FROM event_series WHERE id=?", (row["series_id"],))
    else:  # the earlier occurrences stay, and the rule stops before this one
        db.execute("UPDATE event_series SET rule=? WHERE id=?",
                   (end_before(series["rule"], key_date(row["occurrence"])), row["series_id"]))


def _finish(db, batch, background):
    """Sends what the request queued (or, for a big change, starts sending it) and says where it stands."""
    if background:
        status = _push_now(db, [], batch["touched"][:50])
        db.commit()
        _push_in_background(db, batch["accounts"])
        return status
    status = _push_now(db, batch["accounts"], batch["touched"])
    db.commit()
    return status


# ---------------------------------------------------------------------------
# Edit and delete
# ---------------------------------------------------------------------------

def _apply_update(db, event_id, data, batch):
    """Changes one event (every copy of it) as PUT describes. Queues what needs sending in `batch` and
    returns the id of the row to show. Raises _Reject; nothing is committed here."""
    row = _get_event_row(db, event_id)
    if not row:
        raise _Reject("Event not found", 404)

    group = _group_rows(db, row)
    _check_group_writable(db, group)
    # Copies on calendars that are switched off take the same changes, but they aren't among the calendars the
    # request chooses from, so leaving one out of synced_calendar_ids doesn't take the event off that calendar
    paused = [g for g in group if _paused(g)]
    active = [g for g in group if not _paused(g)]

    is_local = row["account_id"] is None
    current = [g["synced_calendar_id"] for g in active] if not is_local else []
    try:
        wanted = _requested_calendars(data)
        profiles = _requested_profiles(data)
        reminder = _requested_reminder(data) if "reminder_minutes" in data else row["reminder_minutes"]
    except ValueError as exc:
        raise _Reject(str(exc), 400)
    keep = current if wanted is None else wanted
    if message := _check_profiles(db, profiles):
        raise _Reject(message, 400)

    if is_local and keep and not _auto_sync_enabled(db):
        raise _Reject("Auto-sync is off, so local events can't be put on a synced calendar", 409)

    added, error = _resolve_calendars(db, [i for i in keep if i not in current])
    if error:
        raise _Reject(error[0], error[1])

    title = data.get("title", row["title"])
    if not str(title).strip():
        raise _Reject("title can't be empty", 400)
    all_day = bool(data["all_day"]) if "all_day" in data else bool(row["all_day"])
    try:
        start, end = _normalize_times(
            data.get("start", row["start_time"]), data.get("end", row["end_time"]),
            all_day, needs_offset=bool(keep))
    except ValueError as exc:
        raise _Reject(str(exc), 400)
    description = data["description"] if "description" in data else row["description"]
    fields = (title, description, start, end, int(all_day))
    series = (row["series_id"], row["occurrence"]) if row["series_id"] else None
    countdown = bool(data["countdown"]) if "countdown" in data else bool(row["countdown"])

    if is_local and not keep:  # stays a local event
        db.execute(
            """UPDATE events SET title=?, description=?, start_time=?, end_time=?, all_day=?, color=?,
                      updated_at=datetime('now') WHERE id=?""",
            (*fields, data.get("color", row["color"]), event_id),
        )
        if profiles is not None:
            _set_event_profiles(db, event_id, profiles)
        _set_countdown(db, [event_id], countdown)
        _set_reminder(db, [event_id], reminder)
        return event_id

    # Taken off every calendar: the event stays as a local one (still part of its series), and the synced copies
    # are deleted. Not when every copy is on a calendar that is switched off and the request didn't choose
    # calendars (an edit of a whole series reaches those): then the copies just take the changes, below.
    if not is_local and not keep and (active or wanted is not None):
        new_id = _insert_local(db, fields, data.get("color"), series)
        _set_event_profiles(db, new_id, profiles or [])
        _set_countdown(db, [new_id], countdown)
        _set_reminder(db, [new_id], reminder)
        _delete_rows(db, group, batch)
        return new_id

    group_id = row["group_id"] or uuid.uuid4().hex
    touched, accounts, kept_rows, to_add = [], set(), [], []
    if is_local:
        # The local event becomes its first calendar's copy; the others are new rows
        first = added[keep[0]]
        db.execute(
            """UPDATE events SET title=?, description=?, start_time=?, end_time=?, all_day=?, color=?,
                      source=?, account_id=?, remote_calendar_id=?, remote_event_id=?, remote_etag=NULL,
                      group_id=?, dirty=1, sync_error=NULL, updated_at=datetime('now') WHERE id=?""",
            (*fields, first["color"], first["provider"], first["account_id"], first["calendar_id"],
             new_remote_event_id(), group_id, event_id),
        )
        touched.append(event_id)
        accounts.add(first["account_id"])
        kept_rows.append(event_id)
        to_add = keep[1:]
    else:
        for g in active:
            if g["synced_calendar_id"] in keep:
                db.execute(
                    """UPDATE events SET title=?, description=?, start_time=?, end_time=?, all_day=?,
                              group_id=?, dirty=1, sync_error=NULL, updated_at=datetime('now') WHERE id=?""",
                    (*fields, group_id, g["id"]),
                )
                kept_rows.append(g["id"])
            else:  # taken off this calendar: dropped if it never left here, else tombstoned for the push
                if not _remove_copy(db, g):
                    accounts.add(g["account_id"])
                    continue
            touched.append(g["id"])
            accounts.add(g["account_id"])
        to_add = [i for i in keep if i not in current]
        for g in paused:  # queued: pushed once its calendar is switched back on
            db.execute(
                """UPDATE events SET title=?, description=?, start_time=?, end_time=?, all_day=?,
                          group_id=?, dirty=1, sync_error=NULL, updated_at=datetime('now') WHERE id=?""",
                (*fields, group_id, g["id"]),
            )

    for cid in to_add:
        new_id = _insert_synced(db, added[cid], group_id, fields, series)
        touched.append(new_id)
        kept_rows.append(new_id)
        accounts.add(added[cid]["account_id"])

    if profiles is None:  # not said: the new copies are for whoever the event was for
        profiles = [r[0] for r in db.execute(
            "SELECT profile_id FROM event_profiles WHERE event_id=? ORDER BY position", (event_id,))]
    paused_ids = [g["id"] for g in paused]
    for row_id in kept_rows + paused_ids:
        _set_event_profiles(db, row_id, profiles)
    _set_countdown(db, kept_rows + paused_ids, countdown)
    _set_reminder(db, kept_rows + paused_ids, reminder)

    batch["touched"] += touched
    batch["accounts"] |= accounts
    if event_id in kept_rows or not kept_rows:  # not kept_rows: every copy is paused, event_id is one of them
        return event_id
    return kept_rows[0]


def _update_series(db, event_id, data, batch):
    """PUT with scope 'all' on a repeating event: title, description, time of day, length, calendars and who it
    is for change on every occurrence. Each occurrence keeps its own date. Returns the row to show."""
    row = _get_event_row(db, event_id)
    if not row:
        raise _Reject("Event not found", 404)
    series = db.execute("SELECT * FROM event_series WHERE id=?", (row["series_id"],)).fetchone() if row["series_id"] else None
    if not series:
        raise _Reject("This event doesn't repeat", 400)
    all_day = bool(series["all_day"])
    if "all_day" in data and bool(data["all_day"]) != all_day:
        raise _Reject("An all-day setting can't be changed for every occurrence at once. Change it on one event.", 400)
    tz = zone(series["tz"])

    title = data.get("title", series["title"])
    description = data["description"] if "description" in data else series["description"]
    duration, first_start = series["duration"], series["first_start"]
    if "start" in data and "end" in data:
        try:
            start, end = _normalize_times(data["start"], data["end"], all_day, needs_offset=False)
        except ValueError as exc:
            raise _Reject(str(exc), 400)
        if all_day:
            duration = (date.fromisoformat(end) - date.fromisoformat(start)).days
        else:
            s, e = datetime.fromisoformat(start.replace("Z", "+00:00")), datetime.fromisoformat(end.replace("Z", "+00:00"))
            if s.tzinfo:
                s, e = s.astimezone(tz), e.astimezone(tz)
            duration = max(1, int((e - s).total_seconds() // 60))
            first_day = datetime.fromisoformat(first_start).date()
            first_start = datetime.combine(first_day, s.time()).isoformat(timespec="seconds")
    try:
        wanted = _requested_calendars(data)
        profiles = _requested_profiles(data)
        reminder = _requested_reminder(data) if "reminder_minutes" in data else series["reminder_minutes"]
    except ValueError as exc:
        raise _Reject(str(exc), 400)

    tod = None if all_day else datetime.fromisoformat(first_start).time()
    members = db.execute(
        "SELECT id, group_id, occurrence FROM events WHERE series_id=? AND deleted=0 ORDER BY occurrence, id",
        (series["id"],),
    ).fetchall()
    seen, shown = set(), event_id
    for member in members:  # one pass per occurrence, through its first copy
        group_key = member["group_id"] or f"row{member['id']}"
        if group_key in seen:
            continue
        seen.add(group_key)
        day = key_date(member["occurrence"])
        start, end = times_for(day if all_day else datetime.combine(day, tod), all_day, duration, tz)
        changes = {"title": title, "description": description, "all_day": all_day, "start": start, "end": end}
        if wanted is not None:
            changes["synced_calendar_ids"] = wanted
        if profiles is not None:
            changes["profile_ids"] = profiles
        if "countdown" in data:
            changes["countdown"] = bool(data["countdown"])
        if "reminder_minutes" in data:
            changes["reminder_minutes"] = reminder
        result = _apply_update(db, member["id"], changes, batch)
        same_event = member["group_id"] == row["group_id"] if row["group_id"] else member["id"] == event_id
        if same_event:
            shown = result

    db.execute(
        "UPDATE event_series SET title=?, description=?, first_start=?, duration=? WHERE id=?",
        (title, description, first_start, duration, series["id"]),
    )
    if wanted is not None:
        _set_series_calendars(db, series["id"], wanted)
    if profiles is not None:
        _set_series_profiles(db, series["id"], profiles)
    if "countdown" in data:
        db.execute("UPDATE event_series SET countdown=? WHERE id=?", (int(bool(data["countdown"])), series["id"]))
    if "reminder_minutes" in data:
        db.execute("UPDATE event_series SET reminder_minutes=? WHERE id=?", (reminder, series["id"]))
    return shown


@events_bp.route("/api/events/<int:event_id>", methods=["PUT", "PATCH"])
def update_event(event_id):
    """
    Edit an event. Send only what to change: title, description, start, end, all_day (and color for
    local events). The change applies to every copy of the event.

    `synced_calendar_ids` is the full list of calendars the event should be on afterwards:
    calendars added to the list get a copy, calendars left out lose theirs (deleted at the provider
    too). An empty list on a synced event takes it off every calendar but keeps it as a local event:
    a new local event (with a new id, returned in the response) replaces the synced copies. Use DELETE
    to remove an event entirely.

    `profile_ids` says who the event is for (see POST) and is stored on every copy. Left out, the event
    keeps who it was for.

    `countdown` turns the header countdown on or off for the event.

    `reminder_minutes` sets the reminder (minutes before the start), or null takes it off. Left out, it stays.

    `scope` matters for an event that repeats: "this" (the default) changes just this occurrence, "all"
    changes every occurrence's title, description, time of day, length, calendars, profiles, countdown and
    reminder. Each occurrence keeps its own date, and one that was edited on its own is changed back to match.
    """
    data = json_object()
    scope = data.pop("scope", "this")
    if scope not in ("this", "all"):
        return jsonify({"error": "scope must be 'this' or 'all'"}), 400
    db = get_db()
    try:
        batch = {"touched": [], "accounts": set()}
        try:
            shown = _update_series(db, event_id, data, batch) if scope == "all" else _apply_update(db, event_id, data, batch)
        except _Reject as exc:
            db.rollback()
            return jsonify({"error": exc.message}), exc.status
        sync = _finish(db, batch, background=scope == "all")
        body = _row_to_event(_get_event_row(db, shown))
        if batch["touched"] or batch["accounts"]:  # only events on a synced calendar have a sync status
            body["sync"] = sync
        return jsonify(body)
    finally:
        db.close()


@events_bp.route("/api/events/<int:event_id>", methods=["DELETE"])
def delete_event(event_id):
    """Delete an event outright: every copy of it, on every calendar (and at each provider).

    `?scope=` matters for an event that repeats: "this" (the default) deletes just this occurrence,
    "following" this one and every later one (the repeat then ends before it), "all" the whole series."""
    scope = request.args.get("scope", "this")
    if scope not in ("this", "following", "all"):
        return jsonify({"error": "scope must be 'this', 'following' or 'all'"}), 400
    db = get_db()
    try:
        row = _get_event_row(db, event_id)
        if not row:
            return jsonify({"ok": True})  # already gone

        batch = {"touched": [], "accounts": set()}
        try:
            if row["series_id"] and scope != "this":
                _delete_from_series(db, row, scope, batch)
            else:
                group = _group_rows(db, row)
                _check_group_writable(db, group)  # deleting a pull-only copy would just bring it back
                _delete_rows(db, group, batch)
                if row["series_id"]:
                    skip_occurrence(db, row["series_id"], row["occurrence"])
        except _Reject as exc:
            db.rollback()
            return jsonify({"error": exc.message}), exc.status
        sync = _finish(db, batch, background=bool(row["series_id"]) and scope != "this")
        return jsonify({"ok": True, "sync": sync})
    finally:
        db.close()
