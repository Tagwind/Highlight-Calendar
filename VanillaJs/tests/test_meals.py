"""Meals: recipes are saved, changed and deleted; meals are planned by day and slot (with or without a recipe) and
outlive a deleted recipe; recipes are read from a page's schema.org data, from its text by the AI, and from a photo;
and only public web pages are fetched. No network is used: requests is faked."""
import base64
import json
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
os.environ.pop("RECIPE_FETCH_ALLOW_PRIVATE", None)
from cryptography.fernet import Fernet  # noqa: E402
os.environ.setdefault("TOKEN_ENCRYPTION_KEY", Fernet.generate_key().decode())

import app as appmod  # noqa: E402
import ai_event_pipeline  # noqa: E402
import recipe_import  # noqa: E402

c = appmod.app.test_client()

# --- recipes -----------------------------------------------------------------------------------------------------
r = c.post("/api/recipes", json={
    "title": "  Pancakes ", "ingredients": ["2 eggs", "  ", "1 cup   flour"], "steps": ["Mix", "Fry"],
    "servings": "4", "prep_minutes": 10, "cook_minutes": 15,
})
assert r.status_code == 201, r.get_json()
pancakes = r.get_json()
assert pancakes["title"] == "Pancakes" and pancakes["ingredients"] == ["2 eggs", "1 cup flour"], pancakes
assert pancakes["source"] == "manual" and pancakes["image_url"] is None
for bad in ({"title": ""}, {"title": "X", "ingredients": "eggs"}, {"title": "X", "prep_minutes": -1},
            {"title": "X", "prep_minutes": "ten"}, {"title": "X", "source_url": "javascript:alert(1)"},
            {"title": "X", "source": "fax"}, {"title": "X" * 201}):
    assert c.post("/api/recipes", json=bad).status_code == 400, bad
c.post("/api/recipes", json={"title": "apple crumble", "source": "email", "source_detail": "Grandma"})
assert [x["title"] for x in c.get("/api/recipes").get_json()] == ["apple crumble", "Pancakes"]

r = c.patch(f"/api/recipes/{pancakes['id']}", json={"servings": "6", "notes": "Add blueberries"})
assert r.status_code == 200 and r.get_json()["servings"] == "6" and r.get_json()["title"] == "Pancakes"
assert c.patch(f"/api/recipes/{pancakes['id']}", json={"title": " "}).status_code == 400
assert c.patch("/api/recipes/999", json={"notes": "x"}).status_code == 404
# Sections of the recipe box
assert pancakes["category"] is None
r = c.patch(f"/api/recipes/{pancakes['id']}", json={"category": "breakfast"})
assert r.status_code == 200 and r.get_json()["category"] == "breakfast", r.get_json()
assert c.patch(f"/api/recipes/{pancakes['id']}", json={"category": "brunch"}).status_code == 400
assert c.post("/api/recipes", json={"title": "X", "category": "Dessert"}).status_code == 400  # ours, as given
assert c.get(f"/api/recipes/{pancakes['id']}").get_json()["category"] == "breakfast"
r = c.patch(f"/api/recipes/{pancakes['id']}", json={"category": None})
assert r.status_code == 200 and r.get_json()["category"] is None
c.patch(f"/api/recipes/{pancakes['id']}", json={"category": "breakfast"})
print("1 ok: recipes are saved, listed by name, changed, put in sections, and bad ones refused")

# --- meals -------------------------------------------------------------------------------------------------------
r = c.post("/api/meals", json={"date": "2026-12-14", "slot": "breakfast", "recipe_id": pancakes["id"]})
assert r.status_code == 201, r.get_json()
breakfast = r.get_json()
assert breakfast["title"] == "Pancakes" and breakfast["recipe_id"] == pancakes["id"], breakfast  # from the recipe
c.post("/api/meals", json={"date": "2026-12-14", "slot": "dinner", "title": "Tacos"})
c.post("/api/meals", json={"date": "2026-12-14", "slot": "dinner", "title": "Salad"})
c.post("/api/meals", json={"date": "2026-12-21", "slot": "lunch", "title": "Next week"})
for bad in ({"date": "2026-12-14", "slot": "dinner"}, {"date": "Monday", "slot": "dinner", "title": "X"},
            {"date": "2026-12-14", "slot": "brunch", "title": "X"},
            {"date": "2026-12-14", "slot": "lunch", "recipe_id": 999}):
    assert c.post("/api/meals", json=bad).status_code == 400, bad

