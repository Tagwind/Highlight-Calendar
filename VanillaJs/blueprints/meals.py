"""
Meals API: the recipe box and the week's meal plan (the recipes and meals tables, db.py _v15_meals).

  * A recipe has a title, ingredients and steps (lists of lines) and a few optional details, among them its section
    of the recipe box (category: breakfast, lunch, dinner, snack, dessert, or null). It is typed in, or read
    from a web page, copied text or a photo (POST /api/recipes/from-url, /from-text, /from-image; recipe_import.py),
    which only gives a draft: the app opens it in the recipe form, and saving it there is what adds it
    (POST /api/recipes).
  * A meal is one thing planned for a day and a slot (breakfast, lunch, dinner, snack). It may point at a recipe, and
    keeps its own title. Deleting the recipe takes its meals off the plan too. A slot can hold several (a main and a
    side).

Hermes can hand over a recipe for someone to check, as the phone does: POST /api/recipes/from-image with the photo,
then POST /api/pending-recipes with the draft and source "email" or "chat" (source_detail: who sent it). It then
waits in the recipe box's review list (blueprints/pending_recipes.py) until it is saved or discarded.

A recipe's picture is kept in the database too (image_id; recipe_pictures.py), unless that is switched off in
Settings: the picture at image_url is fetched in the background after a save, and a recipe read from a photo keeps
the photo.

Register with:
    from blueprints.meals import meals_bp
    app.register_blueprint(meals_bp)
"""

import json
from datetime import date

from flask import Blueprint, jsonify, request

from ai_event_pipeline import AiError
from api_utils import json_object
from blueprints.events_ai import _BadRequest, _image_from
from blueprints.pending_recipes import take_pending
import recipe_pictures
from db import _json_list, get_db
from recipe_import import (
    MAX_LINE, MAX_LINES, MAX_MINUTES, MAX_SERVINGS, MAX_TEXT, MAX_TITLE, MAX_URL, RECIPE_CATEGORIES,
    recipe_from_image, recipe_from_text, recipe_from_url,
)

meals_bp = Blueprint("meals", __name__)

SLOTS = ("breakfast", "lunch", "dinner", "snack")
RECIPE_SOURCES = ("manual", "url", "photo", "email", "chat")
MAX_SOURCE_DETAIL = 200
# Longest stretch of days one GET /api/meals may ask for
MAX_RANGE_DAYS = 62


class _Bad(ValueError):
    pass


def _error(message, status=400):
    return jsonify({"error": message}), status


def _ai_error(exc):
    return _error(str(exc), exc.http_status)


# ---------------------------------------------------------------------------------------------------------------
# Checking what is sent
# ---------------------------------------------------------------------------------------------------------------

def _optional_text(data, key, limit, label):
    value = data.get(key)
    if value is None:
        return None
    if not isinstance(value, str):
        raise _Bad(f"{label} must be text")
    value = value.strip()
    if len(value) > limit:
        raise _Bad(f"{label} can be at most {limit} characters")
    return value or None


def _required_text(data, key, limit, missing):
    value = _optional_text(data, key, limit, key.capitalize())
    if not value:
        raise _Bad(missing)
    return value


def _line_list(data, key, label):
    value = data.get(key)
    if value is None:
        return []
    if not isinstance(value, list) or not all(isinstance(v, str) for v in value):
        raise _Bad(f"{label} must be a list of lines")
    lines = [" ".join(v.split()) for v in value]
    lines = [v for v in lines if v]
    if len(lines) > MAX_LINES:
        raise _Bad(f"A recipe can have at most {MAX_LINES} {label.lower()}")
    if any(len(v) > MAX_LINE for v in lines):
        raise _Bad(f"Each line of {label.lower()} can be at most {MAX_LINE} characters")
    return lines


def _minutes(data, key, label):
    value = data.get(key)
    if value is None or value == "":
        return None
    if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= MAX_MINUTES:
        raise _Bad(f"{label} must be a whole number of minutes")
    return value


def _category(data):
    value = data.get("category")
    if value in (None, ""):
        return None
    if value not in RECIPE_CATEGORIES:
        raise _Bad(f"category must be one of {', '.join(RECIPE_CATEGORIES)}, or null")
    return value


def _image_id(data):
    value = data.get("image_id")
    if value is None:
        return None
    if recipe_pictures.draft_image_id(value) is None:
        raise _Bad("image_id must be the id of a kept picture, or null")
    return value


def _url(data, key, label):
    value = _optional_text(data, key, MAX_URL, label)
    if value and not value.lower().startswith(("http://", "https://")):
        raise _Bad(f"{label} must start with http:// or https://")
    return value


