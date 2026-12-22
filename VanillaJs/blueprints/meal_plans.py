"""
Plan with AI: Hermes fills empty slots of the meal plan with suggestions, which wait on the plan until someone keeps
or removes them (the meals.suggested column, db.py _v21_meal_plans).

  1. The meals screen sends what to plan: POST /api/meal-plans {days, slots, recipes_only, avoid_repeats, notes}.
     The request is saved (meal_plan_requests) and Hermes is asked to plan it: a signed POST of {"plan_id": N} to a
     Hermes webhook route that runs the model (not --deliver-only). The route's own prompt tells it what to do, so
     whoever holds its secret can only start a meal plan, not make Hermes do anything else.
  2. Hermes reads the request through the calendar's MCP server (integrations/hermes-mcp, get_meal_plan_request):
     the empty cells to fill, the recipe box, and what was eaten lately. It answers with suggest_meals (POST
     /api/meal-plans/N/suggestions), or report_meal_plan_problem when it can't.
  3. The meals screen polls GET /api/meal-plans/latest while it is 'sent', then shows the suggested meals. Keeping one
     is PATCH /api/meals/:id (any change keeps it); the screen's Keep all / Clear are POST
     /api/meals/suggestions/keep and /clear for a range of days.

Only empty cells get suggestions: a cell with any meal, a suggested one included, is left alone. A request still
'sent' after ai_services.meal_plan_wait_minutes() (longer on an AI computer without a graphics card) is taken as
unanswered. A newer request replaces one still waiting: a late answer to the
old one is refused.

Where: Hermes' address and the highlight-meal-plan route's secret, set in Settings > AI & email (or
HERMES_MEAL_PLAN_URL / HERMES_MEAL_PLAN_SECRET in .env; ai_services.py).
Setup: docs/SETUP_NOTES.md, "Plan with AI".

Register with:
    from blueprints.meal_plans import meal_plans_bp
    app.register_blueprint(meal_plans_bp)
"""

import json
import logging
from datetime import date, datetime, timedelta, timezone

import requests
from flask import Blueprint, jsonify

import ai_services
import mailer
from api_utils import json_object
from blueprints.meals import SLOTS, _Bad, _date, _meal, _optional_text
from db import get_db
from recipe_import import MAX_TEXT, MAX_TITLE

meal_plans_bp = Blueprint("meal_plans", __name__)
log = logging.getLogger(__name__)

MAX_DAYS = 14
MAX_NOTES = 1000
# How far back "what was eaten lately" goes, before the first day planned
RECENT_DAYS = 7


def _error(message, status=400):
    return jsonify({"error": message}), status


def _settings():
    return ai_services.hermes_meal_plan()


def is_configured():
    url, secret = _settings()
    return bool(url and secret)


# ---------------------------------------------------------------------------------------------------------------
# Requests
# ---------------------------------------------------------------------------------------------------------------

def _criteria(data):
    days = data.get("days")
    if not isinstance(days, list) or not days:
        raise _Bad("Choose at least one day")
    days = sorted({_date(d, "Each day") for d in days})
    if len(days) > MAX_DAYS:
        raise _Bad(f"Plan at most {MAX_DAYS} days at a time")
    slots = data.get("slots")
    if not isinstance(slots, list) or not slots:
        raise _Bad("Choose at least one meal")
    if any(s not in SLOTS for s in slots):
        raise _Bad(f"slots must be from {', '.join(SLOTS)}")
    for key in ("recipes_only", "avoid_repeats"):
        if not isinstance(data.get(key, True), bool):
            raise _Bad(f"{key} must be true or false")
    return {
        "days": days,
        "slots": [s for s in SLOTS if s in slots],
        "recipes_only": data.get("recipes_only", True),
        "avoid_repeats": data.get("avoid_repeats", True),
        "notes": _optional_text(data, "notes", MAX_NOTES, "Notes"),
    }


def _plan(row):
    return {
        "id": row["id"],
        "criteria": json.loads(row["criteria"]),
        "status": row["status"],
        "message": row["message"],
        "suggested": row["suggested"],
        "created_at": row["created_at"],
        "finished_at": row["finished_at"],
    }