week = c.get("/api/meals?start=2026-12-13&end=2026-12-19").get_json()
assert [(m["slot"], m["title"]) for m in week] == [("breakfast", "Pancakes"), ("dinner", "Tacos"), ("dinner", "Salad")]
assert c.get("/api/meals?start=2026-12-19&end=2026-12-13").status_code == 400
assert c.get("/api/meals?start=2026-01-01&end=2026-12-31").status_code == 400
assert c.get("/api/meals").status_code == 400

r = c.patch(f"/api/meals/{breakfast['id']}", json={"date": "2026-12-15", "slot": "lunch"})
assert r.status_code == 200 and (r.get_json()["date"], r.get_json()["slot"]) == ("2026-12-15", "lunch")
assert c.patch(f"/api/meals/{breakfast['id']}", json={"title": ""}).status_code == 400
print("2 ok: meals are planned by day and slot, take a recipe's name, are listed by week, and move")

# Deleting a recipe takes its meals off the plan (one in another week too), and leaves the rest
other_week = c.post("/api/meals", json={"date": "2026-12-28", "slot": "breakfast",
                                        "recipe_id": pancakes["id"]}).get_json()
r = c.delete(f"/api/recipes/{pancakes['id']}")
assert r.status_code == 200 and r.get_json()["meals_removed"] == 2, r.get_json()
week = c.get("/api/meals?start=2026-12-13&end=2026-12-19").get_json()
assert breakfast["id"] not in [m["id"] for m in week], week
assert [m["title"] for m in week] == ["Tacos", "Salad"], week
assert other_week["id"] not in [m["id"] for m in c.get("/api/meals?start=2026-12-27&end=2026-12-31").get_json()]
assert c.delete(f"/api/recipes/{pancakes['id']}").status_code == 404
tacos = next(m for m in week if m["title"] == "Tacos")
assert c.delete(f"/api/meals/{tacos['id']}").status_code == 200
assert c.delete(f"/api/meals/{tacos['id']}").status_code == 404
print("3 ok: deleting a recipe takes its meals off the plan, and meals are deleted")

# --- reading recipes from pages ----------------------------------------------------------------------------------
LD_PAGE = """<!doctype html><html><head><title>Best Chili | Site</title>
<meta property="og:image" content="/img/og.jpg">
<script type="application/ld+json">{"@context": "https://schema.org", "@graph": [
  {"@type": "WebPage", "name": "Best Chili"},
  {"@type": ["Recipe"], "name": "Best Chili &amp; Beans", "description": "<p>Hearty.</p>",
   "recipeCategory": ["Main Course", "Soup"],
   "recipeIngredient": ["1 lb beef", "2 cans beans"], "recipeYield": ["6", "6 servings"],
   "prepTime": "PT15M", "cookTime": "PT1H30M", "image": {"url": "https://cdn.example.com/chili.jpg"},
   "recipeInstructions": [
     {"@type": "HowToSection", "name": "Brown", "itemListElement": [{"@type": "HowToStep", "text": "1. Brown the beef."}]},
     {"@type": "HowToStep", "text": "Add the beans and simmer."}]}
]}</script></head><body><p>Lots of chatter.</p></body></html>"""

draft = recipe_import.recipe_from_html(LD_PAGE, "https://example.com/chili")
assert draft == {
    "title": "Best Chili & Beans", "description": "Hearty.", "ingredients": ["1 lb beef", "2 cans beans"],
    "steps": ["Brown:", "Brown the beef.", "Add the beans and simmer."], "category": "dinner",
    "servings": "6 servings",
    "prep_minutes": 15, "cook_minutes": 90, "image_url": "https://cdn.example.com/chili.jpg", "image_id": None,
    "source_url": "https://example.com/chili", "notes": None,
}, draft

