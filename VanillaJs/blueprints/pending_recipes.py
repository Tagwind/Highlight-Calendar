"""
Recipes read from a web page, pasted text or a photo, waiting to be checked (the pending_recipes table, db.py
_v17_pending_recipes).

The phone saves what it reads here straight away, then opens it in the recipe form. Saving it there adds it to the
recipe box (POST /api/recipes with pending_id, which takes it off this list in the same step); discarding it deletes
it; closing the form leaves it here, with any changes made so far, to be finished later on any screen (the meals
screen's recipe box lists what is waiting). Hermes can hand over a recipe the same way: POST /api/pending-recipes.

Each one carries the recipes it may duplicate (find_duplicates): one already in the box, or another waiting here,
from the same web page, with the same or a very similar name, or with the same ingredients.

While any are waiting, the notification center says so (one notification, key REVIEW_NOTIFICATION_KEY), naming the
newest; clicking it opens that one in the recipe form on the meals screen (its action's data: {pending_id}), or the
recipe box when it has gone meanwhile.

Register with:
    from blueprints.pending_recipes import pending_recipes_bp
    app.register_blueprint(pending_recipes_bp)
"""

import json
import logging
import re
from difflib import SequenceMatcher
from urllib.parse import urlsplit

from flask import Blueprint, jsonify

from api_utils import json_object
from blueprints.notifications import remove_notification, upsert_notification
import recipe_pictures
from db import _json_list, get_db
from recipe_import import clean_draft

pending_recipes_bp = Blueprint("pending_recipes", __name__)
log = logging.getLogger(__name__)

REVIEW_NOTIFICATION_KEY = "pending-recipes"
# The app action the notification's click runs (registered in the Angular app.ts): opens the recipe box
REVIEW_ACTION = "open-recipe-review"
SOURCES = ("url", "photo", "email", "chat", "manual")
MAX_SOURCE_DETAIL = 200
MAX_DUPLICATES = 3

# How alike two names must be (difflib's ratio, 0-1) to be called similar: "Best Chili" and "Best Chilli" are,
# "Chicken Soup" and "Chicken Pie" aren't
SIMILAR_NAME = 0.88
# How much of two ingredient lists must be the same (shared / all, ignoring amounts) for the same recipe under
# another name, and how many ingredients each needs before that means anything
SAME_INGREDIENTS = 0.75
MIN_INGREDIENTS = 4


# ---------------------------------------------------------------------------------------------------------------
# Duplicates
# ---------------------------------------------------------------------------------------------------------------

# Words a recipe's name often has or hasn't without being another recipe: "The Best Easy Homemade Chili Recipe"
_FILLER = {"the", "a", "an", "my", "our", "best", "easy", "easiest", "simple", "quick", "homemade", "classic",
           "perfect", "ultimate", "favorite", "favourite", "recipe", "recipes", "grandmas", "moms", "and", "with"}
_UNITS = {"cup", "cups", "c", "tbsp", "tablespoon", "tablespoons", "tsp", "teaspoon", "teaspoons", "oz", "ounce",
          "ounces", "lb", "lbs", "pound", "pounds", "g", "gram", "grams", "kg", "ml", "l", "liter", "litre", "pinch",
          "dash", "can", "cans", "clove", "cloves", "large", "medium", "small", "of", "to", "taste", "about",
          "package", "packages", "stick", "sticks", "slice", "slices", "chopped", "diced", "minced", "sliced",
          "fresh", "freshly", "ground", "optional", "divided", "plus", "more", "for", "or"}


def _words(text):
    return re.findall(r"[a-z]+", (text or "").lower().replace("'", ""))


def name_key(title):
    """A recipe's name without case, punctuation or filler words: "The BEST Chili Recipe!" -> "chili"."""
    words = _words(title)
    kept = [w for w in words if w not in _FILLER]
    return " ".join(kept or words)


def url_key(url):
    """A web page's address without what doesn't change the page: scheme, www., query, fragment, trailing /."""
    if not url:
        return None
    parts = urlsplit(url.strip().lower())
    host = parts.hostname or ""
    host = host[4:] if host.startswith("www.") else host
    return f"{host}{parts.path.rstrip('/')}" if host else None


