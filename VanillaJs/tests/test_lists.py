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

# --- adding a recipe's ingredients: like items are combined --------------------------------------------------------
for text in ("2 cups milk", "Eggs", "1 onion, diced", "1 tsp salt"):
    c.post(f"/api/lists/{groceries}/items", json={"text": text})
salt = next(i for i in by_name("Groceries")["items"] if i["text"] == "1 tsp salt")
c.patch(f"/api/lists/items/{salt['id']}", json={"done": True})  # bought already
r = c.post(f"/api/lists/{groceries}/items/combine", json={"items": [
    "1 cup whole milk", "1 cup milk", "3 large eggs, beaten", "2 onions", "4 tablespoons butter (melted)",
    "½ cup unsalted butter", "1/2 cup butter, softened", "¼ tsp salt", "Pinch salt", "500 g flour", "1 kg flour", "  ",
]})
assert r.status_code == 200, r.get_json()
answer = r.get_json()
texts = sorted(i["text"] for i in answer["list"]["items"] if not i["done"])
assert texts == sorted([
    "3 cups milk",  # "1 cup milk" onto "2 cups milk"
    "1 cup whole milk",  # whole milk is another thing
    "Eggs",  # no amount: it already covers any number of eggs
    "3 onions",
    "3/4 cup butter",  # 4 tbsp + 1/2 cup, in cups ("unsalted butter" is another thing)
    "½ cup unsalted butter",  # an item of its own keeps its text
    "¼ tsp salt",  # the salt on the list was bought; the pinch adds nothing
    "1.5 kg flour",
]), texts
assert answer["combined"] == 6 and answer["added"] == 5, answer
assert c.post(f"/api/lists/{groceries}/items/combine", json={"items": "milk"}).status_code == 400
assert c.post(f"/api/lists/{groceries}/items/combine", json={"items": [" "]}).status_code == 400
assert c.post("/api/lists/9999/items/combine", json={"items": ["milk"]}).status_code == 404
print("5 ok: a recipe's ingredients combine with like items on the list, and with each other")

# --- reading amounts ------------------------------------------------------------------------------------------------
from grocery_merge import combine, parse  # noqa: E402
from fractions import Fraction  # noqa: E402

assert parse("1 3/4 to 2 cups White Chocolate Chips").amount == 2  # a range: enough for the most
assert parse("2-3 cloves garlic, minced") == parse("3 cloves garlic")
assert parse("2¼ teaspoons active dry yeast").amount == Fraction(9, 4)
assert parse("1 cup Butter ((barely softened))").key == "butter"
assert parse("4 cups [568 g] all-purpose flour").key == parse("1 cup all purpose flour").key
assert parse("a pinch of salt").amount is None and parse("a pinch of salt").key == "salt"
assert parse("8-ounce pkg cream cheese").amount is None  # a size, not an amount
assert combine([], ["1 tbsp oil", "1 tbsp oil"])[1] == ["2 tbsp oil"]
assert combine([], ["3 tsp salt", "1 tsp salt"])[1] == ["4 tsp salt"]  # not "1 1/3 tbsp"
assert combine([], ["10 tbsp butter", "2 tbsp butter", "8 tbsp butter"])[1] == ["1 1/4 cups butter"]
assert combine([], ["3 cups milk", "1 tsp milk"])[1] == ["3 cups milk"]  # a sliver over is dropped
assert combine([], ["1/3 cup sugar", "1/3 cup sugar"])[1] == ["2/3 cup sugar"]
assert combine([], ["1 lb beef", "8 oz beef"])[1] == ["1 1/2 lb beef"]
assert combine([], ["1 can beans", "2 cans beans", "1 cup beans"])[1] == ["3 cans beans", "1 cup beans"]
assert combine([], ["1 tomato", "2 tomatoes"])[1] == ["3 tomatoes"]
print("6 ok: amounts, units and names are read, and totals are written as they read well")

print("ALL PASSED")