text_steps = recipe_import.recipe_from_json_ld(['{"@type": "Recipe", "name": "Toast", "totalTime": "PT5M", '
                                                '"recipeInstructions": "<p>Toast the bread.</p><p>Butter it.</p>"}'])
assert text_steps["steps"] == ["Toast the bread.", "Butter it."] and text_steps["cook_minutes"] == 5, text_steps
assert recipe_import.recipe_from_json_ld(["not json", '{"@type": "Article"}']) is None
# What sites call a recipe, to a section: whole words, so pancakes aren't cake and a starter isn't a tart
for given, section in (("Dessert", "dessert"), ("Pancakes", "breakfast"), ("Starter", "snack"),
                       ("Lunch, Sandwiches", "lunch"), ("Main Course", "dinner"), ("Side Dish", None),
                       (["Dinner Party", "Dessert"], "dessert"), ("snack", "snack"), (42, None)):
    assert recipe_import.category_from(given) == section, (given, recipe_import.category_from(given))
print("4 ok: a page's schema.org recipe is read: sections, HTML, durations, yields and images")


class FakeResponse:
    def __init__(self, status=200, body=None, headers=None, text=None):
        self.status_code = status
        self.ok = status < 400
        self._body = body
        self.text = text if text is not None else json.dumps(body)
        self.headers = headers or {}
        self.is_redirect = status in (301, 302, 303, 307, 308)
        self.encoding = "utf-8"

    def json(self):
        return self._body

    def iter_content(self, size):
        yield self.text.encode()

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


ollama_calls = []


def ollama_answers(recipe):
    def fake_post(url, json=None, timeout=None):
        ollama_calls.append(json)
        return FakeResponse(200, {"message": {"content": __import__("json").dumps(recipe)}})
    ai_event_pipeline.requests.post = fake_post


pages = {}
sent_headers = []


def fake_get(url, **kwargs):
    assert kwargs.get("allow_redirects") is False, "redirects must be followed by hand"
    sent_headers.append(kwargs.get("headers") or {})
    status, headers, text = pages[url]
    return FakeResponse(status, headers=headers, text=text)


recipe_import.requests.get = fake_get
HTML = {"Content-Type": "text/html; charset=utf-8"}

# Public addresses only, redirects included. IP literals need no DNS.
pages["http://93.184.216.34/chili"] = (200, HTML, LD_PAGE)
r = c.post("/api/recipes/from-url", json={"url": "http://93.184.216.34/chili"})
assert r.status_code == 200 and r.get_json()["recipe"]["title"] == "Best Chili & Beans", r.get_json()
for private in ("http://127.0.0.1/x", "http://192.168.1.10/x", "http://10.0.0.1/x", "http://169.254.169.254/x",
                "http://[::1]/x", "ftp://93.184.216.34/x", "chili", ""):
    r = c.post("/api/recipes/from-url", json={"url": private})
    assert r.status_code == 400, (private, r.get_json())
pages["http://93.184.216.34/sneaky"] = (302, {"Location": "http://192.168.1.1/admin"}, "")
r = c.post("/api/recipes/from-url", json={"url": "http://93.184.216.34/sneaky"})
assert r.status_code == 400 and "private" in r.get_json()["error"], r.get_json()
pages["http://93.184.216.34/moved"] = (301, {"Location": "/chili"}, "")
assert c.post("/api/recipes/from-url", json={"url": "http://93.184.216.34/moved"}).status_code == 200
pages["http://93.184.216.34/blocked"] = (403, HTML, "")
r = c.post("/api/recipes/from-url", json={"url": "http://93.184.216.34/blocked"})
assert r.status_code == 422 and "wouldn't let" in r.get_json()["error"], r.get_json()
# Cloudflare's "checking your browser" page is a refusal too, whatever its status
pages["http://93.184.216.34/challenge"] = (503, {**HTML, "cf-mitigated": "challenge"}, "<html>Just a moment</html>")
r = c.post("/api/recipes/from-url", json={"url": "http://93.184.216.34/challenge"})
assert r.status_code == 422 and "wouldn't let" in r.get_json()["error"], r.get_json()
# Asked for as the app (bot checks challenge a request pretending to be a browser), never anonymously
assert all("HighlightCalendar" in h["User-Agent"] and h.get("Accept-Language") for h in sent_headers), sent_headers[-1]
pages["http://93.184.216.34/file.pdf"] = (200, {"Content-Type": "application/pdf"}, "%PDF")
assert c.post("/api/recipes/from-url", json={"url": "http://93.184.216.34/file.pdf"}).status_code == 400
assert not ollama_calls
print("5 ok: only public pages are fetched, redirects are checked, and refusals are explained")