def _finish(db, plan_id, status, message, suggested=0):
    db.execute(
        "UPDATE meal_plan_requests SET status=?, message=?, suggested=?, finished_at=datetime('now') WHERE id=?",
        (status, message, suggested, plan_id),
    )


def _expire_stale(db):
    """Requests Hermes never answered are failed, so the screen stops waiting and a late answer is refused."""
    # Hermes may have to load the model first, and a long answer from a small model takes a while
    wait = timedelta(minutes=ai_services.meal_plan_wait_minutes())
    cutoff = (datetime.now(timezone.utc) - wait).strftime("%Y-%m-%d %H:%M:%S")
    db.execute(
        "UPDATE meal_plan_requests SET status='failed', finished_at=datetime('now'), "
        "message='Hermes didn''t answer in time. Is the computer with Hermes on?' WHERE status='sent' "
        "AND created_at < ?",
        (cutoff,),
    )


def _row(db, plan_id):
    _expire_stale(db)
    db.commit()
    return db.execute("SELECT * FROM meal_plan_requests WHERE id=?", (plan_id,)).fetchone()


def _open_cells(db, criteria):
    """(date, slot) of each chosen cell with no meal in it yet, in order."""
    days = criteria["days"]
    taken = {
        (r["date"], r["slot"])
        for r in db.execute("SELECT date, slot FROM meals WHERE date BETWEEN ? AND ?", (days[0], days[-1]))
    }
    return [(d, s) for d in days for s in criteria["slots"] if (d, s) not in taken]


def _ask_hermes(plan_id):
    """Starts Hermes on the request. Raises mailer.MailError, worded for people, when it can't."""
    url, secret = _settings()
    try:
        answer = mailer.signed_post(url, secret, {"plan_id": plan_id})
    except requests.RequestException:
        raise mailer.MailError(f"Couldn't reach Hermes at {url}. Is the PC with Hermes on?") from None
    if answer.status_code in (401, 403, 404):
        raise mailer.MailError("Hermes refused the request: check its address and the Plan with AI secret in "
                               "Settings > AI & email")
    if answer.status_code >= 400:
        raise mailer.MailError(f"Hermes couldn't start planning ({answer.status_code}): see its log")


@meal_plans_bp.route("/api/meal-plans", methods=["POST"])
def create_plan():
    """Body: {days: [YYYY-MM-DD], slots: [breakfast|lunch|dinner|snack], recipes_only?: bool (default true),
    avoid_repeats?: bool (default true), notes?}. Asks Hermes to fill the chosen cells that are empty. 202 with the
    request; 503 when Plan with AI isn't set up, 502 when Hermes can't be reached (the request is saved as failed)."""
    if not is_configured():
        return _error("Plan with AI isn't set up: add Hermes' address and the Plan with AI secret in Settings > "
                      "AI & email", 503)
    data = json_object()
    try:
        criteria = _criteria(data)
    except _Bad as exc:
        return _error(str(exc))
    db = get_db()
    try:
        if criteria["recipes_only"] and not db.execute("SELECT 1 FROM recipes LIMIT 1").fetchone():
            return _error("The recipe box is empty: add some recipes, or let Hermes suggest new ideas")
        if not _open_cells(db, criteria):
            return _error("Every chosen meal already has something planned")
        db.execute(
            "UPDATE meal_plan_requests SET status='failed', message='Replaced by a newer request', "
            "finished_at=datetime('now') WHERE status='sent'"
        )
        plan_id = db.execute("INSERT INTO meal_plan_requests (criteria) VALUES (?)",
                             (json.dumps(criteria),)).lastrowid
        db.commit()
        try:
            _ask_hermes(plan_id)
        except mailer.MailError as exc:
            log.warning("Meal plan %s not sent: %s", plan_id, exc)
            _finish(db, plan_id, "failed", str(exc))
            db.commit()
            return _error(str(exc), 502)
        return jsonify(_plan(_row(db, plan_id))), 202
    finally:
        db.close()


