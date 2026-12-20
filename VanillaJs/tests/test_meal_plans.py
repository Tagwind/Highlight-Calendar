"""Plan with AI: a request is saved and sent to Hermes, Hermes reads it and fills only the empty cells asked for,
breaking no rule it was given; suggestions wait until kept or cleared; stale and replaced requests are refused. No
network is used: the signed POST to Hermes is faked."""
import os
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # VanillaJs
sys.path.insert(0, ROOT)
tmp = tempfile.mkdtemp()
os.environ["CALENDAR_DB_PATH"] = os.path.join(tmp, "test.db")
os.environ["FLASK_SECRET_KEY"] = "test"
os.environ["HERMES_MEAL_PLAN_URL"] = ""
os.environ["HERMES_MEAL_PLAN_SECRET"] = ""
from cryptography.fernet import Fernet  # noqa: E402
os.environ.setdefault("TOKEN_ENCRYPTION_KEY", Fernet.generate_key().decode())

import app as appmod  # noqa: E402
import mailer  # noqa: E402
from db import get_db  # noqa: E402


class FakeAnswer:
    def __init__(self, status_code):
        self.status_code = status_code


sent = []
hermes_status = [202]
mailer.signed_post = lambda url, secret, payload: sent.append(payload) or FakeAnswer(hermes_status[0])

c = appmod.app.test_client()
WEEK = ["2026-12-20", "2026-12-21", "2026-12-22"]
ask = {"days": WEEK, "slots": ["dinner"], "recipes_only": True, "avoid_repeats": True, "notes": "No fish"}

# --- not set up, then bad requests -------------------------------------------------------------------------------
assert c.post("/api/meal-plans", json=ask).status_code == 503
os.environ["HERMES_MEAL_PLAN_URL"] = "http://hermes.test/webhooks/highlight-meal-plan"
os.environ["HERMES_MEAL_PLAN_SECRET"] = "s3cret"
r = c.post("/api/meal-plans", json=ask)
assert r.status_code == 400 and "recipe box is empty" in r.get_json()["error"], r.get_json()
for bad in ({**ask, "days": []}, {**ask, "slots": ["brunch"]}, {**ask, "days": ["12/20"]},
            {**ask, "recipes_only": "yes"}, {**ask, "days": [f"2026-12-{d:02}" for d in range(1, 16)]}):
    assert c.post("/api/meal-plans", json=bad).status_code == 400, bad
assert not sent
print("1 ok: refused when not set up, with an empty recipe box, or with bad criteria")

# --- a request is sent -------------------------------------------------------------------------------------------
ids = [c.post("/api/recipes", json={"title": t, "category": "dinner"}).get_json()["id"]
       for t in ("Chili", "Tacos", "Lasagne")]
chili, tacos, lasagne = ids
# Monday already has dinner: it isn't asked for
c.post("/api/meals", json={"date": "2026-12-21", "slot": "dinner", "title": "Leftovers"})
# Chili was eaten lately: with avoid_repeats it can't be suggested
c.post("/api/meals", json={"date": "2026-12-15", "slot": "dinner", "recipe_id": chili})
r = c.post("/api/meal-plans", json=ask)
assert r.status_code == 202, r.get_json()
plan = r.get_json()
assert plan["status"] == "sent" and sent == [{"plan_id": plan["id"]}], (plan, sent)
assert c.get("/api/meal-plans/latest").get_json()["id"] == plan["id"]

got = c.get(f"/api/meal-plans/{plan['id']}").get_json()
assert [(x["date"], x["slot"]) for x in got["open_cells"]] == [("2026-12-20", "dinner"), ("2026-12-22", "dinner")]
assert got["open_cells"][0]["weekday"] == "Sunday"
assert {x["title"] for x in got["recipes"]} == {"Chili", "Tacos", "Lasagne"}
assert {m["title"] for m in got["recent_meals"]} == {"Chili", "Leftovers"}
assert got["criteria"]["notes"] == "No fish"
print("2 ok: the request is saved and sent, and lists the empty cells, recipes and recent meals")

# --- Hermes answers ----------------------------------------------------------------------------------------------
r = c.post(f"/api/meal-plans/{plan['id']}/suggestions", json={"meals": [
    {"date": "2026-12-20", "slot": "dinner", "recipe_id": chili},       # eaten lately
    {"date": "2026-12-21", "slot": "dinner", "recipe_id": tacos},       # already has dinner
    {"date": "2026-12-22", "slot": "dinner", "title": "Pizza night"},   # not from the box
]})
assert r.status_code == 400 and len(r.get_json()["skipped"]) == 3, r.get_json()
assert c.get("/api/meal-plans/latest").get_json()["status"] == "sent"  # can try again