# A page without recipe data: its text goes to the AI
plain = "<html><head><title>Nan's soup</title></head><body><nav>Home</nav><h1>Nan's soup</h1>" + \
    "<p>" + "Some story about soup. " * 10 + "</p><ul><li>1 onion</li><li>1 L stock</li></ul>" + \
    "<script>var x = 'not text';</script></body></html>"
pages["http://93.184.216.34/soup"] = (200, HTML, plain)
ollama_answers({"title": "Nan's soup", "description": None, "servings": "4", "prep_minutes": 5,
                "cook_minutes": 30, "ingredients": ["1 onion", "1 L stock"], "steps": ["1) Chop.", "Simmer."],
                "notes": None})
r = c.post("/api/recipes/from-url", json={"url": "http://93.184.216.34/soup"})
assert r.status_code == 200, r.get_json()
soup = r.get_json()["recipe"]
assert soup["steps"] == ["Chop.", "Simmer."] and soup["source_url"] == "http://93.184.216.34/soup", soup
prompt = ollama_calls[-1]["messages"][0]["content"]
assert "1 onion" in prompt and "not text" not in prompt and "images" not in ollama_calls[-1]["messages"][0]
assert ollama_calls[-1]["format"] == recipe_import.RECIPE_SCHEMA

ollama_answers({"title": "", "description": None, "servings": None, "prep_minutes": None, "cook_minutes": None,
                "ingredients": [], "steps": [], "notes": None})
r = c.post("/api/recipes/from-url", json={"url": "http://93.184.216.34/soup"})
assert r.status_code == 422 and "No recipe" in r.get_json()["error"], r.get_json()
print("6 ok: a page without recipe data is read by the AI, and one with no recipe says so")

# Recipe data as microdata (no JSON-LD): recipe-scrapers reads it, with no AI
MICRODATA = """<html><head><title>Flapjacks</title></head><body>
<div itemscope itemtype="https://schema.org/Recipe">
  <h1 itemprop="name">Oat flapjacks</h1>
  <meta itemprop="prepTime" content="PT10M"><meta itemprop="cookTime" content="PT25M">
  <span itemprop="recipeYield">12 squares</span><meta itemprop="recipeCategory" content="Snacks">
  <ul><li itemprop="recipeIngredient">250 g oats</li><li itemprop="recipeIngredient">125 g butter</li></ul>
  <ol itemprop="recipeInstructions"><li>Melt the butter.</li><li>Stir in the oats and bake.</li></ol>
</div></body></html>"""
pages["http://93.184.216.34/flapjacks"] = (200, HTML, MICRODATA)
calls_before = len(ollama_calls)
r = c.post("/api/recipes/from-url", json={"url": "http://93.184.216.34/flapjacks"})
assert r.status_code == 200, r.get_json()
flapjacks = r.get_json()["recipe"]
assert flapjacks["title"] == "Oat flapjacks" and flapjacks["ingredients"] == ["250 g oats", "125 g butter"], flapjacks
assert flapjacks["steps"] and flapjacks["prep_minutes"] == 10 and flapjacks["cook_minutes"] == 25, flapjacks
assert flapjacks["category"] == "snack", flapjacks
assert len(ollama_calls) == calls_before, "microdata needs no AI"

