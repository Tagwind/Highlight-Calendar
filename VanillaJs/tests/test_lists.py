"""Lists: Groceries and To-Dos always exist and can only be cleared, other lists are made and deleted, and items are
ticked off and put back."""
import os
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # VanillaJs
sys.path.insert(0, ROOT)
tmp = tempfile.mkdtemp()
# Set before app.py loads .env, which never overrides what is already set
os.environ["CALENDAR_DB_PATH"] = os.path.join(tmp, "test.db")
os.environ["FLASK_SECRET_KEY"] = "test"
os.environ["HERMES_WEBHOOK_URL"] = ""
from cryptography.fernet import Fernet  # noqa: E402
os.environ.setdefault("TOKEN_ENCRYPTION_KEY", Fernet.generate_key().decode())

import app as appmod  # noqa: E402

c = appmod.app.test_client()


def lists():
    return c.get("/api/lists").get_json()


def by_name(name):
    return next(x for x in lists() if x["name"] == name)


# --- the standard lists ------------------------------------------------------------------------------------------
start = lists()
assert [(x["name"], x["standard"]) for x in start] == [("Groceries", True), ("To-Dos", True)], start
groceries, todos = start[0]["id"], start[1]["id"]
print("1 ok: Groceries and To-Dos are there from the start")

# --- making lists ------------------------------------------------------------------------------------------------
r = c.post("/api/lists", json={"name": "  Halloween ", "color": "#7C3AED"})
assert r.status_code == 201, r.get_json()
halloween = r.get_json()
assert halloween["name"] == "Halloween" and halloween["color"] == "#7c3aed" and not halloween["standard"]
assert halloween["items"] == []
assert c.post("/api/lists", json={"name": "", "color": "#123456"}).status_code == 400
assert c.post("/api/lists", json={"name": "X", "color": "red"}).status_code == 400
assert c.post("/api/lists", json={"name": "X" * 61, "color": "#123456"}).status_code == 400
assert [x["name"] for x in lists()] == ["Groceries", "To-Dos", "Halloween"]
print("2 ok: a new list is made after the standard ones, and bad ones are refused")

# --- items -------------------------------------------------------------------------------------------------------
for text in ("Milk", "Apples", "Eggs"):
    assert c.post(f"/api/lists/{groceries}/items", json={"text": text}).status_code == 201
assert c.post(f"/api/lists/{groceries}/items", json={"text": "  "}).status_code == 400
assert c.post("/api/lists/999/items", json={"text": "X"}).status_code == 404
items = by_name("Groceries")["items"]
assert [i["text"] for i in items] == ["Eggs", "Apples", "Milk"], items  # newest first
milk = items[2]["id"]
apples = items[1]["id"]

r = c.patch(f"/api/lists/items/{milk}", json={"done": True})
assert r.status_code == 200 and r.get_json()["done"] and r.get_json()["completed_at"], r.get_json()
c.patch(f"/api/lists/items/{apples}", json={"done": True})
items = by_name("Groceries")["items"]
assert [(i["text"], i["done"]) for i in items] == [("Eggs", False), ("Apples", True), ("Milk", True)] or \
    [(i["text"], i["done"]) for i in items] == [("Eggs", False), ("Milk", True), ("Apples", True)], items
assert c.patch(f"/api/lists/items/{milk}", json={"done": "yes"}).status_code == 400

r = c.patch(f"/api/lists/items/{milk}", json={"done": False})
assert not r.get_json()["done"] and r.get_json()["completed_at"] is None
items = by_name("Groceries")["items"]
assert [(i["text"], i["done"]) for i in items] == [("Eggs", False), ("Milk", False), ("Apples", True)], items
print("3 ok: items are added, ticked off, and put back where they were")

# --- clearing and deleting ---------------------------------------------------------------------------------------
assert c.delete(f"/api/lists/{groceries}").status_code == 409
assert c.delete(f"/api/lists/{groceries}/items").status_code == 200
assert by_name("Groceries")["items"] == []

c.post(f"/api/lists/{halloween['id']}/items", json={"text": "Candy"})
assert c.delete(f"/api/lists/{halloween['id']}").status_code == 200
assert [x["name"] for x in lists()] == ["Groceries", "To-Dos"]
assert c.delete(f"/api/lists/{halloween['id']}").status_code == 404
print("4 ok: standard lists can only be cleared, others are deleted with their items")

print("ALL PASSED")
