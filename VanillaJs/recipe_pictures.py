"""Recipe pictures kept in the database, so they are in the nightly backups and outlive a site that takes its
picture down (the recipe_images table, db.py _v24_recipe_images).

Settings > General > Recipes > "Keep recipe pictures" (app_settings.keep_recipe_pictures, on unless set to '0'):

  * A recipe saved with a picture address (image_url) has the picture downloaded in the background, shrunk to
    MAX_SIDE pixels and kept as a JPEG; recipes.image_id points at it. The address stays as well. When the address
    changes, the new picture replaces the old one.
  * A recipe read from a photo (POST /api/recipes/from-image) keeps a shrunk copy of that photo as its picture: the
    draft comes back with image_id, which the review list and the saved recipe carry on.
  * Switching it on also fetches the pictures of the recipes already in the box. So does a catch-up run soon after
    the app starts and once a day (fetch_missing), for pictures that couldn't be fetched before (no internet).
  * Switching it off stops keeping new ones. The pictures already kept stay, so nothing disappears.

A picture no recipe or draft points at any more is deleted when its recipe is deleted or its picture replaced, and
the daily tidy (prune_orphans) deletes ones never used (a photo read but never saved) after a day.

    GET   /api/recipe-images/<id>     the picture (a JPEG; an id's picture never changes, so it is cached for good)
    POST  /api/recipe-images          {image: base64 JPEG or PNG}: a photo added to a recipe in its form (a phone's
                                      camera or library). Kept whatever the setting says: there is no web picture
                                      to fall back on. Answers {image_id}, which the recipe is then saved with
    GET   /api/settings/recipes       {keep_pictures, saved_pictures, saved_bytes}
    PATCH /api/settings/recipes       {keep_pictures}
"""
import io
import json
import logging
import threading
import time
from urllib.parse import urljoin

import requests
from flask import Blueprint, Response, jsonify

from api_utils import json_object
from changes import publish
from db import get_db
from recipe_import import FETCH_TIMEOUT_SECONDS, MAX_REDIRECTS, RecipeImportError, check_url

logger = logging.getLogger(__name__)
recipe_pictures_bp = Blueprint("recipe_pictures", __name__)

SETTING = "keep_recipe_pictures"
# The longest side of a kept picture, and its JPEG quality: about 100 KB each
MAX_SIDE = 800
QUALITY = 82
# A picture bigger than this to download isn't one
MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024
# Refuses images that would take too much memory to open (a "decompression bomb")
MAX_PIXELS = 60_000_000
# A picture that couldn't be fetched is tried again after this long (the catch-up runs daily anyway)
RETRY_SECONDS = 12 * 3600
# A picture nothing points at is kept this long before the tidy deletes it: a photo just read, its form still open
ORPHAN_HOURS = 24
DOWNLOAD_HEADERS = {
    "User-Agent": "Mozilla/5.0 (compatible; HighlightCalendar/1.0; recipe picture)",
    "Accept": "image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8",
}

# False in tests: fetching runs straight away, in the request, instead of in a thread
run_in_background = True
_worker_lock = threading.Lock()
_running = False
_again = False
_failed = {}  # url -> time.monotonic() of its last failed try


class PictureError(Exception):
    pass


# ---------------------------------------------------------------------------------------------------------------
# The setting
# ---------------------------------------------------------------------------------------------------------------

def keep_on(db=None):
    own = db is None
    db = db or get_db()
    try:
        row = db.execute("SELECT value FROM app_settings WHERE key=?", (SETTING,)).fetchone()
        return not row or row["value"] != "0"
    finally:
        if own:
            db.close()


# ---------------------------------------------------------------------------------------------------------------
# Making a picture
# ---------------------------------------------------------------------------------------------------------------

def shrink(data):
    """A JPEG at most MAX_SIDE pixels on its longest side, from the bytes of any picture Pillow can open. Raises
    PictureError."""
    from PIL import Image, ImageOps

    try:
        with Image.open(io.BytesIO(data)) as img:
            if img.width * img.height > MAX_PIXELS:
                raise PictureError("The picture is too big")
            img.draft("RGB", (MAX_SIDE * 2, MAX_SIDE * 2))  # a JPEG decodes at a smaller size straight away
            img = ImageOps.exif_transpose(img)
            if img.mode in ("RGBA", "LA", "P"):
                img = img.convert("RGBA")
                flat = Image.new("RGB", img.size, "white")
                flat.paste(img, mask=img.getchannel("A"))
                img = flat
            elif img.mode != "RGB":
                img = img.convert("RGB")
            img.thumbnail((MAX_SIDE, MAX_SIDE), Image.LANCZOS)
            out = io.BytesIO()
            img.save(out, "JPEG", quality=QUALITY, optimize=True, progressive=True)
            return out.getvalue()
    except PictureError:
        raise
    except Exception as exc:  # Pillow raises many kinds for a file that isn't a picture it can read
        raise PictureError(f"Not a picture the app can read ({type(exc).__name__})") from exc


