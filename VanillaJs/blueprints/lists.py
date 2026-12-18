"""
Lists API: shopping lists, to-do lists and any other list the family makes.

  * A list has a name, a color and its items. Groceries and To-Dos (lists.standard set) always exist: they can't be
    deleted, only cleared. Lists the user makes can be deleted, with their items.
  * An item is open until it is ticked off (done, with completed_at). Unticking it puts it back among the open ones,
    where it was.

Register with:
    from blueprints.lists import lists_bp
    app.register_blueprint(lists_bp)
"""

import re
from datetime import datetime, timezone

from flask import Blueprint, jsonify

from api_utils import json_object
from db import get_db

lists_bp = Blueprint("lists", __name__)

MAX_NAME = 60
MAX_ITEM = 200
COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")


def _error(message, status=400):
    return jsonify({"error": message}), status


def _now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _item(row):
    return {
        "id": row["id"],
        "list_id": row["list_id"],
        "text": row["text"],
        "done": bool(row["done"]),
        "completed_at": row["completed_at"],
    }


def _list(row, items):
    return {
        "id": row["id"],
        "name": row["name"],
        "color": row["color"],
        "standard": row["standard"] is not None,
        "items": items,
    }


def _items_of(db, list_ids):
    """Each list's items: open ones newest first (a new one shows under the add box), then done ones, most recently
    ticked first."""
    by_list = {i: [] for i in list_ids}
    for r in db.execute(
        "SELECT * FROM list_items ORDER BY done, CASE WHEN done THEN completed_at END DESC, created_at DESC, id DESC"
    ):
        if r["list_id"] in by_list:
            by_list[r["list_id"]].append(_item(r))
    return by_list


def _list_by_id(db, list_id):
    row = db.execute("SELECT * FROM lists WHERE id=?", (list_id,)).fetchone()
    return None if row is None else _list(row, _items_of(db, [list_id])[list_id])


# ---------------------------------------------------------------------------
# Lists
# ---------------------------------------------------------------------------

@lists_bp.route("/api/lists")
def get_lists():
    """Every list with its items: Groceries and To-Dos first, then the others in the order they were made."""
    db = get_db()
    try:
        rows = db.execute(
            "SELECT * FROM lists ORDER BY standard IS NULL, CASE standard WHEN 'groceries' THEN 0 ELSE 1 END, id"
        ).fetchall()
        items = _items_of(db, [r["id"] for r in rows])
        return jsonify([_list(r, items[r["id"]]) for r in rows])
    finally:
        db.close()


@lists_bp.route("/api/lists", methods=["POST"])
def create_list():
    data = json_object()
    name = data.get("name")
    if not isinstance(name, str) or not name.strip():
        return _error("Enter a name for the list")
    name = name.strip()
    if len(name) > MAX_NAME:
        return _error(f"The name can be at most {MAX_NAME} characters")
    color = data.get("color")
    if not isinstance(color, str) or not COLOR.match(color):
        return _error("Choose a color for the list")

    db = get_db()
    try:
        list_id = db.execute("INSERT INTO lists (name, color) VALUES (?, ?)", (name, color.lower())).lastrowid
        db.commit()
        return jsonify(_list_by_id(db, list_id)), 201
    finally:
        db.close()


@lists_bp.route("/api/lists/<int:list_id>", methods=["DELETE"])
def delete_list(list_id):
    """Deletes a list and its items. Groceries and To-Dos can't be deleted: clear them instead."""
    db = get_db()
    try:
        row = db.execute("SELECT standard FROM lists WHERE id=?", (list_id,)).fetchone()
        if row is None:
            return _error("List not found", 404)
        if row["standard"] is not None:
            return _error("This list can't be deleted, only cleared", 409)
        db.execute("DELETE FROM lists WHERE id=?", (list_id,))
        db.commit()
        return jsonify({"ok": True})
    finally:
        db.close()


@lists_bp.route("/api/lists/<int:list_id>/items", methods=["DELETE"])
def clear_list(list_id):
    """Removes every item from a list, done or not. The list itself stays."""
    db = get_db()
    try:
        if db.execute("SELECT 1 FROM lists WHERE id=?", (list_id,)).fetchone() is None:
            return _error("List not found", 404)
        db.execute("DELETE FROM list_items WHERE list_id=?", (list_id,))
        db.commit()
        return jsonify({"ok": True})
    finally:
        db.close()


# ---------------------------------------------------------------------------
# Items
# ---------------------------------------------------------------------------

@lists_bp.route("/api/lists/<int:list_id>/items", methods=["POST"])
def add_item(list_id):
    data = json_object()
    text = data.get("text")
    if not isinstance(text, str) or not text.strip():
        return _error("Enter the item")
    text = text.strip()
    if len(text) > MAX_ITEM:
        return _error(f"An item can be at most {MAX_ITEM} characters")

    db = get_db()
    try:
        if db.execute("SELECT 1 FROM lists WHERE id=?", (list_id,)).fetchone() is None:
            return _error("List not found", 404)
        item_id = db.execute("INSERT INTO list_items (list_id, text) VALUES (?, ?)", (list_id, text)).lastrowid
        db.commit()
        row = db.execute("SELECT * FROM list_items WHERE id=?", (item_id,)).fetchone()
        return jsonify(_item(row)), 201
    finally:
        db.close()


@lists_bp.route("/api/lists/items/<int:item_id>", methods=["PATCH"])
def update_item(item_id):
    """done: tick the item off (true) or put it back on the list (false)."""
    data = json_object()
    done = data.get("done")
    if not isinstance(done, bool):
        return _error("done must be true or false")

    db = get_db()
    try:
        row = db.execute("SELECT * FROM list_items WHERE id=?", (item_id,)).fetchone()
        if row is None:
            return _error("Item not found", 404)
        # Ticking an item that is already done keeps when it was first done
        if done != bool(row["done"]):
            db.execute(
                "UPDATE list_items SET done=?, completed_at=? WHERE id=?",
                (int(done), _now() if done else None, item_id),
            )
            db.commit()
        row = db.execute("SELECT * FROM list_items WHERE id=?", (item_id,)).fetchone()
        return jsonify(_item(row))
    finally:
        db.close()
