"""Recipes waiting for review: saved as they are read, kept with their changes when the form is closed, added to the
recipe box (and taken off the list in the same step) or discarded, with a notification while any wait; and each
one says which recipes it may duplicate (same web page, same or similar name, same ingredients)."""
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
from blueprints.pending_recipes import duplicate_reason, name_key, url_key  # noqa: E402

c = appmod.app.test_client()

# --- what counts as the same recipe ------------------------------------------------------------------------------
assert name_key("The BEST Easy Chili Recipe!") == "chili"
assert name_key("Best Recipe") == "best recipe"  # nothing but filler: kept as it is
assert url_key("https://www.example.com/chili/?utm_source=x#jump") == url_key("http://example.com/chili")
assert url_key("") is None and url_key("not a url") is None

chili = {"title": "Best Chili & Beans", "source_url": "https://site.com/chili",
         "ingredients": ["1 lb ground beef", "2 cans kidney beans", "1 onion, diced", "2 tbsp chili powder",
                         "1 can tomatoes"]}
for other, reason in (
    ({"title": "Something else", "source_url": "https://www.site.com/chili/?ref=pin"}, "url"),
    ({"title": "The Best Chili and Beans Recipe"}, "name"),
    ({"title": "Best Chilli & Beans"}, "name"),  # a typo away
    ({"title": "Texas bowl o' red", "ingredients": ["2 lb ground beef", "1 can kidney beans", "1 large onion",
                                                    "3 tbsp chili powder", "2 cans tomatoes"]}, "ingredients"),
    ({"title": "Chicken soup"}, None),
    ({"title": "Chili", "source_url": None}, None),  # "chili" alone isn't "chili beans"
    ({"title": "Salsa", "ingredients": ["1 onion", "2 tomatoes"]}, None),  # too few ingredients to tell
):
    assert duplicate_reason(chili, other) == reason, (other, duplicate_reason(chili, other))
print("1 ok: the same web page, a same or similar name, or the same ingredients are flagged; others aren't")

# --- the list -----------------------------------------------------------------------------------------------------
saved = c.post("/api/recipes", json={**chili, "category": "dinner"}).get_json()
assert c.get("/api/pending-recipes").get_json() == []

r = c.post("/api/pending-recipes", json={"recipe": {"title": "The best chili and beans recipe",
                                                    "ingredients": ["beef"], "category": "Main Course"},
                                         "source": "url"})
assert r.status_code == 201, r.get_json()
first = r.get_json()
assert first["recipe"]["category"] == "dinner" and first["source"] == "url", first  # cleaned as a draft is
assert first["duplicates"] == [{"kind": "recipe", "id": saved["id"], "title": "Best Chili & Beans",
                                "reason": "name"}], first["duplicates"]

r = c.post("/api/pending-recipes", json={"recipe": {"title": "Banana bread", "source_url": "https://b.com/bread"},
                                         "source": "email", "source_detail": "  Grandma  "})
second = r.get_json()
assert second["duplicates"] == [] and second["source_detail"] == "Grandma", second
# The same page read twice: the second says the first is waiting already
third = c.post("/api/pending-recipes", json={"recipe": {"title": "Nana's loaf", "source_url": "https://b.com/bread/"},
                                             "source": "url"}).get_json()
assert third["duplicates"] == [{"kind": "pending", "id": second["id"], "title": "Banana bread", "reason": "url"}]

for bad in ({}, {"recipe": "Banana bread"}, {"recipe": {"title": ""}}, {"recipe": {"title": "X"}, "source": "fax"}):
    assert c.post("/api/pending-recipes", json=bad).status_code == 400, bad

listed = c.get("/api/pending-recipes").get_json()
assert [p["id"] for p in listed] == [third["id"], second["id"], first["id"]]  # newest first
# One notification while any wait, counting them
notes = [n for n in c.get("/api/notifications").get_json() if n.get("key") == "pending-recipes"]
assert len(notes) == 1 and notes[0]["title"] == "3 recipes ready for review", notes
assert notes[0]["action"]["type"] == "open-recipe-review", notes[0]
# It names the newest, and its click opens that one
assert notes[0]["description"] == "Nana's loaf" and notes[0]["action"]["data"] == {"pending_id": third["id"]}
print("2 ok: recipes wait newest first, cleaned, with their possible duplicates, and a notification says so")

# Closed before saving: the changes are kept
r = c.patch(f"/api/pending-recipes/{second['id']}", json={"recipe": {**second["recipe"], "servings": "1 loaf"}})
assert r.status_code == 200 and r.get_json()["recipe"]["servings"] == "1 loaf", r.get_json()
assert c.patch(f"/api/pending-recipes/{second['id']}", json={}).status_code == 400
assert c.patch("/api/pending-recipes/999", json={"recipe": {"title": "X"}}).status_code == 404

# Saved: added to the box and off the list in one step, once only
# As the form sends it: the recipe as reviewed
r = c.post("/api/recipes", json={**second["recipe"], "source": "email", "pending_id": second["id"]})
assert r.status_code == 201, r.get_json()
assert second["id"] not in [p["id"] for p in c.get("/api/pending-recipes").get_json()]
r = c.post("/api/recipes", json={"title": "Banana bread", "pending_id": second["id"]})
assert r.status_code == 404, r.get_json()  # saved on another screen already: not added twice
assert [x["title"] for x in c.get("/api/recipes").get_json()].count("Banana bread") == 1
assert c.post("/api/recipes", json={"title": "X", "pending_id": "one"}).status_code == 400
# Now that it is in the box, the copy of the same page still waiting says so
dupes = next(p for p in c.get("/api/pending-recipes").get_json() if p["id"] == third["id"])["duplicates"]
assert [(d["kind"], d["reason"]) for d in dupes] == [("recipe", "url")], dupes

# Discarded
assert c.delete(f"/api/pending-recipes/{third['id']}").status_code == 200
assert c.delete(f"/api/pending-recipes/{third['id']}").status_code == 404
notes = [n for n in c.get("/api/notifications").get_json() if n.get("key") == "pending-recipes"]
assert notes[0]["title"] == "1 recipe ready for review", notes
# ...and moves on to the newest still waiting once that one is done with
assert notes[0]["description"] == first["recipe"]["title"], notes
assert notes[0]["action"]["data"] == {"pending_id": first["id"]}, notes
assert c.delete(f"/api/pending-recipes/{first['id']}").status_code == 200
assert not [n for n in c.get("/api/notifications").get_json() if n.get("key") == "pending-recipes"]
print("3 ok: changes are kept, saving adds it once and takes it off the list, discarding removes it, and the "
      "notification follows")

print("ALL PASSED")
