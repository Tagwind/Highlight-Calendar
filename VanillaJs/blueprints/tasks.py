"""
Task API: chores and routines for the profiles, and the stars they earn.

  * A routine falls in a morning / afternoon / evening bucket. A chore stands alone and has a start date and
    an optional start time.
  * A task belongs to one profile. A task made for several profiles is one row per profile, sharing a group_id,
    so each person completes their own copy and an edit can change just one copy ("this") or every copy in the
    group ("all", which can also add or remove profiles).
  * A chore or routine can instead be on the shared "up for grabs" list: its profile_id is NULL. Whoever completes it is
    asked for and recorded (task_completions.completed_by), and the stars go to them.
  * A chore can also be on the "honey do" list: no profile either, and list = 'honey_do'. Like up for grabs, whoever
    completes it is asked for and gets the stars. A honey do chore either has a season (seasons.py), and is then due
    for the whole of that season every year, done or not, until the season comes round again, or it is a one off,
    which works like any other chore (a date, an optional time and repeat).
  * Completing a task awards its star value. Stars go into star_ledger (positive when earned), so the rewards
    screen can later spend them with negative rows and a profile's balance stays one SUM. Deleting a task keeps
    the stars it already earned.
  * A task that repeats is due on every date its rule covers (recurrence.py, the same rules events use).
    A task that doesn't repeat is due from its start date and carries over each day until it is done.

Register with:
    from blueprints.tasks import tasks_bp
    app.register_blueprint(tasks_bp)
"""

import re
import sqlite3
import uuid
from datetime import date

from flask import Blueprint, jsonify, request

from db import get_db
from recurrence import RuleError, build_rule, occurrences, parse_rule
from seasons import SEASONS, read_starts, window

tasks_bp = Blueprint("tasks", __name__)

KINDS = ("chore", "routine")
BUCKETS = ("morning", "afternoon", "evening")
SCOPES = ("this", "all")
TIME_OF_DAY = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
MAX_TITLE = 100
MAX_EMOJI = 16
MAX_STARS = 999
# The columns a task's form decides; the same values are copied to every task in a group
FIELDS = ("title", "emoji", "kind", "bucket", "start_date", "start_time", "stars", "recurrence", "list", "season")
HONEY_DO = "honey_do"


def _error(message, status=400):
    return jsonify({"error": message}), status


def _parse_day(raw, fallback=None):
    """A YYYY-MM-DD string as a date, or `fallback` when nothing was given. ValueError if it isn't a date."""
    if raw in (None, ""):
        return fallback
    if not isinstance(raw, str):
        raise ValueError
    return date.fromisoformat(raw)


def _is_due(task, day, completed_days, season_now):
    """Is this task due on `day`? completed_days: the days it has been completed. season_now: the season `day` is in,
    as seasons.window gives it."""
    start = date.fromisoformat(task["start_date"])
    if day < start:
        return False
    if task["season"]:
        # Due all season every year, including after it is done, so the season's total stays put
        return task["season"] == season_now[0]
    if not task["recurrence"]:
        # Once only: due every day until it is done, including the day it was done (so that day's total stays put)
        return not completed_days or day.isoformat() <= max(completed_days)
    for occurrence in occurrences(task["recurrence"], start, True, day):
        if occurrence == day:
            return True
    return False


def _done_in_season(completed_days, season_now):
    """The day a seasonal task was completed in the season `season_now`, or None."""
    _, begin, end = season_now
    days = [d for d in completed_days if begin.isoformat() <= d < end.isoformat()]
    return max(days) if days else None


def _sort_key(task):
    """Morning, afternoon, evening routines first, then the plain chores by start time (none last)."""
    if task["kind"] == "routine":
        return (0, BUCKETS.index(task["bucket"]), "", task["title"].lower())
    return (1, 0, task["start_time"] or "99:99", task["title"].lower())