_RECIPE_FIELDS = {
    "title": lambda d: _required_text(d, "title", MAX_TITLE, "Enter a name for the recipe"),
    "description": lambda d: _optional_text(d, "description", MAX_TEXT, "Description"),
    "ingredients": lambda d: json.dumps(_line_list(d, "ingredients", "Ingredients")),
    "steps": lambda d: json.dumps(_line_list(d, "steps", "Steps")),
    "category": _category,
    "servings": lambda d: _optional_text(d, "servings", MAX_SERVINGS, "Servings"),
    "prep_minutes": lambda d: _minutes(d, "prep_minutes", "Prep time"),
    "cook_minutes": lambda d: _minutes(d, "cook_minutes", "Cook time"),
    "image_url": lambda d: _url(d, "image_url", "The picture's address"),
    "image_id": _image_id,
    "source_url": lambda d: _url(d, "source_url", "The recipe's web address"),
    "notes": lambda d: _optional_text(d, "notes", MAX_TEXT, "Notes"),
}


def _recipe_values(data, partial):
    """Column values for the fields sent (all of them when not partial)."""
    return {k: check(data) for k, check in _RECIPE_FIELDS.items() if not partial or k in data}


def _recipe(row):
    return {
        "id": row["id"],
        "title": row["title"],
        "description": row["description"],
        "ingredients": _json_list(row["ingredients"]),
        "steps": _json_list(row["steps"]),
        "category": row["category"],
        "servings": row["servings"],
        "prep_minutes": row["prep_minutes"],
        "cook_minutes": row["cook_minutes"],
        "image_url": row["image_url"],
        # The picture kept in the database (GET /api/recipe-images/<id>), shown instead of image_url
        "image_id": row["image_id"],
        "source_url": row["source_url"],
        "source": row["source"],
        "source_detail": row["source_detail"],
        "notes": row["notes"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def _meal(row):
    return {
        "id": row["id"],
        "date": row["date"],
        "slot": row["slot"],
        "title": row["title"],
        "recipe_id": row["recipe_id"],
        "notes": row["notes"],
        # Suggested by Hermes (Plan with AI, meal_plans.py): shown apart until it is kept or removed
        "suggested": bool(row["suggested"]),
    }


def _date(value, label="date"):
    try:
        if isinstance(value, str):
            return date.fromisoformat(value).isoformat()
    except ValueError:
        pass
    raise _Bad(f"{label} must be YYYY-MM-DD")


def _slot(value):
    if value not in SLOTS:
        raise _Bad(f"slot must be one of {', '.join(SLOTS)}")
    return value


def _recipe_row(db, recipe_id):
    return db.execute("SELECT * FROM recipes WHERE id=?", (recipe_id,)).fetchone()


# ---------------------------------------------------------------------------------------------------------------
# Recipes
# ---------------------------------------------------------------------------------------------------------------

@meals_bp.route("/api/recipes")
def list_recipes():
    """Every recipe, by name."""
    db = get_db()
    try:
        rows = db.execute("SELECT * FROM recipes ORDER BY title COLLATE NOCASE, id").fetchall()
        return jsonify([_recipe(r) for r in rows])
    finally:
        db.close()


@meals_bp.route("/api/recipes/<int:recipe_id>")
def get_recipe(recipe_id):
    db = get_db()
    try:
        row = _recipe_row(db, recipe_id)
        return jsonify(_recipe(row)) if row else _error("Recipe not found", 404)
    finally:
        db.close()


@meals_bp.route("/api/recipes", methods=["POST"])
def create_recipe():
    """Body: the recipe's fields (title required), plus source (manual, url, photo, email, chat; default manual) and
    source_detail (e.g. who emailed it). pending_id: the recipe waiting for review this is (pending_recipes), taken
    off that list in the same step; 404, and nothing added, when it was already saved or discarded elsewhere."""
    data = json_object()
    try:
        values = _recipe_values(data, partial=False)
        source = data.get("source") or "manual"
        if source not in RECIPE_SOURCES:
            raise _Bad(f"source must be one of {', '.join(RECIPE_SOURCES)}")
        values["source"] = source
        values["source_detail"] = _optional_text(data, "source_detail", MAX_SOURCE_DETAIL, "source_detail")
        pending_id = data.get("pending_id")
        if pending_id is not None and (isinstance(pending_id, bool) or not isinstance(pending_id, int)):
            raise _Bad("pending_id must be the id of a recipe waiting for review")
    except _Bad as exc:
        return _error(str(exc))
    db = get_db()
    try:
        if values["image_id"] and not recipe_pictures.exists(db, values["image_id"]):
            values["image_id"] = None  # tidied away meanwhile: the recipe is saved without it
        if pending_id is not None and not take_pending(db, pending_id):
            return _error("That recipe was already saved or discarded", 404)
        columns = ", ".join(values)
        marks = ", ".join("?" for _ in values)
        recipe_id = db.execute(f"INSERT INTO recipes ({columns}) VALUES ({marks})", tuple(values.values())).lastrowid
        db.commit()
        answer = _recipe(_recipe_row(db, recipe_id))
    finally:
        db.close()
    if answer["image_url"]:
        recipe_pictures.request_fetch()
    return jsonify(answer), 201


@meals_bp.route("/api/recipes/<int:recipe_id>", methods=["PATCH"])
def update_recipe(recipe_id):
    """Changes the fields sent. Meals already planned with it keep their own title."""
    data = json_object()
    try:
        values = _recipe_values(data, partial=True)
    except _Bad as exc:
        return _error(str(exc))
    db = get_db()
    try:
        before = _recipe_row(db, recipe_id)
        if before is None:
            return _error("Recipe not found", 404)
        if values.get("image_id") and not recipe_pictures.exists(db, values["image_id"]):
            values["image_id"] = before["image_id"]  # gone meanwhile: keep what it had
        elif "image_id" in values and values["image_id"] is None and before["image_id"]:
            # A form opened before the picture was fetched sends none: the picture of its address stays
            kept = db.execute("SELECT from_url FROM recipe_images WHERE id=?", (before["image_id"],)).fetchone()
            if kept and kept["from_url"] and kept["from_url"] == values.get("image_url", before["image_url"]):
                values["image_id"] = before["image_id"]
        if values:
            sets = ", ".join(f"{k}=?" for k in values)
            db.execute(f"UPDATE recipes SET {sets}, updated_at=datetime('now') WHERE id=?",
                       (*values.values(), recipe_id))
            if "image_id" in values and values["image_id"] != before["image_id"]:
                recipe_pictures.drop_if_unused(db, before["image_id"])
            db.commit()
        answer = _recipe(_recipe_row(db, recipe_id))
    finally:
        db.close()
    if answer["image_url"] and (answer["image_url"] != before["image_url"] or not answer["image_id"]):
        recipe_pictures.request_fetch()
    return jsonify(answer)


@meals_bp.route("/api/recipes/<int:recipe_id>", methods=["DELETE"])
def delete_recipe(recipe_id):
    """Deletes a recipe, and takes the meals planned with it off the plan. Answers {ok, meals_removed}."""
    db = get_db()
    try:
        if _recipe_row(db, recipe_id) is None:
            return _error("Recipe not found", 404)
        image_id = _recipe_row(db, recipe_id)["image_id"]
        removed = db.execute("DELETE FROM meals WHERE recipe_id=?", (recipe_id,)).rowcount
        db.execute("DELETE FROM recipes WHERE id=?", (recipe_id,))
        recipe_pictures.drop_if_unused(db, image_id)
        db.commit()
        return jsonify({"ok": True, "meals_removed": removed})
    finally:
        db.close()


@meals_bp.route("/api/recipes/from-url", methods=["POST"])
def recipe_draft_from_url():
    """Body: {url}. Answers {recipe: draft}, read from the page (nothing is saved). 422 when it has no recipe."""
    data = json_object()
    try:
        return jsonify({"recipe": recipe_from_url(data.get("url"))})
    except AiError as exc:
        return _ai_error(exc)


@meals_bp.route("/api/recipes/from-text", methods=["POST"])
def recipe_draft_from_text():
    """Body: {text, url?}. The AI reads the recipe in text copied from a page the app couldn't open (`url`, kept as
    the recipe's source). Answers {recipe: draft} (nothing is saved). 422 when no recipe was found."""
    data = json_object()
    try:
        return jsonify({"recipe": recipe_from_text(data.get("text"), data.get("url"))})
    except AiError as exc:
        return _ai_error(exc)


@meals_bp.route("/api/recipes/from-image", methods=["POST"])
def recipe_draft_from_image():
    """Body: {image: base64 JPEG or PNG (a data: URL is fine)}. Answers {recipe: draft} (only the photo is kept, as
    the draft's image_id, when recipe pictures are kept; nothing else is saved). 422 when no recipe was found. Can take a while: up to ~30s more when the model has to load first."""
    data = json_object()
    try:
        image = _image_from(data.get("image"))
    except _BadRequest as exc:
        return _error(str(exc))
    try:
        draft = recipe_from_image(image)
    except AiError as exc:
        return _ai_error(exc)
    # The photo becomes the recipe's picture (when pictures are kept): nothing points at it until the draft is
    # put on the review list or saved, and the daily tidy deletes it if neither happens
    draft["image_id"] = recipe_pictures.keep_photo(image)
    return jsonify({"recipe": draft})


# ---------------------------------------------------------------------------------------------------------------
# Meals
# ---------------------------------------------------------------------------------------------------------------

@meals_bp.route("/api/meals")
def list_meals():
    """?start=YYYY-MM-DD&end=YYYY-MM-DD (both days included): the meals planned then, by day, slot and when added."""
    try:
        start = _date(request.args.get("start"), "start")
        end = _date(request.args.get("end"), "end")
        span = (date.fromisoformat(end) - date.fromisoformat(start)).days
        if not 0 <= span < MAX_RANGE_DAYS:
            raise _Bad(f"end must be on or after start, and at most {MAX_RANGE_DAYS} days later")
    except _Bad as exc:
        return _error(str(exc))
    db = get_db()
    try:
        rows = db.execute(
            "SELECT * FROM meals WHERE date BETWEEN ? AND ? ORDER BY date, "
            "CASE slot WHEN 'breakfast' THEN 0 WHEN 'lunch' THEN 1 WHEN 'dinner' THEN 2 ELSE 3 END, id",
            (start, end),
        ).fetchall()
        return jsonify([_meal(r) for r in rows])
    finally:
        db.close()


def _meal_values(db, data, partial):
    """Column values for the meal fields sent. A recipe with no title given lends the meal its own."""
    values = {}
    if not partial or "date" in data:
        values["date"] = _date(data.get("date"))
    if not partial or "slot" in data:
        values["slot"] = _slot(data.get("slot"))
    if not partial or "recipe_id" in data:
        recipe_id = data.get("recipe_id")
        if recipe_id is not None:
            if isinstance(recipe_id, bool) or not isinstance(recipe_id, int):
                raise _Bad("recipe_id must be a recipe's id")
            recipe = _recipe_row(db, recipe_id)
            if recipe is None:
                raise _Bad("That recipe doesn't exist (any more)")
            if not _optional_text(data, "title", MAX_TITLE, "Title"):
                values["title"] = recipe["title"]
        values["recipe_id"] = recipe_id
    if not partial or "title" in data:
        title = _optional_text(data, "title", MAX_TITLE, "Title") or values.get("title")
        if not title:
            raise _Bad("Enter what the meal is, or choose a recipe")
        values["title"] = title
    if not partial or "notes" in data:
        values["notes"] = _optional_text(data, "notes", MAX_TEXT, "Notes")
    return values


@meals_bp.route("/api/meals", methods=["POST"])
def create_meal():
    """Body: {date, slot, title?, recipe_id?, notes?}. title or recipe_id is needed."""
    data = json_object()
    db = get_db()
    try:
        try:
            values = _meal_values(db, data, partial=False)
        except _Bad as exc:
            return _error(str(exc))
        columns = ", ".join(values)
        marks = ", ".join("?" for _ in values)
        meal_id = db.execute(f"INSERT INTO meals ({columns}) VALUES ({marks})", tuple(values.values())).lastrowid
        db.commit()
        return jsonify(_meal(db.execute("SELECT * FROM meals WHERE id=?", (meal_id,)).fetchone())), 201
    finally:
        db.close()


@meals_bp.route("/api/meals/<int:meal_id>", methods=["PATCH"])
def update_meal(meal_id):
    """Changes the fields sent: moving it to another day or slot, or changing what it is. A suggested meal that is
    changed (or sent with just {}) is kept: it is no longer a suggestion."""
    data = json_object()
    db = get_db()
    try:
        if db.execute("SELECT 1 FROM meals WHERE id=?", (meal_id,)).fetchone() is None:
            return _error("Meal not found", 404)
        try:
            values = _meal_values(db, data, partial=True)
        except _Bad as exc:
            return _error(str(exc))
        values["suggested"] = 0
        sets = ", ".join(f"{k}=?" for k in values)
        db.execute(f"UPDATE meals SET {sets} WHERE id=?", (*values.values(), meal_id))
        db.commit()
        return jsonify(_meal(db.execute("SELECT * FROM meals WHERE id=?", (meal_id,)).fetchone()))
    finally:
        db.close()


@meals_bp.route("/api/meals/<int:meal_id>", methods=["DELETE"])
def delete_meal(meal_id):
    db = get_db()
    try:
        if db.execute("DELETE FROM meals WHERE id=?", (meal_id,)).rowcount == 0:
            return _error("Meal not found", 404)
        db.commit()
        return jsonify({"ok": True})
    finally:
        db.close()