def save(db, data, from_url=None):
    """Keeps an already shrunk picture; answers its id. Doesn't commit."""
    return db.execute("INSERT INTO recipe_images (data, from_url) VALUES (?, ?)", (data, from_url)).lastrowid


def keep_photo(photo):
    """The id of a shrunk copy of the photo a recipe is read from, or None when pictures aren't kept or it can't be
    read. Never raises: the recipe matters more than its picture."""
    db = get_db()
    try:
        if not keep_on(db):
            return None
        image_id = save(db, shrink(photo))
        db.commit()
        return image_id
    except Exception:
        logger.warning("Couldn't keep the recipe's photo", exc_info=True)
        return None
    finally:
        db.close()


def download(url):
    """The bytes of a picture on a public web address. Redirects are followed by hand so each address is checked.
    Raises PictureError."""
    for _ in range(MAX_REDIRECTS + 1):
        try:
            check_url(url)
        except RecipeImportError as exc:
            raise PictureError(str(exc)) from exc
        try:
            response = requests.get(url, timeout=FETCH_TIMEOUT_SECONDS, allow_redirects=False, stream=True,
                                    headers=DOWNLOAD_HEADERS)
        except requests.RequestException as exc:
            raise PictureError(f"Couldn't fetch it ({type(exc).__name__})") from exc
        with response:
            if response.is_redirect:
                url = urljoin(url, response.headers.get("Location", ""))
                continue
            if not response.ok:
                raise PictureError(f"The site answered {response.status_code}")
            body = bytearray()
            for chunk in response.iter_content(64 * 1024):
                body += chunk
                if len(body) > MAX_DOWNLOAD_BYTES:
                    raise PictureError("The picture is too big")
            return bytes(body)
    raise PictureError("Too many redirects")


# ---------------------------------------------------------------------------------------------------------------
# Which pictures are used
# ---------------------------------------------------------------------------------------------------------------

def draft_image_id(value):
    """A draft's image_id, as clean_draft keeps it: a positive whole number, or None."""
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None


def _used_by_drafts(db):
    used = set()
    for row in db.execute("SELECT draft FROM pending_recipes"):
        try:
            image_id = draft_image_id(json.loads(row["draft"]).get("image_id"))
        except (TypeError, ValueError, AttributeError):
            continue
        if image_id:
            used.add(image_id)
    return used


def exists(db, image_id):
    return db.execute("SELECT 1 FROM recipe_images WHERE id=?", (image_id,)).fetchone() is not None


def drop_if_unused(db, image_id):
    """Deletes a picture once no recipe or draft points at it. Doesn't commit."""
    if not image_id:
        return
    if db.execute("SELECT 1 FROM recipes WHERE image_id=?", (image_id,)).fetchone():
        return
    if image_id in _used_by_drafts(db):
        return
    db.execute("DELETE FROM recipe_images WHERE id=?", (image_id,))


def prune_orphans(db=None):
    """Deletes pictures nothing has pointed at for ORPHAN_HOURS: photos read but never saved. Answers how many."""
    own = db is None
    db = db or get_db()
    try:
        used = _used_by_drafts(db)
        rows = db.execute(
            f"""SELECT id FROM recipe_images
                WHERE created_at < datetime('now', '-{int(ORPHAN_HOURS)} hours')
                  AND id NOT IN (SELECT image_id FROM recipes WHERE image_id IS NOT NULL)"""
        ).fetchall()
        gone = [r["id"] for r in rows if r["id"] not in used]
        db.executemany("DELETE FROM recipe_images WHERE id=?", [(i,) for i in gone])
        db.commit()
        return len(gone)
    finally:
        if own:
            db.close()


# ---------------------------------------------------------------------------------------------------------------
# Fetching the pictures of recipes
# ---------------------------------------------------------------------------------------------------------------

