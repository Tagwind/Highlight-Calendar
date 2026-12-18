"""The sleep screen's slideshow: photos from a folder on this machine or a network share, and every folder inside it.

The folder is chosen in Settings. On the Pi that is where a share is mounted (e.g. /mnt/photos, see
docs/SETUP_NOTES.md); on a Windows PC running the backend it can be a mapped drive (Z:\\Photos) or a UNC path
(\\\\nas\\photos). Only image files are listed and served, and only from inside the chosen folder.
"""
import os
import random
import re
import threading
import time

from flask import Blueprint, abort, jsonify, request, send_from_directory

from api_utils import json_object
from db import get_db

slideshow_bp = Blueprint("slideshow", __name__)

FOLDER_KEY = "slideshow_folder"
SECONDS_KEY = "slideshow_seconds"
# The auto sleep window: from SLEEP_START to SLEEP_END each day (it may run past midnight), as HH:MM. Either one
# empty means the calendar never goes to sleep by itself.
SLEEP_START_KEY = "sleep_start"
SLEEP_END_KEY = "sleep_end"
# "1": every photo is shown once before any is shown again. "0": each batch is a fresh random pick.
NO_REPEATS_KEY = "slideshow_no_repeats"
TIME_OF_DAY = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
FOLDER_MAX = 500
SECONDS_OPTIONS = (5, 10, 15, 30, 60, 300)
DEFAULT_SECONDS = 10

# What browsers can show. HEIC (iPhone) isn't here: only Safari can display it.
IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".avif"}
# Folders that hold thumbnails, trash or system files rather than photos: Synology's @eaDir, #recycle, Windows'
# $RECYCLE.BIN, hidden folders (.thumbnails, ._ files from a Mac), ...
SKIP_PREFIXES = (".", "@", "#", "$")
SKIP_FOLDERS = {"system volume information"}

# A share can be slow to walk, so a scan is kept for a while and reused. "Check again" in Settings forces a new one.
SCAN_TTL_SECONDS = 15 * 60
# Limits so a huge or very slow share can't keep a request going for ever
MAX_FILES = 200_000
MAX_SCAN_SECONDS = 60
# How many photos one request hands to the slideshow. It asks for more when it runs out.
BATCH_SIZE = 500

_scan_lock = threading.Lock()
_scans = {}  # folder -> (scanned_at, [relative paths with forward slashes])
# For "no repeats": per folder, the photos handed out since the last time round, and those still to come (shuffled).
# Kept in memory only, so a restart of the server starts the round over.
_decks = {}  # folder -> {"photos": the scan's list it was dealt from, "shown": set, "remaining": list}


def _read_settings(db):
    rows = {
        r["key"]: r["value"]
        for r in db.execute(
            "SELECT key, value FROM app_settings WHERE key IN (?, ?, ?, ?, ?)",
            (FOLDER_KEY, SECONDS_KEY, SLEEP_START_KEY, SLEEP_END_KEY, NO_REPEATS_KEY),
        )
    }
    try:
        seconds = int(rows.get(SECONDS_KEY, DEFAULT_SECONDS))
    except (TypeError, ValueError):
        seconds = DEFAULT_SECONDS
    if seconds not in SECONDS_OPTIONS:
        seconds = DEFAULT_SECONDS
    start, end = rows.get(SLEEP_START_KEY, ""), rows.get(SLEEP_END_KEY, "")
    return {
        "folder": rows.get(FOLDER_KEY, ""),
        "seconds": seconds,
        "no_repeats": rows.get(NO_REPEATS_KEY, "1") == "1",
        "sleep_start": start if TIME_OF_DAY.match(start) else "",
        "sleep_end": end if TIME_OF_DAY.match(end) else "",
    }


def _settings():
    db = get_db()
    try:
        return _read_settings(db)
    finally:
        db.close()


def _clean_folder(raw):
    folder = raw.strip()
    # Windows' "Copy as path" wraps the path in quotes
    if len(folder) >= 2 and folder[0] == folder[-1] and folder[0] in "\"'":
        folder = folder[1:-1].strip()
    return folder


def _is_photo(name):
    return not name.startswith(".") and os.path.splitext(name)[1].lower() in IMAGE_EXTENSIONS


def _skip_folder(name):
    return name.startswith(SKIP_PREFIXES) or name.lower() in SKIP_FOLDERS


def _scan(folder):
    """Every photo under the folder, as paths relative to it with forward slashes."""
    photos = []
    started = time.monotonic()
    for dirpath, dirnames, filenames in os.walk(folder):
        dirnames[:] = sorted(d for d in dirnames if not _skip_folder(d))
        rel_dir = os.path.relpath(dirpath, folder)
        for name in filenames:
            if _is_photo(name):
                rel = name if rel_dir == "." else os.path.join(rel_dir, name)
                photos.append(rel.replace(os.sep, "/"))
        if len(photos) >= MAX_FILES or time.monotonic() - started > MAX_SCAN_SECONDS:
            break
    return photos