def _ingredient_keys(lines):
    """What each ingredient is, without its amount: "2 cups all-purpose flour" -> "all purpose flour"."""
    keys = set()
    for line in lines or []:
        words = [w for w in _words(re.sub(r"\(.*?\)", " ", str(line))) if w not in _UNITS]
        if words:
            keys.add(" ".join(words))
    return keys


def _same_ingredients(a, b):
    if len(a) < MIN_INGREDIENTS or len(b) < MIN_INGREDIENTS:
        return False
    return len(a & b) / len(a | b) >= SAME_INGREDIENTS


def duplicate_reason(draft, other):
    """Why `other` (a recipe or another draft) may be the same recipe as `draft`: "url", "name" or "ingredients",
    or None."""
    url = url_key(draft.get("source_url"))
    if url and url == url_key(other.get("source_url")):
        return "url"
    mine, theirs = name_key(draft.get("title")), name_key(other.get("title"))
    if mine and theirs and (mine == theirs or SequenceMatcher(None, mine, theirs).ratio() >= SIMILAR_NAME):
        return "name"
    if _same_ingredients(_ingredient_keys(draft.get("ingredients")), _ingredient_keys(other.get("ingredients"))):
        return "ingredients"
    return None


def find_duplicates(db, draft, pending_id=None):
    """The recipes in the box, and the others waiting for review, that `draft` may duplicate (at most a few, the
    surest first): [{kind: "recipe"|"pending", id, title, reason}]."""
    rank = {"url": 0, "name": 1, "ingredients": 2}
    found = []
    for row in db.execute("SELECT id, title, source_url, ingredients FROM recipes"):
        other = {"title": row["title"], "source_url": row["source_url"], "ingredients": _json_list(row["ingredients"])}
        reason = duplicate_reason(draft, other)
        if reason:
            found.append({"kind": "recipe", "id": row["id"], "title": row["title"], "reason": reason})
    for row in db.execute("SELECT id, draft FROM pending_recipes WHERE id IS NOT ?", (pending_id,)):
        other = _draft_of(row)
        reason = duplicate_reason(draft, other)
        if reason:
            found.append({"kind": "pending", "id": row["id"], "title": other.get("title") or "Untitled",
                          "reason": reason})
    found.sort(key=lambda d: (rank[d["reason"]], d["kind"] != "recipe", d["id"]))
    return found[:MAX_DUPLICATES]


# ---------------------------------------------------------------------------------------------------------------
# The list
# ---------------------------------------------------------------------------------------------------------------

def _draft_of(row):
    try:
        draft = json.loads(row["draft"])
    except (TypeError, ValueError):
        draft = {}
    return clean_draft(draft)