def _clean_fields(data):
    """The task's own settings from a request body: (fields, error). `fields` has every column in FIELDS."""
    title = data.get("title")
    if not isinstance(title, str) or not title.strip():
        return None, "Enter a name for the task"
    title = title.strip()
    if len(title) > MAX_TITLE:
        return None, f"The name can be at most {MAX_TITLE} characters"

    emoji = data.get("emoji")
    if emoji in (None, ""):
        emoji = None
    elif not isinstance(emoji, str) or len(emoji.strip()) > MAX_EMOJI:
        return None, "The emoji is too long"
    else:
        emoji = emoji.strip()

    kind = data.get("kind")
    if kind not in KINDS:
        return None, "Choose chore or routine"

    bucket = start_time = None
    if kind == "routine":
        bucket = data.get("bucket")
        if bucket not in BUCKETS:
            return None, "Choose morning, afternoon or evening"
    else:
        start_time = data.get("start_time") or None
        if start_time is not None and not (isinstance(start_time, str) and TIME_OF_DAY.match(start_time)):
            return None, "The time must be HH:MM"

    # A routine has no date in the form: it starts the day it is made
    try:
        start = _parse_day(data.get("start_date"), date.today())
    except ValueError:
        return None, "The date must be YYYY-MM-DD"

    stars = data.get("stars", 0)
    if stars in (None, ""):
        stars = 0
    if isinstance(stars, bool) or not isinstance(stars, int) or not 0 <= stars <= MAX_STARS:
        return None, f"Stars must be a whole number from 0 to {MAX_STARS}"

    # The honey do list takes chores only; a seasonal one comes back every year in its season, so it has no repeat
    # of its own and starts the day it is made
    honey = data.get("honey_do") is True
    season = data.get("season") if honey else None
    if honey:
        if kind != "chore":
            return None, "Only chores can go on the honey do list"
        if data.get("up_for_grabs") is True:
            return None, "A chore can't be up for grabs and on the honey do list"
        if season is not None and season not in SEASONS:
            return None, "Choose spring, summer, fall, winter or one off"
    if season:
        start_time = None

    rule = None
    if data.get("recurrence") and not season:
        try:
            rule, _ = build_rule(data["recurrence"], start)
        except RuleError as exc:
            return None, str(exc)

    return {
        "title": title,
        "emoji": emoji,
        "kind": kind,
        "bucket": bucket,
        "start_date": start.isoformat(),
        "start_time": start_time,
        "stars": stars,
        "recurrence": rule,
        "list": HONEY_DO if honey else None,
        "season": season,
    }, None


def _clean_profile_ids(db, data):
    """The profiles a task is for: (ids, error, status). They must all exist."""
    ids = data.get("profile_ids")
    if not isinstance(ids, list) or not ids or not all(isinstance(i, int) and not isinstance(i, bool) for i in ids):
        return None, "Choose at least one profile", 400
    ids = list(dict.fromkeys(ids))
    marks = ",".join("?" * len(ids))
    found = {r["id"] for r in db.execute(f"SELECT id FROM profiles WHERE id IN ({marks})", ids)}
    if len(found) != len(ids):
        return None, "One of the profiles no longer exists", 404
    return ids, None, None


def _clean_targets(db, data, fields):
    """Who the task is for: ([profile ids], error, status), or [None] for the up for grabs or honey do list."""
    if fields["list"] == HONEY_DO:
        return [None], None, None
    if data.get("up_for_grabs") is True:
        return [None], None, None
    return _clean_profile_ids(db, data)


def _insert(db, group_id, profile_id, fields):
    cols = ", ".join(FIELDS)
    marks = ", ".join("?" * len(FIELDS))
    cur = db.execute(
        f"INSERT INTO tasks (group_id, profile_id, {cols}) VALUES (?, ?, {marks})",
        (group_id, profile_id, *[fields[f] for f in FIELDS]),
    )
    return cur.lastrowid


def _body():
    data = request.get_json(silent=True)
    return data if isinstance(data, dict) else None


# ---------------------------------------------------------------------------
# Today's board: one entry per profile
# ---------------------------------------------------------------------------