def _wanted(db):
    """Recipes with a picture address whose picture isn't kept yet, or was kept from a different address. A
    recipe's own photo (from_url NULL) is never replaced."""
    return db.execute(
        """SELECT r.id, r.image_url, r.image_id FROM recipes r
           LEFT JOIN recipe_images i ON i.id = r.image_id
           WHERE r.image_url IS NOT NULL AND r.image_url <> ''
             AND (i.id IS NULL OR (i.from_url IS NOT NULL AND i.from_url <> r.image_url))
           ORDER BY r.id"""
    ).fetchall()


def fetch_missing():
    """Downloads and keeps the pictures recipes are missing. Answers how many were kept."""
    db = get_db()
    kept = 0
    try:
        if not keep_on(db):
            return 0
        for row in _wanted(db):
            url = row["image_url"]
            last = _failed.get(url)
            if last is not None and time.monotonic() - last < RETRY_SECONDS:
                continue
            try:
                data = shrink(download(url))
            except PictureError as exc:
                _failed[url] = time.monotonic()
                logger.info("Couldn't keep the picture of recipe %s (%s): %s", row["id"], url, exc)
                continue
            _failed.pop(url, None)
            image_id = save(db, data, url)
            # Only if the recipe still has this address (it may have changed while the picture was fetched)
            if db.execute("UPDATE recipes SET image_id=? WHERE id=? AND image_url=?",
                          (image_id, row["id"], url)).rowcount:
                drop_if_unused(db, row["image_id"])
                kept += 1
            else:
                db.execute("DELETE FROM recipe_images WHERE id=?", (image_id,))
            db.commit()
    except Exception:
        logger.exception("Keeping recipe pictures failed")
    finally:
        db.close()
    if kept:
        logger.info("Kept %d recipe picture(s)", kept)
        publish("meals")
    return kept


def _work():
    global _running, _again
    while True:
        fetch_missing()
        with _worker_lock:
            if not _again:
                _running = False
                return
            _again = False


def request_fetch():
    """Fetches missing pictures soon, in one background thread (asked again while it runs, it goes round again)."""
    global _running, _again
    if not run_in_background:
        fetch_missing()
        return
    with _worker_lock:
        if _running:
            _again = True
            return
        _running = True
    threading.Thread(target=_work, name="recipe-pictures", daemon=True).start()


def scheduled():
    """The daily run (app.py): catch up on missing pictures, then tidy unused ones."""
    request_fetch()
    try:
        prune_orphans()
    except Exception:
        logger.exception("Tidying recipe pictures failed")


# ---------------------------------------------------------------------------------------------------------------
# API
# ---------------------------------------------------------------------------------------------------------------

@recipe_pictures_bp.route("/api/recipe-images/<int:image_id>")
def get_image(image_id):
    db = get_db()
    try:
        row = db.execute("SELECT data FROM recipe_images WHERE id=?", (image_id,)).fetchone()
    finally:
        db.close()
    if not row:
        return jsonify({"error": "Picture not found"}), 404
    response = Response(row["data"], mimetype="image/jpeg")
    response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
    return response


@recipe_pictures_bp.route("/api/recipe-images", methods=["POST"])
def add_image():
    from blueprints.events_ai import _BadRequest, _image_from

    try:
        photo = _image_from(json_object().get("image"))
    except _BadRequest as exc:
        return jsonify({"error": str(exc)}), 400
    try:
        data = shrink(photo)
    except PictureError:
        return jsonify({"error": "That photo couldn't be read. Try a JPEG or PNG photo."}), 400
    db = get_db()
    try:
        image_id = save(db, data)
        db.commit()
    finally:
        db.close()
    # Nothing points at it until the recipe is saved; the daily tidy deletes it if that never happens
    return jsonify({"image_id": image_id}), 201


def _status(db):
    count, size = db.execute("SELECT COUNT(*), COALESCE(SUM(LENGTH(data)), 0) FROM recipe_images").fetchone()
    return {"keep_pictures": keep_on(db), "saved_pictures": count, "saved_bytes": size}


@recipe_pictures_bp.route("/api/settings/recipes")
def get_settings():
    db = get_db()
    try:
        return jsonify(_status(db))
    finally:
        db.close()


@recipe_pictures_bp.route("/api/settings/recipes", methods=["PATCH"])
def update_settings():
    data = json_object()
    on = data.get("keep_pictures")
    if not isinstance(on, bool):
        return jsonify({"error": "keep_pictures must be true or false"}), 400
    db = get_db()
    try:
        db.execute("INSERT INTO app_settings (key, value) VALUES (?, ?) "
                   "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (SETTING, "1" if on else "0"))
        db.commit()
        status = _status(db)
    finally:
        db.close()
    if on:
        _failed.clear()  # switched on: try every picture again
        request_fetch()
    return jsonify(status)