@meal_plans_bp.route("/api/meal-plans/latest")
def latest_plan():
    """The newest request, or null: the meals screen waits on it while it is 'sent'."""
    db = get_db()
    try:
        _expire_stale(db)
        db.commit()
        row = db.execute("SELECT * FROM meal_plan_requests ORDER BY id DESC LIMIT 1").fetchone()
        return jsonify(_plan(row) if row else None)
    finally:
        db.close()


@meal_plans_bp.route("/api/meal-plans/<int:plan_id>")
def get_plan(plan_id):
    """A request with what Hermes needs to answer it (the MCP server's get_meal_plan_request): the empty cells to
    fill, the recipe box, and the meals planned lately (from RECENT_DAYS before the first day to the last)."""
    db = get_db()
    try:
        row = _row(db, plan_id)
        if row is None:
            return _error("Meal plan request not found", 404)
        plan = _plan(row)
        criteria = plan["criteria"]
        plan["open_cells"] = [
            {"date": d, "weekday": date.fromisoformat(d).strftime("%A"), "slot": s}
            for d, s in _open_cells(db, criteria)
        ]
        plan["recipes"] = [
            {
                "id": r["id"],
                "title": r["title"],
                "category": r["category"],
                "minutes": (r["prep_minutes"] or 0) + (r["cook_minutes"] or 0) or None,
                "description": r["description"],
            }
            for r in db.execute("SELECT * FROM recipes ORDER BY title COLLATE NOCASE, id")
        ]
        since = (date.fromisoformat(criteria["days"][0]) - timedelta(days=RECENT_DAYS)).isoformat()
        plan["recent_meals"] = [
            _meal(r) for r in db.execute(
                "SELECT * FROM meals WHERE date BETWEEN ? AND ? ORDER BY date, id", (since, criteria["days"][-1])
            )
        ]
        return jsonify(plan)
    finally:
        db.close()


def _pick(db, item, cells, criteria, used):
    """The column values for one suggested meal, or raises _Bad saying why it was skipped."""
    if not isinstance(item, dict):
        raise _Bad("each meal must be an object")
    day = _date(item.get("date"))
    slot = item.get("slot")
    if (day, slot) not in cells:
        raise _Bad(f"{day} {slot} isn't one of the empty meals to fill (or was already filled)")
    recipe_id = item.get("recipe_id")
    title = _optional_text(item, "title", MAX_TITLE, "title")
    if recipe_id is not None:
        if isinstance(recipe_id, bool) or not isinstance(recipe_id, int):
            raise _Bad("recipe_id must be a recipe's id")
        recipe = db.execute("SELECT title FROM recipes WHERE id=?", (recipe_id,)).fetchone()
        if recipe is None:
            raise _Bad(f"there is no recipe {recipe_id}")
        if criteria["avoid_repeats"] and recipe_id in used:
            raise _Bad(f"recipe {recipe_id} was already picked: repeats were to be avoided")
        used.add(recipe_id)
        title = recipe["title"]
    elif criteria["recipes_only"]:
        raise _Bad("only recipes from the recipe box were to be used: give a recipe_id")
    elif not title:
        raise _Bad("give a title or a recipe_id")
    return {"date": day, "slot": slot, "title": title, "recipe_id": recipe_id,
            "notes": _optional_text(item, "notes", MAX_TEXT, "notes"), "suggested": 1}