@tasks_bp.route("/api/tasks/today")
def tasks_today():
    """What each profile has to do on ?day=YYYY-MM-DD (the client's local today), done or not, and their stars.
    After the profiles come the up for grabs list (list 'grabs') and the honey do list (list 'honey_do'), both with
    profile_id null. The honey do list also says which season the day is in, and lists the chores of the other
    seasons under `later` (not due, so not counted)."""
    try:
        day = _parse_day(request.args.get("day"), date.today())
    except ValueError:
        return _error("day must be YYYY-MM-DD")

    db = get_db()
    try:
        season_now = window(day, read_starts(db))
        profiles = [r["id"] for r in db.execute("SELECT id FROM profiles ORDER BY id")]
        by_owner = {}  # profile id -> its tasks; 'grabs' / 'honey_do' -> those lists
        for r in db.execute("SELECT * FROM tasks"):
            owner = r["profile_id"] if r["profile_id"] is not None else (r["list"] or "grabs")
            by_owner.setdefault(owner, []).append(dict(r))

        # Completions that matter: today's, plus every completion of a task that doesn't repeat (which includes the
        # seasonal ones: they have no repeat rule of their own)
        once = [t["id"] for tasks in by_owner.values() for t in tasks if not t["recurrence"]]
        marks = ",".join("?" * len(once))
        rows = db.execute(
            "SELECT task_id, day, completed_by FROM task_completions WHERE day = ?"
            + (f" OR task_id IN ({marks})" if once else ""),
            [day.isoformat(), *once],
        ).fetchall()
        done_days = {}  # task -> {day it was completed: who did it (up for grabs and honey do)}
        for r in rows:
            done_days.setdefault(r["task_id"], {})[r["day"]] = r["completed_by"]

        stars = {
            r["profile_id"]: r
            for r in db.execute("SELECT profile_id, SUM(amount) AS balance FROM star_ledger GROUP BY profile_id")
        }

        def item(task, done_on):
            done = done_on is not None
            return {
                "id": task["id"],
                "title": task["title"],
                "emoji": task["emoji"],
                "kind": task["kind"],
                "bucket": task["bucket"],
                "season": task["season"],
                "stars": task["stars"],
                "time": task["start_time"],
                "done": done,
                "done_by": done_days[task["id"]][done_on] if done else None,
            }

        def board_for(owner):
            due, later = [], []
            for task in by_owner.get(owner, []):
                days = done_days.get(task["id"], {})
                if _is_due(task, day, days, season_now):
                    # A seasonal chore is done once in its season; anything else is done for the day
                    if task["season"]:
                        done_on = _done_in_season(days, season_now)
                    else:
                        done_on = day.isoformat() if day.isoformat() in days else None
                    due.append((task, done_on))
                elif task["season"]:
                    later.append(task)
            # Every task due today in order, finished ones included: the screen decides whether to show them
            ordered = sorted(due, key=lambda pair: _sort_key(pair[0]))
            ledger = stars.get(owner) if isinstance(owner, int) else None
            board = {
                "profile_id": owner if isinstance(owner, int) else None,
                "list": owner if isinstance(owner, str) else "profile",
                "stars": ledger["balance"] if ledger else 0,
                "total": len(due),
                "completed": sum(1 for _, done_on in due if done_on is not None),
                "tasks": [item(t, done_on) for t, done_on in ordered],
            }
            if owner == HONEY_DO:
                name, begin, end = season_now
                board["season"] = {"current": name, "start": begin.isoformat(), "end": end.isoformat()}
                board["later"] = [item(t, None) for t in sorted(later, key=_sort_key)]
            return board

        return jsonify([*(board_for(pid) for pid in profiles), board_for("grabs"), board_for(HONEY_DO)])
    finally:
        db.close()


# ---------------------------------------------------------------------------
# Create, read, edit, delete
# ---------------------------------------------------------------------------

@tasks_bp.route("/api/tasks")
def list_tasks():
    """Every task, due today or not, for the companion app's task list, where they are edited. A task made for
    several profiles is listed once per profile, as it is stored. `finished` marks a task that doesn't repeat and
    has been done, so it won't come up again."""
    db = get_db()
    try:
        tasks = [dict(r) for r in db.execute("SELECT * FROM tasks")]
        done = {
            r["task_id"]
            for r in db.execute("SELECT DISTINCT task_id FROM task_completions")
        }
        result = [
            {
                "id": t["id"],
                "profile_id": t["profile_id"],
                "list": "profile" if t["profile_id"] is not None else (t["list"] or "grabs"),
                "title": t["title"],
                "emoji": t["emoji"],
                "kind": t["kind"],
                "bucket": t["bucket"],
                "season": t["season"],
                "stars": t["stars"],
                "start_date": t["start_date"],
                "start_time": t["start_time"],
                "recurrence": parse_rule(t["recurrence"]) if t["recurrence"] else None,
                "finished": not t["recurrence"] and not t["season"] and t["id"] in done,
            }
            for t in sorted(tasks, key=_sort_key)
        ]
        return jsonify(result)
    finally:
        db.close()