def _photos(folder, refresh=False):
    with _scan_lock:
        cached = _scans.get(folder)
        if cached and not refresh and time.monotonic() - cached[0] < SCAN_TTL_SECONDS:
            return cached[1]
        photos = _scan(folder)
        _scans[folder] = (time.monotonic(), photos)
        return photos


def _deal(folder, photos):
    """The next BATCH_SIZE photos not shown yet this time round; once all have been, a new round starts."""
    with _scan_lock:
        deck = _decks.get(folder)
        if deck is None:
            deck = _decks[folder] = {"photos": None, "shown": set(), "remaining": []}
        if deck["photos"] is not photos:
            # A new scan: photos added since join the ones still to come, deleted ones drop out
            deck["photos"] = photos
            current = set(photos)
            deck["shown"] &= current
            deck["remaining"] = [p for p in photos if p not in deck["shown"]]
            random.shuffle(deck["remaining"])
        if not deck["remaining"]:
            deck["shown"] = set()
            deck["remaining"] = random.sample(photos, len(photos))
        batch = deck["remaining"][-BATCH_SIZE:]
        del deck["remaining"][-BATCH_SIZE:]
        deck["shown"].update(batch)
        return batch


@slideshow_bp.route("/api/settings/slideshow")
def get_slideshow_settings():
    return jsonify(_settings())


@slideshow_bp.route("/api/settings/slideshow", methods=["PATCH"])
def update_slideshow_settings():
    data = json_object()
    changes = {}

    if "folder" in data:
        if not isinstance(data["folder"], str):
            return jsonify({"error": "folder must be text"}), 400
        folder = _clean_folder(data["folder"])
        if len(folder) > FOLDER_MAX:
            return jsonify({"error": f"The folder can be at most {FOLDER_MAX} characters"}), 400
        changes[FOLDER_KEY] = folder

    if "seconds" in data:
        seconds = data["seconds"]
        if isinstance(seconds, bool) or seconds not in SECONDS_OPTIONS:
            options = ", ".join(str(n) for n in SECONDS_OPTIONS)
            return jsonify({"error": f"seconds must be one of {options}"}), 400
        changes[SECONDS_KEY] = str(seconds)

    if "no_repeats" in data:
        if not isinstance(data["no_repeats"], bool):
            return jsonify({"error": "no_repeats must be true or false"}), 400
        changes[NO_REPEATS_KEY] = "1" if data["no_repeats"] else "0"

    for field, key in (("sleep_start", SLEEP_START_KEY), ("sleep_end", SLEEP_END_KEY)):
        if field not in data:
            continue
        value = data[field]
        if not isinstance(value, str) or (value and not TIME_OF_DAY.match(value)):
            return jsonify({"error": f"{field} must be a time of day as HH:MM, or empty"}), 400
        changes[key] = value

    db = get_db()
    result = _read_settings(db)
    start = changes.get(SLEEP_START_KEY, result["sleep_start"])
    end = changes.get(SLEEP_END_KEY, result["sleep_end"])
    if start and start == end:
        db.close()
        return jsonify({"error": "The calendar can't fall asleep and wake up at the same time"}), 400
    for key, value in changes.items():
        db.execute(
            "INSERT INTO app_settings (key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (key, value),
        )
    db.commit()
    result = _read_settings(db)
    db.close()
    return jsonify(result)


@slideshow_bp.route("/api/slideshow/photos")
def list_photos():
    """The next photos for the slideshow (at most BATCH_SIZE), with how many there are in all. With no repeats on,
    they are ones not shown yet this time round; otherwise a fresh random pick.
    ?refresh=1 walks the folder again instead of using the last scan. ?count_only=1 hands out no photos (for
    Settings, so checking the folder doesn't use up photos from the round)."""
    settings = _settings()
    folder = settings["folder"]
    result = {**settings, "count": 0, "photos": []}
    if not folder:
        return jsonify(result)
    if not os.path.isdir(folder):
        return jsonify({
            "error": f"Can't open the photo folder {folder}. Check that it exists and that the share is connected."
        }), 404

    photos = _photos(folder, refresh=request.args.get("refresh") == "1")
    result["count"] = len(photos)
    if request.args.get("count_only") == "1":
        pass
    elif settings["no_repeats"]:
        result["photos"] = _deal(folder, photos)
    else:
        result["photos"] = random.sample(photos, min(BATCH_SIZE, len(photos)))
    return jsonify(result)


@slideshow_bp.route("/api/slideshow/photo/<path:rel>")
def get_photo(rel):
    folder = _settings()["folder"]
    if not folder or not _is_photo(os.path.basename(rel)):
        abort(404, description="No such photo")
    # send_from_directory refuses paths that climb out of the folder (.., absolute paths)
    return send_from_directory(folder, rel, max_age=24 * 3600)
