"""Recipe pictures kept in the database: a saved recipe's picture is fetched and shrunk, replaced when its address
changes and deleted with the recipe; a photo a recipe is read from becomes its picture, through the review list;
switching the setting off keeps no new ones but deletes none, and switching it on catches up; pictures nothing uses
are tidied away; only public addresses are fetched. No network is used: requests is faked."""
import base64
import io
import os
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # VanillaJs
sys.path.insert(0, ROOT)
tmp = tempfile.mkdtemp()
os.environ["CALENDAR_DB_PATH"] = os.path.join(tmp, "test.db")
os.environ["FLASK_SECRET_KEY"] = "test"
os.environ["HERMES_WEBHOOK_URL"] = ""
os.environ.pop("RECIPE_FETCH_ALLOW_PRIVATE", None)
from cryptography.fernet import Fernet  # noqa: E402
os.environ.setdefault("TOKEN_ENCRYPTION_KEY", Fernet.generate_key().decode())

from PIL import Image  # noqa: E402

import app as appmod  # noqa: E402
import blueprints.meals as meals  # noqa: E402
import recipe_pictures  # noqa: E402
from db import get_db  # noqa: E402

recipe_pictures.run_in_background = False  # fetch in the request, so the test can look straight after
c = appmod.app.test_client()


def picture(width, height, mode="RGB", fmt="PNG"):
    out = io.BytesIO()
    Image.new(mode, (width, height), (200, 80, 40, 128) if mode == "RGBA" else (200, 80, 40)).save(out, fmt)
    return out.getvalue()


class FakeResponse:
    def __init__(self, status=200, body=b"", location=None):
        self.status_code = status
        self.ok = status < 400
        self.is_redirect = location is not None
        self.headers = {"Location": location} if location else {}
        self._body = body

    def iter_content(self, size):
        for i in range(0, len(self._body), size):
            yield self._body[i:i + size]

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


SITE = {
    "https://cdn.example.com/chili.png": FakeResponse(body=picture(2400, 1600, "RGBA")),
    "https://cdn.example.com/chili-new.jpg": FakeResponse(body=picture(600, 900, fmt="JPEG")),
    "https://cdn.example.com/moved.jpg": FakeResponse(301, location="https://cdn.example.com/chili-new.jpg"),
    "https://cdn.example.com/gone.jpg": FakeResponse(404),
    "https://cdn.example.com/not-a-picture.jpg": FakeResponse(body=b"<html>nope</html>"),
}
fetched = []


def fake_get(url, **kwargs):
    fetched.append(url)
    return SITE[url]


real_check_url = recipe_pictures.check_url
recipe_pictures.requests.get = fake_get
recipe_pictures.check_url = lambda url: None if url.startswith("https://cdn.example.com/") else real_check_url(url)


def images():
    db = get_db()
    try:
        return {r["id"]: r["from_url"] for r in db.execute("SELECT id, from_url FROM recipe_images")}
    finally:
        db.close()


# --- shrinking ----------------------------------------------------------------------------------------------------
small = Image.open(io.BytesIO(recipe_pictures.shrink(picture(2400, 1600, "RGBA"))))
assert small.format == "JPEG" and small.size == (800, 533), (small.format, small.size)
tiny = Image.open(io.BytesIO(recipe_pictures.shrink(picture(300, 200))))
assert tiny.size == (300, 200)  # never made bigger
try:
    recipe_pictures.shrink(b"not a picture")
    raise AssertionError("a file that isn't a picture was kept")
except recipe_pictures.PictureError:
    pass
print("1 ok: pictures are shrunk to 800 pixels as JPEGs, and files that aren't pictures refused")