@tasks_bp.route("/api/tasks", methods=["POST"])
def create_task():
    """One task per chosen profile, all in one group, or one task on the up for grabs or honey do list."""
    data = _body()
    if data is None:
        return _error("Expected a JSON object")
    fields, problem = _clean_fields(data)
    if problem:
        return _error(problem)

    db = get_db()
    try:
        targets, problem, status = _clean_targets(db, data, fields)
        if problem:
            return _error(problem, status)
        group_id = uuid.uuid4().hex
        ids = [_insert(db, group_id, pid, fields) for pid in targets]
        db.commit()
        return jsonify({"ids": ids, "group_id": group_id}), 201
    finally:
        db.close()


@tasks_bp.route("/api/tasks/<int:task_id>")
def get_task(task_id):
    """One task, for the edit form, and which profiles its group is for."""
    db = get_db()
    try:
        task = db.execute("SELECT * FROM tasks WHERE id=?", (task_id,)).fetchone()
        if task is None:
            return _error("Task not found", 404)
        group = [
            r["profile_id"]
            for r in db.execute("SELECT profile_id FROM tasks WHERE group_id=? ORDER BY id", (task["group_id"],))
            if r["profile_id"] is not None
        ]
        return jsonify({
            "id": task["id"],
            "group_id": task["group_id"],
            "profile_id": task["profile_id"],
            "up_for_grabs": task["profile_id"] is None and task["list"] != HONEY_DO,
            "honey_do": task["list"] == HONEY_DO,
            "season": task["season"],
            "group_profile_ids": group,
            "title": task["title"],
            "emoji": task["emoji"],
            "kind": task["kind"],
            "bucket": task["bucket"],
            "start_date": task["start_date"],
            "start_time": task["start_time"],
            "stars": task["stars"],
            "recurrence": parse_rule(task["recurrence"]) if task["recurrence"] else None,
        })
    finally:
        db.close()


@tasks_bp.route("/api/tasks/<int:task_id>", methods=["PUT"])
def update_task(task_id):
    """Changes a task. scope 'this' changes only this person's copy (up for grabs: send up_for_grabs with scope 'all'). scope 'all' changes every copy in the group
    and makes the group's profiles match profile_ids: new ones get a copy, ones left out lose theirs."""
    data = _body()
    if data is None:
        return _error("Expected a JSON object")
    scope = data.get("scope", "this")
    if scope not in SCOPES:
        return _error("scope must be 'this' or 'all'")
    fields, problem = _clean_fields(data)
    if problem:
        return _error(problem)

    db = get_db()
    try:
        task = db.execute("SELECT * FROM tasks WHERE id=?", (task_id,)).fetchone()
        if task is None:
            return _error("Task not found", 404)
        assignments = ", ".join(f"{f}=?" for f in FIELDS)
        values = [fields[f] for f in FIELDS]

        if scope == "this":
            # One copy can't move between lists on its own: that is done for every copy (scope 'all')
            if (task["list"] == HONEY_DO) != (fields["list"] == HONEY_DO):
                return _error("Change the task for everyone to move it to or from the honey do list")
            db.execute(f"UPDATE tasks SET {assignments} WHERE id=?", [*values, task_id])
        else:
            profile_ids, problem, status = _clean_targets(db, data, fields)
            if problem:
                return _error(problem, status)
            db.execute(f"UPDATE tasks SET {assignments} WHERE group_id=?", [*values, task["group_id"]])
            have = {
                r["profile_id"]: r["id"]
                for r in db.execute("SELECT id, profile_id FROM tasks WHERE group_id=?", (task["group_id"],))
            }
            for pid in profile_ids:
                if pid not in have:
                    _insert(db, task["group_id"], pid, fields)
            for pid, row_id in have.items():
                if pid not in profile_ids:
                    db.execute("DELETE FROM tasks WHERE id=?", (row_id,))
        db.commit()
        return jsonify({"ok": True})
    finally:
        db.close()


@tasks_bp.route("/api/tasks/<int:task_id>", methods=["DELETE"])
def delete_task(task_id):
    """Deletes this person's copy (?scope=this, the default) or every copy in its group (?scope=all)."""
    scope = request.args.get("scope", "this")
    if scope not in SCOPES:
        return _error("scope must be 'this' or 'all'")
    db = get_db()
    try:
        task = db.execute("SELECT group_id FROM tasks WHERE id=?", (task_id,)).fetchone()
        if task is None:
            return _error("Task not found", 404)
        if scope == "all":
            db.execute("DELETE FROM tasks WHERE group_id=?", (task["group_id"],))
        else:
            db.execute("DELETE FROM tasks WHERE id=?", (task_id,))
        db.commit()
        return jsonify({"ok": True})
    finally:
        db.close()


