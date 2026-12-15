"""
Task API: chores and routines for the profiles, and the stars they earn.

  * A routine falls in a morning / afternoon / evening bucket. A chore stands alone and has a start date and
    an optional start time.
  * A task is made for one or more profiles. Each profile completes it on its own, so one person finishing
    "Feed the dog" doesn't tick it off for someone else.
  * Completing a task awards its star value. Stars go into star_ledger (positive when earned), so the rewards
    screen can later spend them with negative rows and a profile's balance stays one SUM.
  * A task that repeats is due on every date its rule covers (recurrence.py, the same rules events use).
    A task that doesn't repeat is due from its start date and carries over each day until it is done.

Register with:
    from blueprints.tasks import tasks_bp
    app.register_blueprint(tasks_bp)
"""

import re
import sqlite3
from datetime import date

from flask import Blueprint, jsonify, request

from db import get_db
from recurrence import RuleError, build_rule, occurrences

tasks_bp = Blueprint("tasks", __name__)

KINDS = ("chore", "routine")
BUCKETS = ("morning", "afternoon", "evening")
TIME_OF_DAY = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
MAX_TITLE = 100
MAX_EMOJI = 16
MAX_STARS = 999


def _error(message, status=400):
    return jsonify({"error": message}), status


def _parse_day(raw, fallback=None):
    """A YYYY-MM-DD string as a date, or `fallback` when nothing was given. ValueError if it isn't a date."""
    if raw in (None, ""):
        return fallback
    if not isinstance(raw, str):
        raise ValueError
    return date.fromisoformat(raw)


def _is_due(task, day, completed_days):
    """Is this task due for a profile on `day`? completed_days: the days that profile has completed it."""
    start = date.fromisoformat(task["start_date"])
    if day < start:
        return False
    if not task["recurrence"]:
        # Once only: due until it's done. On the day it was done it still counts, so the day's total stays put.
        return not completed_days or day.isoformat() in completed_days
    for occurrence in occurrences(task["recurrence"], start, True, day):
        if occurrence == day:
            return True
    return False


def _sort_key(task):
    """Morning, afternoon, evening routines first, then the plain chores by start time (none last)."""
    if task["kind"] == "routine":
        return (0, BUCKETS.index(task["bucket"]), "", task["title"].lower())
    return (1, 0, task["start_time"] or "99:99", task["title"].lower())


# ---------------------------------------------------------------------------
# Today's board: one entry per profile
# ---------------------------------------------------------------------------

@tasks_bp.route("/api/tasks/today")
def tasks_today():
    """What each profile has to do on ?day=YYYY-MM-DD (the client's local today), what is left, and their stars."""
    try:
        day = _parse_day(request.args.get("day"), date.today())
    except ValueError:
        return _error("day must be YYYY-MM-DD")

    db = get_db()
    try:
        profiles = [r["id"] for r in db.execute("SELECT id FROM profiles ORDER BY id")]
        tasks = {r["id"]: dict(r) for r in db.execute("SELECT * FROM tasks")}

        # Who each task is for
        assigned = {}
        for r in db.execute("SELECT task_id, profile_id FROM task_profiles"):
            assigned.setdefault(r["profile_id"], []).append(r["task_id"])

        # Completions that matter: today's, plus every completion of a task that doesn't repeat
        once = [t["id"] for t in tasks.values() if not t["recurrence"]]
        marks = ",".join("?" * len(once))
        rows = db.execute(
            "SELECT task_id, profile_id, day FROM task_completions WHERE day = ?"
            + (f" OR task_id IN ({marks})" if once else ""),
            [day.isoformat(), *once],
        ).fetchall()
        done_days = {}  # (task, profile) -> days it was completed
        for r in rows:
            done_days.setdefault((r["task_id"], r["profile_id"]), set()).add(r["day"])

        stars = {
            r["profile_id"]: r
            for r in db.execute(
                "SELECT profile_id, SUM(amount) AS balance, SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END) AS earned "
                "FROM star_ledger GROUP BY profile_id"
            )
        }

        board = []
        for pid in profiles:
            due = []
            for task_id in assigned.get(pid, []):
                task = tasks.get(task_id)
                days = done_days.get((task_id, pid), set())
                if task and _is_due(task, day, days):
                    due.append((task, day.isoformat() in days))
            remaining = sorted((t for t, done in due if not done), key=_sort_key)
            ledger = stars.get(pid)
            board.append({
                "profile_id": pid,
                "stars": ledger["balance"] if ledger else 0,
                "earned": ledger["earned"] if ledger else 0,
                "total": len(due),
                "completed": sum(1 for _, done in due if done),
                "tasks": [
                    {
                        "id": t["id"],
                        "title": t["title"],
                        "emoji": t["emoji"],
                        "kind": t["kind"],
                        "bucket": t["bucket"],
                        "stars": t["stars"],
                        "time": t["start_time"],
                    }
                    for t in remaining
                ],
            })
        return jsonify(board)
    finally:
        db.close()


# ---------------------------------------------------------------------------
# Create
# ---------------------------------------------------------------------------

