"""The sleep screen's slideshow: photos from a folder on this machine or a network share, and every folder inside it.

The folder is chosen in Settings. A network share is best connected with Settings' "Connect a photo share" wizard:
the app then reads it itself over SMB (photo_share.py), and the folder setting holds smb://host/share/folder. A local
folder works too: a path on this machine, a share mounted by hand (docs/SETUP_NOTES.md), or on a Windows PC a mapped
drive (Z:\\Photos) or a UNC path (\\\\nas\\photos). Only image files are listed and served, and only from inside
the chosen folder.
"""
import mimetypes
import os
import random
import threading
import time

from flask import Blueprint, Response, abort, jsonify, request, send_from_directory

import photo_share
from api_utils import json_object
from db import get_db

slideshow_bp = Blueprint("slideshow", __name__)

FOLDER_KEY = "slideshow_folder"
SECONDS_KEY = "slideshow_seconds"
# Auto sleep: the calendar goes to the sleep screen by itself after this many minutes untouched. 0 means never.
SLEEP_AFTER_KEY = "sleep_after_minutes"
SLEEP_AFTER_OPTIONS = (0, 5, 10, 15, 30, 60, 120, 180, 240)
# "1": every photo is shown once before any is shown again. "0": each batch is a fresh random pick.
NO_REPEATS_KEY = "slideshow_no_repeats"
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
            "SELECT key, value FROM app_settings WHERE key IN (?, ?, ?, ?)",
            (FOLDER_KEY, SECONDS_KEY, SLEEP_AFTER_KEY, NO_REPEATS_KEY),
        )
    }
    try:
        seconds = int(rows.get(SECONDS_KEY, DEFAULT_SECONDS))
    except (TypeError, ValueError):
        seconds = DEFAULT_SECONDS
    if seconds not in SECONDS_OPTIONS:
        seconds = DEFAULT_SECONDS
    try:
        sleep_after = int(rows.get(SLEEP_AFTER_KEY, 0))
    except (TypeError, ValueError):
        sleep_after = 0
    if sleep_after not in SLEEP_AFTER_OPTIONS:
        sleep_after = 0
    return {
        "folder": rows.get(FOLDER_KEY, ""),
        "seconds": seconds,
        "no_repeats": rows.get(NO_REPEATS_KEY, "1") == "1",
        "sleep_after_minutes": sleep_after,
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


def _scan_share(where):
    """Every photo under a folder of a photo share (photo_share.py), with the same limits as a local folder."""
    login = photo_share.saved_login()
    if login is None:
        raise photo_share.ShareError("The photo share's login is missing. Connect the photo share again in Settings.")
    host, share, folder = where
    if login["host"].lower() != host.lower():
        raise photo_share.ShareError(f"The saved login is for {login['host']}, not {host}. Connect the photo share "
                                     "again in Settings.")
    started = time.monotonic()
    return photo_share.walk(login, host, share, folder, _is_photo,
                            lambda count: count < MAX_FILES and time.monotonic() - started < MAX_SCAN_SECONDS)


def _photos(folder, refresh=False):
    """The folder's photos, from the last scan when it's recent. Raises photo_share.ShareError for a share."""
    with _scan_lock:
        cached = _scans.get(folder)
        if cached and not refresh and time.monotonic() - cached[0] < SCAN_TTL_SECONDS:
            return cached[1]
        where = photo_share.from_setting(folder)
        photos = _scan_share(where) if where else _scan(folder)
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

    if "sleep_after_minutes" in data:
        minutes = data["sleep_after_minutes"]
        if isinstance(minutes, bool) or minutes not in SLEEP_AFTER_OPTIONS:
            options = ", ".join(str(n) for n in SLEEP_AFTER_OPTIONS)
            return jsonify({"error": f"sleep_after_minutes must be one of {options}"}), 400
        changes[SLEEP_AFTER_KEY] = str(minutes)

    db = get_db()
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
    where = photo_share.from_setting(folder)
    if not where and not os.path.isdir(folder):
        return jsonify({
            "error": f"Can't open the photo folder {folder}. Check that it exists and that the share is connected."
        }), 404

    try:
        photos = _photos(folder, refresh=request.args.get("refresh") == "1")
    except photo_share.ShareError as exc:
        return jsonify({"error": str(exc)}), 404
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
    where = photo_share.from_setting(folder)
    if where:
        if not _safe_relative(rel):
            abort(404, description="No such photo")
        login = photo_share.saved_login()
        if login is None:
            abort(404, description="The photo share isn't connected")
        try:
            data = photo_share.read(login, *where, rel)
        except photo_share.ShareError as exc:
            abort(404, description=str(exc))
        response = Response(data, mimetype=mimetypes.guess_type(rel)[0] or "application/octet-stream")
        response.cache_control.max_age = 24 * 3600
        response.cache_control.public = True
        return response
    # send_from_directory refuses paths that climb out of the folder (.., absolute paths)
    return send_from_directory(folder, rel, max_age=24 * 3600)


def _safe_relative(rel):
    """A path inside the chosen folder: forward slashes, no .., not absolute, nothing a share path can't hold."""
    if not isinstance(rel, str) or not rel or rel.startswith("/") or "\\" in rel or "\0" in rel or ":" in rel:
        return False
    return all(part not in ("", ".", "..") for part in rel.split("/"))


# ---------------------------------------------------------------------------
# The photo share wizard (Settings > General > Sleep slideshow > Connect a photo share)
# ---------------------------------------------------------------------------

def _share_status():
    login = photo_share.saved_login()
    where = photo_share.from_setting(_settings()["folder"])
    return {
        "connected": bool(login and where),
        "host": login["host"] if login else None,
        "user": login["user"] if login else None,
        "folder": photo_share.unc(*where) if where else None,
    }


@slideshow_bp.route("/api/slideshow/share")
def get_share():
    return jsonify(_share_status())


@slideshow_bp.route("/api/slideshow/share/check", methods=["POST"])
def check_share():
    """Signs in to a share: {share: "\\\\nas\\photos", user, password}. Keeps the login (the password encrypted)
    and returns {host, share, folder, folders: [names in it]} for the folder picker."""
    data = json_object()
    if not all(isinstance(data.get(k), str) for k in ("share", "user", "password")):
        return jsonify({"error": "share, user and password must be text"}), 400
    try:
        host, share, folder, user = photo_share.check(data["share"], data["user"], data["password"])
        photo_share.save_login(host, user, data["password"])
        names = photo_share.folders({"user": user, "password": data["password"]}, host, share, folder)
    except photo_share.ShareError as exc:
        return jsonify({"error": str(exc)}), 400
    return jsonify({"host": host, "share": share, "folder": folder, "folders": names})


@slideshow_bp.route("/api/slideshow/share/folders")
def share_folders():
    """The folders in one folder of the share, with the saved login: ?share=photos&folder=Family/2024."""
    share = request.args.get("share", "")
    folder = request.args.get("folder", "")
    login = photo_share.saved_login()
    if login is None:
        return jsonify({"error": "Sign in to the share first."}), 400
    if not share or "/" in share or (folder and not _safe_relative(folder)):
        return jsonify({"error": "No such folder"}), 400
    try:
        names = photo_share.folders(login, login["host"], share, folder)
    except photo_share.ShareError as exc:
        return jsonify({"error": str(exc)}), 400
    return jsonify({"folders": names})


@slideshow_bp.route("/api/slideshow/share", methods=["PUT"])
def use_share():
    """Makes a folder of the signed-in share the slideshow's: {share, folder}. Returns how many photos it has."""
    data = json_object()
    share, folder = data.get("share"), data.get("folder", "")
    login = photo_share.saved_login()
    if login is None:
        return jsonify({"error": "Sign in to the share first."}), 400
    if not isinstance(share, str) or not share or "/" in share or not isinstance(folder, str) \
            or (folder and not _safe_relative(folder)):
        return jsonify({"error": "No such folder"}), 400
    setting = photo_share.folder_setting(login["host"], share, folder)
    try:
        count = len(_photos(setting, refresh=True))
    except photo_share.ShareError as exc:
        return jsonify({"error": str(exc)}), 400
    db = get_db()
    try:
        db.execute("INSERT INTO app_settings (key, value) VALUES (?, ?) "
                   "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (FOLDER_KEY, setting))
        db.commit()
    finally:
        db.close()
    return jsonify({**_share_status(), "count": count})


@slideshow_bp.route("/api/slideshow/share", methods=["DELETE"])
def forget_share():
    """Forgets the share's login, and stops using it for the slideshow."""
    photo_share.forget_login()
    if photo_share.from_setting(_settings()["folder"]):
        db = get_db()
        try:
            db.execute("DELETE FROM app_settings WHERE key=?", (FOLDER_KEY,))
            db.commit()
        finally:
            db.close()
    return jsonify(_share_status())