# ---------------------------------------------------------------------------
# Complete
# ---------------------------------------------------------------------------

@tasks_bp.route("/api/tasks/<int:task_id>/complete", methods=["POST"])
def complete_task(task_id):
    """Marks the task done on a day and awards its stars. Doing it twice awards nothing more.
    A task on the up for grabs list also needs profile_id: who did it, who gets the stars."""
    data = _body() or {}
    try:
        day = _parse_day(data.get("day"), date.today())
    except ValueError:
        return _error("day must be YYYY-MM-DD")

    db = get_db()
    try:
        task = db.execute("SELECT * FROM tasks WHERE id=?", (task_id,)).fetchone()
        if task is None:
            return _error("Task not found", 404)

        who = None
        if task["profile_id"] is None:
            who = data.get("profile_id")
            if isinstance(who, bool) or not isinstance(who, int):
                return _error("Choose who did it")
            if not db.execute("SELECT 1 FROM profiles WHERE id=?", (who,)).fetchone():
                return _error("That profile no longer exists", 404)
        credited = task["profile_id"] if who is None else who

        days = {r["day"] for r in db.execute("SELECT day FROM task_completions WHERE task_id=?", (task_id,))}
        season_now = window(day, read_starts(db))
        if not _is_due(dict(task), day, days, season_now):
            return _error("This task isn't due on that day", 409)

        cur = None
        # A seasonal chore is done once a season; anything else once a day (the unique key catches a double tap)
        if not (task["season"] and _done_in_season(days, season_now)):
            try:
                cur = db.execute(
                    "INSERT INTO task_completions (task_id, day, stars, completed_by) VALUES (?, ?, ?, ?)",
                    (task_id, day.isoformat(), task["stars"], who),
                )
            except sqlite3.IntegrityError:
                pass
        if cur is None:
            # Already done: nothing more to award
            awarded = 0
        else:
            awarded = task["stars"]
            if awarded:
                db.execute(
                    "INSERT INTO star_ledger (profile_id, amount, reason, completion_id) VALUES (?, ?, 'task', ?)",
                    (credited, awarded, cur.lastrowid),
                )
        db.commit()

        balance = db.execute(
            "SELECT COALESCE(SUM(amount), 0) AS balance FROM star_ledger WHERE profile_id=?", (credited,)
        ).fetchone()["balance"]
        return jsonify({"ok": True, "stars_awarded": awarded, "stars": balance})
    finally:
        db.close()


@tasks_bp.route("/api/tasks/<int:task_id>/complete", methods=["DELETE"])
def uncomplete_task(task_id):
    """Takes back a completion (?day=YYYY-MM-DD) and the stars it earned."""
    try:
        day = _parse_day(request.args.get("day"), date.today())
    except ValueError:
        return _error("day must be YYYY-MM-DD")

    db = get_db()
    try:
        task = db.execute("SELECT profile_id, season FROM tasks WHERE id=?", (task_id,)).fetchone()
        if task is None:
            return _error("Task not found", 404)
        if task["season"]:
            # A seasonal chore may have been done on any day of the season
            _, begin, end = window(day, read_starts(db))
            done = db.execute(
                "SELECT id, completed_by FROM task_completions WHERE task_id=? AND day>=? AND day<? "
                "ORDER BY day DESC LIMIT 1",
                (task_id, begin.isoformat(), end.isoformat()),
            ).fetchone()
        else:
            done = db.execute(
                "SELECT id, completed_by FROM task_completions WHERE task_id=? AND day=?",
                (task_id, day.isoformat()),
            ).fetchone()
        # The stars belong to the profile that did it (up for grabs) or the one the task is for
        owner = (done["completed_by"] if done else None) or task["profile_id"]
        if done:
            # The stars go with it (the ledger rows would otherwise be kept when a completion is deleted)
            db.execute("DELETE FROM star_ledger WHERE completion_id=?", (done["id"],))
            db.execute("DELETE FROM task_completions WHERE id=?", (done["id"],))
        db.commit()
        balance = db.execute(
            "SELECT COALESCE(SUM(amount), 0) AS balance FROM star_ledger WHERE profile_id=?", (owner,)
        ).fetchone()["balance"]
        return jsonify({"ok": True, "stars": balance})
    finally:
        db.close()