r = c.post(f"/api/meal-plans/{plan['id']}/suggestions", json={"note": "Kept it quick", "meals": [
    {"date": "2026-12-20", "slot": "dinner", "recipe_id": tacos, "title": "ignored"},
    {"date": "2026-12-22", "slot": "dinner", "recipe_id": tacos},       # a repeat
    {"date": "2026-12-22", "slot": "dinner", "recipe_id": lasagne},
    {"date": "2026-12-22", "slot": "dinner", "recipe_id": 999},
]})
assert r.status_code == 200, r.get_json()
body = r.get_json()
assert [(m["date"], m["title"], m["suggested"]) for m in body["added"]] == [
    ("2026-12-20", "Tacos", True), ("2026-12-22", "Lasagne", True)], body
assert len(body["skipped"]) == 2
latest = c.get("/api/meal-plans/latest").get_json()
assert latest["status"] == "done" and latest["suggested"] == 2 and latest["message"] == "Kept it quick", latest
assert c.post(f"/api/meal-plans/{plan['id']}/suggestions",
              json={"meals": [{"date": "2026-12-20", "slot": "dinner", "title": "x"}]}).status_code == 409
print("3 ok: only empty cells asked for are filled, by the rules given; a second answer is refused")

# --- keeping and clearing ----------------------------------------------------------------------------------------
meals = c.get("/api/meals?start=2026-12-20&end=2026-12-26").get_json()
suggested = [m for m in meals if m["suggested"]]
assert len(suggested) == 2
r = c.patch(f"/api/meals/{suggested[0]['id']}", json={})
assert r.status_code == 200 and r.get_json()["suggested"] is False
assert c.post("/api/meals/suggestions/clear", json={"start": "2026-12-20", "end": "2026-12-26"}).get_json() == {
    "removed": 1}
meals = c.get("/api/meals?start=2026-12-20&end=2026-12-26").get_json()
assert [m["title"] for m in meals] == ["Tacos", "Leftovers"] and not any(m["suggested"] for m in meals)
assert c.post("/api/meals/suggestions/keep", json={"start": "2026-12-26", "end": "2026-12-20"}).status_code == 400
print("4 ok: a suggestion changed is kept; clear removes only suggestions")

# --- new ideas, problems, replaced and stale requests ------------------------------------------------------------
r = c.post("/api/meal-plans", json={**ask, "recipes_only": False, "slots": ["lunch"]})
first = r.get_json()["id"]
second = c.post("/api/meal-plans", json={**ask, "recipes_only": False, "slots": ["lunch"]}).get_json()["id"]
assert c.post(f"/api/meal-plans/{first}/suggestions",
              json={"meals": [{"date": "2026-12-20", "slot": "lunch", "title": "Soup"}]}).status_code == 409
r = c.post(f"/api/meal-plans/{second}/suggestions",
           json={"meals": [{"date": "2026-12-20", "slot": "lunch", "title": "Soup"}]})
assert r.status_code == 200 and r.get_json()["added"][0]["recipe_id"] is None

third = c.post("/api/meal-plans", json={**ask, "slots": ["breakfast"]}).get_json()["id"]
r = c.post(f"/api/meal-plans/{third}/problem", json={"message": "No breakfast recipes"})
assert r.get_json()["status"] == "failed" and r.get_json()["message"] == "No breakfast recipes"

fourth = c.post("/api/meal-plans", json={**ask, "slots": ["breakfast"]}).get_json()["id"]
db = get_db()
db.execute("UPDATE meal_plan_requests SET created_at=datetime('now', '-1 hour') WHERE id=?", (fourth,))
db.commit()
db.close()
latest = c.get("/api/meal-plans/latest").get_json()
assert latest["status"] == "failed" and "in time" in latest["message"], latest

hermes_status[0] = 404
r = c.post("/api/meal-plans", json={**ask, "slots": ["breakfast"]})
assert r.status_code == 502 and "refused" in r.get_json()["error"]
assert c.get("/api/meal-plans/latest").get_json()["status"] == "failed"
print("5 ok: new ideas allowed when asked; replaced, reported and stale requests end; Hermes refusing is said")
print("ALL PASSED")
