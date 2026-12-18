"""Sleep slideshow: the folder and speed are saved, photos in every folder under it are found (thumbnail and hidden
folders skipped), and only image files from inside the folder are served."""
import os
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # VanillaJs
sys.path.insert(0, ROOT)
tmp = tempfile.mkdtemp()
# Set before app.py loads .env, which never overrides what is already set
os.environ["CALENDAR_DB_PATH"] = os.path.join(tmp, "test.db")
os.environ["FLASK_SECRET_KEY"] = "test"
from cryptography.fernet import Fernet  # noqa: E402
os.environ.setdefault("TOKEN_ENCRYPTION_KEY", Fernet.generate_key().decode())

import app as appmod  # noqa: E402
from blueprints import slideshow  # noqa: E402

c = appmod.app.test_client()


def make(path, data=b"img"):
    full = os.path.join(photos_dir, *path.split("/"))
    os.makedirs(os.path.dirname(full), exist_ok=True)
    with open(full, "wb") as f:
        f.write(data)


photos_dir = os.path.join(tmp, "Family Photos")
make("top.jpg", b"top")
make("2024/Summer trip/beach.JPEG")
make("2024/Summer trip/notes.txt")
make("2025/Christmas/tree #1.png")
make("2025/Christmas/@eaDir/tree #1.png/SYNOPHOTO_THUMB_XL.jpg")
make("2025/.thumbnails/small.jpg")
make("2025/._hidden.jpg")
make("#recycle/deleted.jpg")
with open(os.path.join(tmp, "secret.jpg"), "wb") as f:
    f.write(b"outside")

# --- settings ----------------------------------------------------------------------------------------------------
r = c.get("/api/settings/slideshow").get_json()
assert r == {"folder": "", "seconds": 10, "no_repeats": True, "sleep_start": "", "sleep_end": ""}, r
r = c.get("/api/slideshow/photos").get_json()
assert r["count"] == 0 and r["photos"] == [], r
assert c.patch("/api/settings/slideshow", json={"seconds": 7}).status_code == 400
assert c.patch("/api/settings/slideshow", json={"seconds": True}).status_code == 400
assert c.patch("/api/settings/slideshow", json={"folder": 5}).status_code == 400
# Quotes from Windows' "Copy as path" are dropped
r = c.patch("/api/settings/slideshow", json={"folder": f' "{photos_dir}" ', "seconds": 30})
assert r.status_code == 200 and r.get_json()["folder"] == photos_dir and r.get_json()["seconds"] == 30, r.get_json()
print("1 ok: the folder and speed are saved and checked")

# --- the auto sleep window ---------------------------------------------------------------------------------------
r = c.patch("/api/settings/slideshow", json={"sleep_start": "23:00", "sleep_end": "06:00"}).get_json()
assert (r["sleep_start"], r["sleep_end"], r["folder"]) == ("23:00", "06:00", photos_dir), r
assert c.patch("/api/settings/slideshow", json={"sleep_start": "24:00"}).status_code == 400
assert c.patch("/api/settings/slideshow", json={"sleep_end": "6am"}).status_code == 400
assert c.patch("/api/settings/slideshow", json={"sleep_end": None}).status_code == 400
assert c.patch("/api/settings/slideshow", json={"sleep_end": "23:00"}).status_code == 400  # same as the start
r = c.patch("/api/settings/slideshow", json={"sleep_start": ""}).get_json()
assert (r["sleep_start"], r["sleep_end"]) == ("", "06:00"), r
print("1b ok: the sleep window is saved, can be cleared, and nonsense is refused")

# --- finding photos ----------------------------------------------------------------------------------------------
r = c.get("/api/slideshow/photos").get_json()
assert r["seconds"] == 30
assert sorted(r["photos"]) == ["2024/Summer trip/beach.JPEG", "2025/Christmas/tree #1.png", "top.jpg"], r
assert r["count"] == 3
print("2 ok: photos in every folder are found; other files, thumbnails, hidden and recycled ones are not")

make("2026/new.webp")
assert c.get("/api/slideshow/photos").get_json()["count"] == 3  # the last scan is reused...
assert c.get("/api/slideshow/photos?refresh=1").get_json()["count"] == 4  # ...until asked to look again
print("3 ok: a scan is reused, and refresh walks the folder again")

old_batch = slideshow.BATCH_SIZE
slideshow.BATCH_SIZE = 2
r = c.get("/api/slideshow/photos").get_json()
assert r["count"] == 4 and len(r["photos"]) == 2, r
slideshow.BATCH_SIZE = old_batch
assert c.get("/api/slideshow/photos?count_only=1").get_json()["photos"] == []
print("4 ok: a big folder is handed out in batches; a count hands out nothing")

# --- no repeats --------------------------------------------------------------------------------------------------
slideshow.BATCH_SIZE = 3
slideshow._decks.clear()
c.get("/api/slideshow/photos?count_only=1&refresh=1")
everything = set(slideshow._scans[photos_dir][1])
assert len(everything) == 4
first = c.get("/api/slideshow/photos").get_json()["photos"]
second = c.get("/api/slideshow/photos").get_json()["photos"]
assert len(first) == 3 and len(second) == 1 and set(first) | set(second) == everything, (first, second)
third = c.get("/api/slideshow/photos").get_json()["photos"]
assert len(third) == 3 and set(third) <= everything  # every photo has been shown: a new round
print("5a ok: with no repeats, every photo is shown once before any comes again")

slideshow._decks.clear()
first = c.get("/api/slideshow/photos").get_json()["photos"]
make("2026/later.jpg")
c.get("/api/slideshow/photos?count_only=1&refresh=1")
rest = c.get("/api/slideshow/photos").get_json()["photos"]
assert "2026/later.jpg" in rest and not set(first) & set(rest), (first, rest)
print("5b ok: a photo added during a round joins the photos still to come")

assert c.patch("/api/settings/slideshow", json={"no_repeats": "yes"}).status_code == 400
assert c.patch("/api/settings/slideshow", json={"no_repeats": False}).get_json()["no_repeats"] is False
slideshow.BATCH_SIZE = 50
assert len(c.get("/api/slideshow/photos").get_json()["photos"]) == 5
slideshow.BATCH_SIZE = old_batch
print("5c ok: no repeats can be turned off")

# --- serving photos ----------------------------------------------------------------------------------------------
r = c.get("/api/slideshow/photo/top.jpg")
assert r.status_code == 200 and r.data == b"top", r.status_code
r.close()
r = c.get("/api/slideshow/photo/2025/Christmas/tree%20%231.png")
assert r.status_code == 200, r.status_code
r.close()
assert c.get("/api/slideshow/photo/2024/Summer%20trip/notes.txt").status_code == 404
assert c.get("/api/slideshow/photo/../secret.jpg").status_code == 404
assert c.get("/api/slideshow/photo/..%2Fsecret.jpg").status_code == 404
assert c.get("/api/slideshow/photo/" + os.path.join(tmp, "secret.jpg").replace("\\", "/")).status_code == 404
assert c.get("/api/slideshow/photo/missing.jpg").status_code == 404
print("6 ok: only image files from inside the folder are served")

# --- a folder that can't be reached ------------------------------------------------------------------------------
c.patch("/api/settings/slideshow", json={"folder": os.path.join(tmp, "not there")})
r = c.get("/api/slideshow/photos")
assert r.status_code == 404 and "Can't open the photo folder" in r.get_json()["error"], r.get_json()
print("7 ok: a missing folder or disconnected share says so")

print("ALL PASSED")