# --- a saved recipe's picture -------------------------------------------------------------------------------------
assert c.get("/api/settings/recipes").get_json() == {"keep_pictures": True, "saved_pictures": 0, "saved_bytes": 0}
r = c.post("/api/recipes", json={"title": "Chili", "image_url": "https://cdn.example.com/chili.png"})
assert r.status_code == 201, r.get_json()
chili = c.get(f"/api/recipes/{r.get_json()['id']}").get_json()
assert chili["image_id"] and images() == {chili["image_id"]: "https://cdn.example.com/chili.png"}, chili
r = c.get(f"/api/recipe-images/{chili['image_id']}")
assert r.status_code == 200 and r.mimetype == "image/jpeg" and "immutable" in r.headers["Cache-Control"]
assert Image.open(io.BytesIO(r.data)).size == (800, 533)
assert c.get("/api/recipe-images/999").status_code == 404
status = c.get("/api/settings/recipes").get_json()
assert status["saved_pictures"] == 1 and status["saved_bytes"] == len(r.data), status
# Saved again unchanged: nothing fetched
fetched.clear()
c.patch(f"/api/recipes/{chili['id']}", json={"notes": "Spicy", "image_id": chili["image_id"]})
assert fetched == []
# Saved from a form opened before the picture was fetched (no image_id): the picture stays
c.patch(f"/api/recipes/{chili['id']}", json={"notes": "Hot", "image_id": None,
                                              "image_url": "https://cdn.example.com/chili.png"})
assert c.get(f"/api/recipes/{chili['id']}").get_json()["image_id"] == chili["image_id"] and fetched == []
print("2 ok: a saved recipe's picture is fetched, shrunk, kept and served")

# --- a new address replaces it (redirects followed); a recipe that is deleted takes its picture ----------------
old_id = chili["image_id"]
c.patch(f"/api/recipes/{chili['id']}",
        json={"image_url": "https://cdn.example.com/moved.jpg", "image_id": old_id})
chili = c.get(f"/api/recipes/{chili['id']}").get_json()
assert chili["image_id"] != old_id and old_id not in images(), (chili, images())
assert fetched[-2:] == ["https://cdn.example.com/moved.jpg", "https://cdn.example.com/chili-new.jpg"], fetched
assert Image.open(io.BytesIO(c.get(f"/api/recipe-images/{chili['image_id']}").data)).size == (533, 800)
c.delete(f"/api/recipes/{chili['id']}")
assert images() == {}
print("3 ok: a changed address replaces the picture, and deleting the recipe deletes it")

# --- pictures that can't be kept -------------------------------------------------------------------------------
for url in ("https://cdn.example.com/gone.jpg", "https://cdn.example.com/not-a-picture.jpg"):
    r = c.post("/api/recipes", json={"title": "Lost " + url[-12:], "image_url": url})
    assert r.status_code == 201 and r.get_json()["image_id"] is None
    assert c.get(f"/api/recipes/{r.get_json()['id']}").get_json()["image_id"] is None
fetched.clear()
recipe_pictures.fetch_missing()
assert fetched == []  # not tried again straight away
fetched.clear()
r = c.post("/api/recipes", json={"title": "Private", "image_url": "http://127.0.0.1/x.jpg"})
assert r.status_code == 201 and fetched == [] and images() == {}
print("4 ok: a missing picture or one that isn't a picture leaves the recipe as it is; private addresses aren't fetched")

# --- a recipe read from a photo keeps the photo ------------------------------------------------------------------
meals.recipe_from_image = lambda image: {"title": "Grandma's pie", "ingredients": ["apples"], "steps": [],
                                         "image_url": None}
photo = base64.b64encode(picture(1600, 1200, fmt="JPEG")).decode()
draft = c.post("/api/recipes/from-image", json={"image": photo}).get_json()["recipe"]
assert draft["image_id"] and images() == {draft["image_id"]: None}, draft
pending = c.post("/api/pending-recipes", json={"recipe": draft, "source": "photo"}).get_json()
assert pending["recipe"]["image_id"] == draft["image_id"]
# Discarding it deletes the photo
c.delete(f"/api/pending-recipes/{pending['id']}")
assert images() == {}
# Saving it keeps it
draft = c.post("/api/recipes/from-image", json={"image": photo}).get_json()["recipe"]
pending = c.post("/api/pending-recipes", json={"recipe": draft, "source": "photo"}).get_json()
r = c.post("/api/recipes", json={**pending["recipe"], "source": "photo", "pending_id": pending["id"]})
pie = r.get_json()
assert r.status_code == 201 and pie["image_id"] == draft["image_id"] and draft["image_id"] in images(), pie
# A photo isn't replaced by a picture address
c.patch(f"/api/recipes/{pie['id']}", json={"image_url": "https://cdn.example.com/chili-new.jpg"})
assert c.get(f"/api/recipes/{pie['id']}").get_json()["image_id"] == pie["image_id"]
# A bad image_id is refused; one gone meanwhile is dropped
assert c.post("/api/recipes", json={"title": "X", "image_id": "seven"}).status_code == 400
assert c.post("/api/recipes", json={"title": "X", "image_id": 999}).get_json()["image_id"] is None
print("5 ok: a photo's recipe keeps the photo through the review list; discarding it deletes it")