@meal_plans_bp.route("/api/meal-plans/<int:plan_id>/suggestions", methods=["POST"])
def add_suggestions(plan_id):
    """Hermes' answer. Body: {meals: [{date, slot, recipe_id?, title?, notes?}], note?}. At most one per empty cell
    of the request; others are skipped, each with why. Answers {added: [meal], skipped: [{meal, reason}]}. When none
    can be added it is a 400 and the request keeps waiting, so the model can try again. 409 when the request isn't
    waiting any more (answered, failed or replaced)."""
    data = json_object()
    items = data.get("meals")
    if not isinstance(items, list) or not items:
        return _error("meals must be a list of the meals picked")
    db = get_db()
    try:
        row = _row(db, plan_id)
        if row is None:
            return _error("Meal plan request not found", 404)
        if row["status"] != "sent":
            return _error("This request isn't waiting any more: it was answered, failed or replaced", 409)
        criteria = json.loads(row["criteria"])
        cells = set(_open_cells(db, criteria))
        # A recipe planned lately counts as used, when repeats are to be avoided
        used = set()
        if criteria["avoid_repeats"]:
            since = (date.fromisoformat(criteria["days"][0]) - timedelta(days=RECENT_DAYS)).isoformat()
            used = {r["recipe_id"] for r in db.execute(
                "SELECT recipe_id FROM meals WHERE recipe_id IS NOT NULL AND date BETWEEN ? AND ?",
                (since, criteria["days"][-1]),
            )}
        picks, skipped = [], []
        for item in items:
            try:
                values = _pick(db, item, cells, criteria, used)
            except _Bad as exc:
                skipped.append({"meal": item, "reason": str(exc)})
                continue
            cells.discard((values["date"], values["slot"]))
            picks.append(values)
        if not picks:
            return jsonify({"error": "None of the meals could be added", "skipped": skipped}), 400
        added = []
        for values in picks:
            columns = ", ".join(values)
            marks = ", ".join("?" for _ in values)
            meal_id = db.execute(f"INSERT INTO meals ({columns}) VALUES ({marks})", tuple(values.values())).lastrowid
            added.append(_meal(db.execute("SELECT * FROM meals WHERE id=?", (meal_id,)).fetchone()))
        note = data.get("note")
        note = " ".join(note.split())[:MAX_NOTES] if isinstance(note, str) and note.strip() else None
        _finish(db, plan_id, "done", note, len(added))
        db.commit()
        return jsonify({"added": added, "skipped": skipped})
    finally:
        db.close()


@meal_plans_bp.route("/api/meal-plans/<int:plan_id>/problem", methods=["POST"])
def report_problem(plan_id):
    """Hermes couldn't plan it. Body: {message}, shown on the meals screen."""
    data = json_object()
    message = data.get("message")
    message = " ".join(message.split())[:MAX_NOTES] if isinstance(message, str) and message.strip() else None
    db = get_db()
    try:
        row = _row(db, plan_id)
        if row is None:
            return _error("Meal plan request not found", 404)
        if row["status"] != "sent":
            return _error("This request isn't waiting any more: it was answered, failed or replaced", 409)
        _finish(db, plan_id, "failed", message or "Hermes couldn't plan these meals")
        db.commit()
        return jsonify(_plan(_row(db, plan_id)))
    finally:
        db.close()


# ---------------------------------------------------------------------------------------------------------------
# Keeping or clearing suggestions
# ---------------------------------------------------------------------------------------------------------------

def _range(data):
    start = _date(data.get("start"), "start")
    end = _date(data.get("end"), "end")
    if end < start:
        raise _Bad("end must be on or after start")
    return start, end


@meal_plans_bp.route("/api/meals/suggestions/keep", methods=["POST"])
def keep_suggestions():
    """Body: {start, end} (both included). Every suggested meal then becomes a planned one. Answers {kept: count}."""
    try:
        start, end = _range(json_object())
    except _Bad as exc:
        return _error(str(exc))
    db = get_db()
    try:
        kept = db.execute("UPDATE meals SET suggested=0 WHERE suggested=1 AND date BETWEEN ? AND ?",
                          (start, end)).rowcount
        db.commit()
        return jsonify({"kept": kept})
    finally:
        db.close()


@meal_plans_bp.route("/api/meals/suggestions/clear", methods=["POST"])
def clear_suggestions():
    """Body: {start, end} (both included). Removes every suggested meal then. Answers {removed: count}."""
    try:
        start, end = _range(json_object())
    except _Bad as exc:
        return _error(str(exc))
    db = get_db()
    try:
        removed = db.execute("DELETE FROM meals WHERE suggested=1 AND date BETWEEN ? AND ?", (start, end)).rowcount
        db.commit()
        return jsonify({"removed": removed})
    finally:
        db.close()