@tasks_bp.route("/api/tasks", methods=["POST"])
def create_task():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return _error("Expected a JSON object")

    title = data.get("title")
    if not isinstance(title, str) or not title.strip():
        return _error("Enter a name for the task")
    title = title.strip()
    if len(title) > MAX_TITLE:
        return _error(f"The name can be at most {MAX_TITLE} characters")

    emoji = data.get("emoji")
    if emoji in (None, ""):
        emoji = None
    elif not isinstance(emoji, str) or len(emoji.strip()) > MAX_EMOJI:
        return _error("The emoji is too long")
    else:
        emoji = emoji.strip()

    profile_ids = data.get("profile_ids")
    if (
        not isinstance(profile_ids, list)
        or not profile_ids
        or not all(isinstance(i, int) and not isinstance(i, bool) for i in profile_ids)
    ):
        return _error("Choose at least one profile")
    profile_ids = list(dict.fromkeys(profile_ids))

    kind = data.get("kind")
    if kind not in KINDS:
        return _error("Choose chore or routine")

    bucket = start_time = None
    if kind == "routine":
        bucket = data.get("bucket")
        if bucket not in BUCKETS:
            return _error("Choose morning, afternoon or evening")
    else:
        start_time = data.get("start_time") or None
        if start_time is not None and not (isinstance(start_time, str) and TIME_OF_DAY.match(start_time)):
            return _error("The time must be HH:MM")

    # A routine has no date in the form: it starts the day it is made
    try:
        start = _parse_day(data.get("start_date"), date.today())
    except ValueError:
        return _error("The date must be YYYY-MM-DD")

    stars = data.get("stars", 0)
    if stars in (None, ""):
        stars = 0
    if isinstance(stars, bool) or not isinstance(stars, int) or not 0 <= stars <= MAX_STARS:
        return _error(f"Stars must be a whole number from 0 to {MAX_STARS}")

    rule = None
    if data.get("recurrence"):
        try:
            rule, _ = build_rule(data["recurrence"], start)
        except RuleError as exc:
            return _error(str(exc))

    db = get_db()
    try:
        marks = ",".join("?" * len(profile_ids))
        found = {r["id"] for r in db.execute(f"SELECT id FROM profiles WHERE id IN ({marks})", profile_ids)}
        if len(found) != len(profile_ids):
            return _error("One of the profiles no longer exists", 404)

        cur = db.execute(
            "INSERT INTO tasks (title, emoji, kind, bucket, start_date, start_time, stars, recurrence) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (title, emoji, kind, bucket, start.isoformat(), start_time, stars, rule),
        )
        task_id = cur.lastrowid
        db.executemany(
            "INSERT INTO task_profiles (task_id, profile_id, position) VALUES (?, ?, ?)",
            [(task_id, pid, i) for i, pid in enumerate(profile_ids)],
        )
        db.commit()
        return jsonify({"id": task_id}), 201
    finally:
        db.close()


# ---------------------------------------------------------------------------
# Complete
# ---------------------------------------------------------------------------

@tasks_bp.route("/api/tasks/<int:task_id>/complete", methods=["POST"])
def complete_task(task_id):
    """Marks the task done for one profile on a day and awards its stars. Doing it twice awards nothing more."""
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return _error("Expected a JSON object")
    profile_id = data.get("profile_id")
    if isinstance(profile_id, bool) or not isinstance(profile_id, int):
        return _error("profile_id is required")
    try:
        day = _parse_day(data.get("day"), date.today())
    except ValueError:
        return _error("day must be YYYY-MM-DD")

    db = get_db()
    try:
        task = db.execute("SELECT * FROM tasks WHERE id=?", (task_id,)).fetchone()
        if task is None:
            return _error("Task not found", 404)
        if not db.execute(
            "SELECT 1 FROM task_profiles WHERE task_id=? AND profile_id=?", (task_id, profile_id)
        ).fetchone():
            return _error("This task isn't for that profile", 404)

        days = {
            r["day"]
            for r in db.execute(
                "SELECT day FROM task_completions WHERE task_id=? AND profile_id=?", (task_id, profile_id)
            )
        }
        if not _is_due(dict(task), day, days):
            return _error("This task isn't due on that day", 409)

        try:
            cur = db.execute(
                "INSERT INTO task_completions (task_id, profile_id, day, stars) VALUES (?, ?, ?, ?)",
                (task_id, profile_id, day.isoformat(), task["stars"]),
            )
        except sqlite3.IntegrityError:
            # Already done for this day (a double tap): nothing more to award
            awarded = 0
        else:
            awarded = task["stars"]
            if awarded:
                db.execute(
                    "INSERT INTO star_ledger (profile_id, amount, reason, completion_id) VALUES (?, ?, 'task', ?)",
                    (profile_id, awarded, cur.lastrowid),
                )
        db.commit()

        balance = db.execute(
            "SELECT COALESCE(SUM(amount), 0) AS balance FROM star_ledger WHERE profile_id=?", (profile_id,)
        ).fetchone()["balance"]
        return jsonify({"ok": True, "stars_awarded": awarded, "stars": balance})
    finally:
        db.close()