# --- tidying --------------------------------------------------------------------------------------------------
draft = c.post("/api/recipes/from-image", json={"image": photo}).get_json()["recipe"]  # read, never saved
assert recipe_pictures.prune_orphans() == 0  # too new: its form may still be open
db = get_db()
db.execute("UPDATE recipe_images SET created_at = datetime('now', '-2 days')")
db.commit()
db.close()
assert recipe_pictures.prune_orphans() == 1 and draft["image_id"] not in images() and pie["image_id"] in images()
print("6 ok: pictures nothing uses are deleted after a day; used ones stay")

# --- the setting ---------------------------------------------------------------------------------------------
assert c.patch("/api/settings/recipes", json={"keep_pictures": "no"}).status_code == 400
r = c.patch("/api/settings/recipes", json={"keep_pictures": False})
assert r.status_code == 200 and r.get_json()["keep_pictures"] is False and r.get_json()["saved_pictures"] == 1
assert c.post("/api/recipes/from-image", json={"image": photo}).get_json()["recipe"]["image_id"] is None
fetched.clear()
soup = c.post("/api/recipes", json={"title": "Soup", "image_url": "https://cdn.example.com/chili.png"}).get_json()
assert fetched == [] and c.get(f"/api/recipes/{soup['id']}").get_json()["image_id"] is None
assert pie["image_id"] in images()  # switching off deletes nothing
r = c.patch("/api/settings/recipes", json={"keep_pictures": True})
assert c.get(f"/api/recipes/{soup['id']}").get_json()["image_id"], "switching on fetches what is missing"
assert "https://cdn.example.com/gone.jpg" in fetched  # ... and tries the failed ones again
print("7 ok: switched off, no new pictures are kept and none deleted; switched on, the missing ones are fetched")

# --- a photo added in the form (kept even with the setting off) ---------------------------------------------
assert c.post("/api/recipe-images", json={"image": "not base64!"}).status_code == 400
assert c.post("/api/recipe-images", json={"image": base64.b64encode(bytes([0xFF, 0xD8]) + b"junk").decode()}).status_code == 400
c.patch("/api/settings/recipes", json={"keep_pictures": False})
r = c.post("/api/recipe-images", json={"image": photo})
assert r.status_code == 201, r.get_json()
added = r.get_json()["image_id"]
assert Image.open(io.BytesIO(c.get(f"/api/recipe-images/{added}").data)).size == (800, 600)
toast = c.post("/api/recipes", json={"title": "Toast", "image_id": added}).get_json()
assert toast["image_id"] == added
# Changed for another photo: the first one goes
again = c.post("/api/recipe-images", json={"image": photo}).get_json()["image_id"]
c.patch(f"/api/recipes/{toast['id']}", json={"image_id": again})
assert added not in images() and again in images()
# Removed (and a web picture removed too, with its address)
c.patch(f"/api/recipes/{toast['id']}", json={"image_id": None, "image_url": None})
assert c.get(f"/api/recipes/{toast['id']}").get_json()["image_id"] is None and again not in images()
c.patch("/api/settings/recipes", json={"keep_pictures": True})
soup = c.get(f"/api/recipes/{soup['id']}").get_json()
c.patch(f"/api/recipes/{soup['id']}", json={"image_id": None, "image_url": None})
assert c.get(f"/api/recipes/{soup['id']}").get_json()["image_id"] is None
assert c.get("/api/settings/setup").get_json()["wall_display"] is False  # not running as the Pi's service
print("8 ok: a photo added in the form is kept, replaced and removed; the test server isn't a wall display")

print("ALL PASSED")