def _row(db, row):
    draft = _draft_of(row)
    return {
        "id": row["id"],
        "recipe": draft,
        "source": row["source"],
        "source_detail": row["source_detail"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "duplicates": find_duplicates(db, draft, row["id"]),
    }


def _get(db, pending_id):
    return db.execute("SELECT * FROM pending_recipes WHERE id = ?", (pending_id,)).fetchone()


def _waiting_title(count):
    return f"{count} recipe{'' if count == 1 else 's'} ready for review"


def _notify_waiting(db, title, pending_id):
    """Tells the notification center a recipe is waiting, naming the newest, which its click opens. A failure is
    logged, never allowed to lose the recipe."""
    try:
        count = db.execute("SELECT COUNT(*) FROM pending_recipes").fetchone()[0]
        upsert_notification(db, _waiting_title(count), title or "Untitled", drop_off_minutes=0,
                            action_type=REVIEW_ACTION, action_data={"pending_id": pending_id},
                            key=REVIEW_NOTIFICATION_KEY)
    except Exception:
        log.exception("Couldn't send the recipes-to-review notification")


def update_waiting(db):
    """After one is saved or discarded: the notification's count follows, it names (and opens) the newest still
    waiting, without counting as new again, and it goes once nothing is waiting. Doesn't commit."""
    try:
        newest = db.execute("SELECT id, draft FROM pending_recipes ORDER BY id DESC LIMIT 1").fetchone()
        if newest:
            count = db.execute("SELECT COUNT(*) FROM pending_recipes").fetchone()[0]
            db.execute(
                "UPDATE notifications SET title = ?, description = ?, action_data = ? WHERE key = ?",
                (_waiting_title(count), _draft_of(newest).get("title") or "Untitled",
                 json.dumps({"pending_id": newest["id"]}), REVIEW_NOTIFICATION_KEY),
            )
        else:
            remove_notification(db, REVIEW_NOTIFICATION_KEY)
    except Exception:
        log.exception("Couldn't update the recipes-to-review notification")


def take_pending(db, pending_id):
    """Takes a recipe off the list as it is added to the box (POST /api/recipes with pending_id), on the caller's
    connection, without committing. False when it is no longer waiting (saved or discarded on another screen)."""
    if not db.execute("DELETE FROM pending_recipes WHERE id = ?", (pending_id,)).rowcount:
        return False
    update_waiting(db)
    return True


def _draft_from(data):
    """The cleaned draft sent as {recipe: {...}}, or None when there isn't one."""
    recipe = data.get("recipe")
    return clean_draft(recipe) if isinstance(recipe, dict) else None


@pending_recipes_bp.route("/api/pending-recipes")
def list_pending_recipes():
    """Every recipe waiting to be checked, the newest first, each with the recipes it may duplicate."""
    db = get_db()
    try:
        rows = db.execute("SELECT * FROM pending_recipes ORDER BY id DESC").fetchall()
        return jsonify([_row(db, r) for r in rows])
    finally:
        db.close()


@pending_recipes_bp.route("/api/pending-recipes", methods=["POST"])
def add_pending_recipe():
    """
    Puts a recipe on the list to be checked: what the phone read from a page, pasted text or a photo, or what Hermes
    read from an email.

    Body: {recipe: a draft, as POST /api/recipes/from-url gives it (title needed),
           source: url|photo|email|chat|manual (default chat), source_detail?: e.g. who sent it}
    Answers 201 with it as GET lists it, duplicates included.
    """
    data = json_object()
    draft = _draft_from(data)
    if not draft or not draft["title"]:
        return jsonify({"error": "Send the recipe as {recipe: {title, ...}}"}), 400
    source = data.get("source") or "chat"
    if source not in SOURCES:
        return jsonify({"error": f"source must be one of {', '.join(SOURCES)}"}), 400
    detail = data.get("source_detail")
    detail = detail.strip()[:MAX_SOURCE_DETAIL] or None if isinstance(detail, str) else None
    db = get_db()
    try:
        pending_id = db.execute(
            "INSERT INTO pending_recipes (draft, source, source_detail) VALUES (?, ?, ?)",
            (json.dumps(draft), source, detail),
        ).lastrowid
        _notify_waiting(db, draft["title"], pending_id)
        db.commit()
        return jsonify(_row(db, _get(db, pending_id))), 201
    finally:
        db.close()


@pending_recipes_bp.route("/api/pending-recipes/<int:pending_id>", methods=["PATCH"])
def update_pending_recipe(pending_id):
    """Body: {recipe: the draft as it now stands}. Keeps the changes made before the form was closed, to be finished
    later. 404 when it is no longer waiting."""
    draft = _draft_from(json_object())
    if draft is None:
        return jsonify({"error": "Send the recipe as {recipe: {...}}"}), 400
    db = get_db()
    try:
        if _get(db, pending_id) is None:
            return jsonify({"error": "That recipe is no longer waiting to be checked"}), 404
        db.execute("UPDATE pending_recipes SET draft = ?, updated_at = datetime('now') WHERE id = ?",
                   (json.dumps(draft), pending_id))
        db.commit()
        return jsonify(_row(db, _get(db, pending_id)))
    finally:
        db.close()


@pending_recipes_bp.route("/api/pending-recipes/<int:pending_id>", methods=["DELETE"])
def discard_pending_recipe(pending_id):
    """Discards one. 404 when it is already gone (e.g. checked on another screen), which the app treats as done."""
    db = get_db()
    try:
        row = _get(db, pending_id)
        gone = db.execute("DELETE FROM pending_recipes WHERE id = ?", (pending_id,)).rowcount
        if gone:
            update_waiting(db)
            # Its photo, unless something else uses it
            recipe_pictures.drop_if_unused(db, _draft_of(row).get("image_id"))
        db.commit()
    finally:
        db.close()
    if not gone:
        return jsonify({"error": "That recipe is no longer waiting to be checked"}), 404
    return jsonify({"deleted": pending_id})