# The AI is given the page's main part, without menus, sidebars and comments
BLOG = ("<html><head><title>Stew</title></head><body class='comments-open'><header>Site menu</header>"
        "<aside>Popular: brownies</aside><main><article><header><h1>Winter stew</h1></header>"
        "<p>" + "A long story about winter. " * 20 + "</p><ul><li>2 carrots</li><li>500 g beef</li></ul>"
        "<div id='comments'><ol class='comment-list'><li>Loved it! Added chilli.</li></ol></div>"
        "</article></main><footer>Copyright</footer></body></html>")
pages["http://93.184.216.34/stew"] = (200, HTML, BLOG)
ollama_answers({"title": "Winter stew", "description": None, "servings": None, "prep_minutes": None,
                "cook_minutes": None, "ingredients": ["2 carrots", "500 g beef"], "steps": ["Stew."], "notes": None})
assert c.post("/api/recipes/from-url", json={"url": "http://93.184.216.34/stew"}).status_code == 200
prompt = ollama_calls[-1]["messages"][0]["content"]
assert "Winter stew" in prompt and "2 carrots" in prompt, prompt
for left_out in ("Site menu", "brownies", "Added chilli", "Copyright"):
    assert left_out not in prompt, left_out
print("6b ok: microdata is read without the AI, and the AI gets only the page's main part")

# Text copied from a page the app couldn't open
ollama_answers({"title": "Lemon bars", "description": None, "servings": None, "prep_minutes": None,
                "cook_minutes": None, "ingredients": ["3 lemons"], "steps": ["Bake."], "category": "dessert",
                "notes": None})
r = c.post("/api/recipes/from-text", json={"text": "Lemon bars\n3 lemons\nBake.", "url": "https://example.com/bars"})
assert r.status_code == 200, r.get_json()
assert r.get_json()["recipe"]["source_url"] == "https://example.com/bars", r.get_json()
assert r.get_json()["recipe"]["category"] == "dessert", r.get_json()
assert ollama_calls[-1]["format"]["properties"]["category"]["enum"][:5] == list(recipe_import.RECIPE_CATEGORIES)
assert "3 lemons" in ollama_calls[-1]["messages"][0]["content"]
r = c.post("/api/recipes/from-text", json={"text": "Lemon bars", "url": "javascript:alert(1)"})
assert r.status_code == 200 and r.get_json()["recipe"]["source_url"] is None, r.get_json()
for bad in ({}, {"text": "   "}, {"text": 42}):
    assert c.post("/api/recipes/from-text", json=bad).status_code == 400, bad
ollama_answers({"title": "", "description": None, "servings": None, "prep_minutes": None, "cook_minutes": None,
                "ingredients": [], "steps": [], "notes": None})
r = c.post("/api/recipes/from-text", json={"text": "Our trip to the beach"})
assert r.status_code == 422 and "No recipe" in r.get_json()["error"], r.get_json()
print("6c ok: pasted text is read by the AI, keeping where it came from")

# --- reading recipes from photos ---------------------------------------------------------------------------------
JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 64
ollama_answers({"title": "Grandma's cookies", "description": None, "servings": "Makes 24", "prep_minutes": None,
                "cook_minutes": 12, "ingredients": ["1 cup butter"], "steps": ["Bake."], "notes": None})
r = c.post("/api/recipes/from-image", json={"image": base64.b64encode(JPEG).decode()})
assert r.status_code == 200 and r.get_json()["recipe"]["title"] == "Grandma's cookies", r.get_json()
assert ollama_calls[-1]["messages"][0]["images"], "the photo is sent"
assert c.post("/api/recipes/from-image", json={"image": "not base64!"}).status_code == 400
assert c.post("/api/recipes/from-image", json={}).status_code == 400


def unreachable(*a, **k):
    raise ai_event_pipeline.requests.ConnectionError()


ai_event_pipeline.requests.post = unreachable
r = c.post("/api/recipes/from-image", json={"image": base64.b64encode(JPEG).decode()})
assert r.status_code == 500 and "Ollama" in r.get_json()["error"], r.get_json()
# Nothing read is saved until the form saves it
assert [x["title"] for x in c.get("/api/recipes").get_json()] == ["apple crumble"]
print("7 ok: a photo is read by the AI into a draft, nothing is saved, and failures are explained")

print("ALL PASSED")
