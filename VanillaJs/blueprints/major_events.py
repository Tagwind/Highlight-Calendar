"""
Major events API: the dates the home screen counts down to.

  * Holidays (from holidays.py) the calendar starts with, worked out for each year by their rule.
  * Birthdays of every profile with a birth date, added by themselves. Name and date follow the profile.
  * Custom events the user adds: a name and a date, once or every year.

Removing a holiday or a birthday hides it, so it doesn't come back and can be restored later; removing a custom one
deletes it. Each event comes with `next`, the next day it falls on (today counts), worked out from the `today` the
screen asks with, so it matches the screen's own calendar day.

Register with:
    from blueprints.major_events import major_events_bp
    app.register_blueprint(major_events_bp)
"""

from datetime import date

from flask import Blueprint, jsonify, request

from api_utils import json_object
from db import get_db
from holidays import HOLIDAYS, date_in, describe, next_yearly, same_day_in

major_events_bp = Blueprint("major_events", __name__)

MAX_NAME = 60
MAX_EMOJI = 16
BIRTHDAY_EMOJI = "🎂"
CUSTOM_EMOJI = "⭐"


def _error(message, status=400):
    return jsonify({"error": message}), status


def _parse_date(raw):
    if not isinstance(raw, str):
        return None
    try:
        return date.fromisoformat(raw)
    except ValueError:
        return None


def _add_birthdays(db):
    """A row for every profile that has a birth date and none yet; a hidden one stays hidden."""
    db.execute(
        """INSERT INTO major_events (kind, profile_id)
           SELECT 'birthday', id FROM profiles
           WHERE birth_date IS NOT NULL
             AND id NOT IN (SELECT profile_id FROM major_events WHERE profile_id IS NOT NULL)"""
    )


def _event(row, today):
    """The JSON for one row, or None when there is nothing to show (an unknown holiday, a profile without a birth
    date any more)."""
    base = {"id": row["id"], "kind": row["kind"], "hidden": bool(row["hidden"]), "profile_id": None, "rule": None,
            "turning": None}
    kind = row["kind"]
    if kind == "holiday":
        holiday = HOLIDAYS.get(row["holiday"])
        if holiday is None:
            return None
        name, emoji, rule = holiday
        nxt = next_yearly(today, lambda year: date_in(rule, year))
        return {**base, "name": name, "emoji": emoji, "date": None, "yearly": True, "rule": describe(rule),
                "next": nxt.isoformat()}
    if kind == "birthday":
        born = _parse_date(row["birth_date"])
        if born is None:
            return None
        nxt = next_yearly(today, lambda year: same_day_in(year, born.month, born.day))
        return {**base, "name": f"{row['profile_name']}'s birthday", "emoji": BIRTHDAY_EMOJI,
                "date": born.isoformat(), "yearly": True, "profile_id": row["profile_id"],
                "turning": nxt.year - born.year, "next": nxt.isoformat()}
    when = date.fromisoformat(row["date"])
    if row["yearly"]:
        nxt = next_yearly(today, lambda year: same_day_in(year, when.month, when.day))
    else:
        nxt = when if when >= today else None  # a one-off that has passed has no next
    return {**base, "name": row["name"], "emoji": row["emoji"] or CUSTOM_EMOJI, "date": when.isoformat(),
            "yearly": bool(row["yearly"]), "next": nxt.isoformat() if nxt else None}


def _rows(db, where="", params=()):
    return db.execute(
        f"""SELECT m.*, p.name AS profile_name, p.birth_date
            FROM major_events m LEFT JOIN profiles p ON p.id = m.profile_id {where}""",
        params,
    ).fetchall()


def _today():
    """The day the screen is on (?today=YYYY-MM-DD), or the server's own day."""
    return _parse_date(request.args.get("today")) or date.today()


@major_events_bp.route("/api/major-events")
def get_major_events():
    """Every major event, hidden ones too: soonest first, events with no next date (a one-off that has passed)
    after them."""
    today = _today()
    db = get_db()
    try:
        _add_birthdays(db)
        db.commit()
        events = [e for e in (_event(r, today) for r in _rows(db)) if e is not None]
        events.sort(key=lambda e: (e["next"] is None, e["next"] or "", e["name"].casefold()))
        return jsonify(events)
    finally:
        db.close()


@major_events_bp.route("/api/major-events", methods=["POST"])
def create_major_event():
    """A custom event: name, date (YYYY-MM-DD), yearly (comes back every year), and an optional emoji."""
    data = json_object()
    name = data.get("name")
    if not isinstance(name, str) or not name.strip():
        return _error("Enter a name for the event")
    name = name.strip()
    if len(name) > MAX_NAME:
        return _error(f"The name can be at most {MAX_NAME} characters")
    when = _parse_date(data.get("date"))
    if when is None:
        return _error("date must be YYYY-MM-DD")
    yearly = data.get("yearly", False)
    if not isinstance(yearly, bool):
        return _error("yearly must be true or false")
    emoji = data.get("emoji")
    if emoji is not None and (not isinstance(emoji, str) or len(emoji) > MAX_EMOJI):
        return _error("emoji must be a short piece of text")
    emoji = (emoji or "").strip() or None

    db = get_db()
    try:
        event_id = db.execute(
            "INSERT INTO major_events (kind, name, emoji, date, yearly) VALUES ('custom', ?, ?, ?, ?)",
            (name, emoji, when.isoformat(), int(yearly)),
        ).lastrowid
        db.commit()
        return jsonify(_event(_rows(db, "WHERE m.id=?", (event_id,))[0], _today())), 201
    finally:
        db.close()


@major_events_bp.route("/api/major-events/<int:event_id>", methods=["DELETE"])
def delete_major_event(event_id):
    """A custom event is deleted; a holiday or birthday is hidden, so it can be restored."""
    db = get_db()
    try:
        row = db.execute("SELECT kind FROM major_events WHERE id=?", (event_id,)).fetchone()
        if row is None:
            return _error("Event not found", 404)
        if row["kind"] == "custom":
            db.execute("DELETE FROM major_events WHERE id=?", (event_id,))
        else:
            db.execute("UPDATE major_events SET hidden=1 WHERE id=?", (event_id,))
        db.commit()
        return jsonify({"ok": True})
    finally:
        db.close()


@major_events_bp.route("/api/major-events/<int:event_id>/restore", methods=["POST"])
def restore_major_event(event_id):
    """Shows a hidden holiday or birthday again."""
    db = get_db()
    try:
        if db.execute("SELECT 1 FROM major_events WHERE id=?", (event_id,)).fetchone() is None:
            return _error("Event not found", 404)
        db.execute("UPDATE major_events SET hidden=0 WHERE id=?", (event_id,))
        db.commit()
        rows = _rows(db, "WHERE m.id=?", (event_id,))
        return jsonify(_event(rows[0], _today()))
    finally:
        db.close()
