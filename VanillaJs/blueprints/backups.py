"""Nightly backups of the database, so a dead SD card or a broken database doesn't lose the household's data.

Every night at BACKUP_HOUR (and soon after starting, if the last one is more than a day old), the whole database is
copied into the backup folder as calendar-YYYYMMDD-HHMMSS.db, and only the newest KEEP of those are kept. The folder
is chosen in Settings > General > Backups; until then it is backups/ next to the database, which protects against a
broken database but not a dead SD card, so pick a folder on another machine: "Connect a network folder" (a NAS share,
written straight over SMB by smb_share.py, nothing mounted) or a local folder.

    GET   /api/settings/backup       the folder, the last backup and its problem if it failed, the backups kept
    PATCH /api/settings/backup       {folder}: "" goes back to the default; a folder must exist and be writable
    POST  /api/settings/backup/run   backs up now
    POST  /api/settings/backup/network   {share, username, password}: checks the share can be written with that
                                         login, keeps it (the password encrypted) and makes it the backup folder
    DELETE /api/settings/backup/network  forgets it, and the backups go back to the default

A copy is taken with SQLite's backup API (consistent while the app keeps writing), checked with quick_check, and only
then given its real name, so a half-written file never counts as a backup. For a network folder the copy is made
beside the database first, then sent to the share as name.partial and renamed there. The folder setting then holds
smb://host/share/folder, and the login is kept as backup_share_host, backup_share_user and backup_share_password
(encrypted). A chosen local folder is never created: an unmounted share's empty mount point would otherwise quietly
fill the SD card. A failed backup leaves a
notification until one works.

Restoring (docs/SETUP_NOTES.md, "Backups"): stop the app, copy a backup over calendar.db, delete calendar.db-wal and
calendar.db-shm, start the app. Calendar sign-ins in it need the same TOKEN_ENCRYPTION_KEY (.env), which isn't in
the backup: back up .env once, separately.
"""
import logging
import os
import re
import sqlite3
import threading
from datetime import datetime, timedelta, timezone

from flask import Blueprint, jsonify

import smb_share
from api_utils import json_object
from blueprints.notifications import remove_notification, send_notification
from changes import publish
from db import DB_PATH, get_db

logger = logging.getLogger(__name__)
backups_bp = Blueprint("backups", __name__)

BACKUP_HOUR = 3  # 3am, when nobody is using the calendar
KEEP = 14
DEFAULT_FOLDER = os.path.join(os.path.dirname(os.path.abspath(DB_PATH)), "backups")
NAME = re.compile(r"^calendar-\d{8}-\d{6}\.db$")
NOTIFICATION_KEY = "backup-failed"
# Settings keys
FOLDER_KEY = "backup_folder"
LAST_AT_KEY = "backup_last_at"
LAST_ERROR_KEY = "backup_last_error"

_running = threading.Lock()
LOGIN = smb_share.SavedLogin("backup_share")
UPLOAD_COPY = os.path.join(os.path.dirname(os.path.abspath(DB_PATH)), ".backup-upload.db")


class BackupError(Exception):
    """A backup couldn't be made. The message is meant for people."""


def _get(db, key):
    row = db.execute("SELECT value FROM app_settings WHERE key=?", (key,)).fetchone()
    return row["value"] if row else ""


def _set(db, key, value):
    if value:
        db.execute("INSERT INTO app_settings (key, value) VALUES (?, ?) "
                   "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, value))
    else:
        db.execute("DELETE FROM app_settings WHERE key=?", (key,))


def _clean_folder(raw):
    folder = (raw or "").strip()
    # Windows' "Copy as path" wraps the path in quotes
    if len(folder) >= 2 and folder[0] == folder[-1] and folder[0] in "\"'":
        folder = folder[1:-1].strip()
    return folder


def _folder_problem(folder):
    """Why backups can't go into this folder, or None."""
    if not os.path.isabs(folder):
        return ("Give the folder's full path, e.g. /home/pi/calendar-backups. For a NAS, use \"Connect a network "
                "folder\" instead.")
    if not os.path.isdir(folder):
        return ("That folder doesn't exist, or can't be reached from this server (is the share mounted?). Make it "
                "first: the app doesn't, so an unmounted share isn't mistaken for an empty folder.")
    probe = os.path.join(folder, ".highlight-write-check")
    try:
        with open(probe, "w") as f:
            f.write("ok")
        os.remove(probe)
    except OSError as exc:
        return f"This server can't write in that folder ({exc.strerror or exc})."
    return None


def _share(folder):
    """(login, host, share, path) for a network folder setting, or None for a local folder.
    Raises BackupError when it's a share without a saved login."""
    where = smb_share.from_setting(folder)
    if not where:
        return None
    login = LOGIN.get()
    if not login or login["host"] != where[0]:
        raise BackupError("The network folder's login is missing (TOKEN_ENCRYPTION_KEY changed?). Connect the network "
                          "folder again.")
    return (login, *where)


def _backups_in(folder):
    """The backups in the folder, newest first: [(name, size, modified as datetime)]. Raises BackupError for a
    network folder that can't be read."""
    if (share := _share(folder)) is not None:
        try:
            found = smb_share.files(*share, wanted=NAME.match)
        except smb_share.ShareError as exc:
            raise BackupError(str(exc)) from None
        return sorted(((n, size, datetime.fromtimestamp(at, timezone.utc)) for n, size, at in found),
                      key=lambda b: b[0], reverse=True)
    try:
        names = [n for n in os.listdir(folder) if NAME.match(n)]
    except OSError:
        return []
    found = []
    for name in names:
        try:
            st = os.stat(os.path.join(folder, name))
        except OSError:
            continue
        found.append((name, st.st_size, datetime.fromtimestamp(st.st_mtime, timezone.utc)))
    return sorted(found, key=lambda b: b[0], reverse=True)


def _status():
    db = get_db()
    try:
        saved = _get(db, FOLDER_KEY)
        last_at, last_error = _get(db, LAST_AT_KEY), _get(db, LAST_ERROR_KEY)
    finally:
        db.close()
    folder = saved or DEFAULT_FOLDER
    where = smb_share.from_setting(saved)
    share_error = None
    try:
        kept = _backups_in(folder)
    except BackupError as exc:
        kept, share_error = [], str(exc)
    return {
        "folder": saved,
        "default_folder": DEFAULT_FOLDER,
        "folder_in_use": folder,
        "on_this_machine": not saved,
        "keep": KEEP,
        "hour": BACKUP_HOUR,
        "last_at": last_at or None,
        "last_error": last_error or None,
        "backups": [{"name": n, "size": size, "at": at.isoformat()} for n, size, at in kept],
        # The network folder (Settings' "Connect a network folder"): its \\nas\backups address, and why it can't be read now
        "network": {
            "share": smb_share.unc(*where) if where else None,
            "error": share_error,
        },
    }


def _record(error=None):
    db = get_db()
    try:
        if error:
            _set(db, LAST_ERROR_KEY, error)
        else:
            _set(db, LAST_AT_KEY, datetime.now(timezone.utc).isoformat(timespec="seconds"))
            _set(db, LAST_ERROR_KEY, "")
            remove_notification(db, NOTIFICATION_KEY)
        db.commit()
    finally:
        db.close()
    if error:
        try:
            send_notification("Backup failed", f"{error} Check Settings > General > Backups.", drop_off_minutes=0,
                              key=NOTIFICATION_KEY)
        except ValueError:
            logger.exception("Couldn't add the backup notification")
    publish("backups", "notifications")


def run_backup():
    """Makes one backup now and deletes the oldest beyond KEEP. Returns its file name; raises BackupError."""
    if not _running.acquire(blocking=False):
        raise BackupError("A backup is already being made.")
    try:
        try:
            name = _make_backup()
        except BackupError as exc:
            logger.warning("Backup failed: %s", exc)
            _record(error=str(exc))
            raise
        logger.info("Backed up the database to %s", name)
        _record()
        return name
    finally:
        _running.release()


def _make_backup():
    db = get_db()
    try:
        saved = _get(db, FOLDER_KEY)
    finally:
        db.close()
    folder = saved or DEFAULT_FOLDER
    if (share := _share(saved)) is not None:
        return _make_network_backup(share)
    if not saved:
        os.makedirs(folder, exist_ok=True)  # the default lives beside the database, so it can be made
    elif problem := _folder_problem(folder):
        raise BackupError(problem)

    name = f"calendar-{datetime.now().strftime('%Y%m%d-%H%M%S')}.db"
    final, partial = os.path.join(folder, name), os.path.join(folder, name + ".partial")
    source = get_db()
    try:
        target = sqlite3.connect(partial)
        try:
            source.backup(target)
            check = target.execute("PRAGMA quick_check").fetchone()[0]
        finally:
            target.close()
        if check != "ok":
            raise BackupError(f"The copy didn't check out ({check}), so it wasn't kept.")
        os.replace(partial, final)
    except (sqlite3.Error, OSError) as exc:
        raise BackupError(f"Couldn't write the backup in {folder}: {exc}") from None
    finally:
        source.close()
        if os.path.exists(partial):
            try:
                os.remove(partial)
            except OSError:
                pass

    for old, _, _ in _backups_in(folder)[KEEP:]:
        try:
            os.remove(os.path.join(folder, old))
        except OSError:
            logger.warning("Couldn't delete the old backup %s", old)
    return name


def _copy_database(path):
    """A checked copy of the database at path. Raises BackupError."""
    source = get_db()
    try:
        target = sqlite3.connect(path)
        try:
            source.backup(target)
            check = target.execute("PRAGMA quick_check").fetchone()[0]
        finally:
            target.close()
    except (sqlite3.Error, OSError) as exc:
        raise BackupError(f"Couldn't copy the database: {exc}") from None
    finally:
        source.close()
    if check != "ok":
        raise BackupError(f"The copy didn't check out ({check}), so it wasn't kept.")


def _make_network_backup(share):
    """A backup sent to the network folder, then the oldest beyond KEEP deleted there."""
    login, host, share_name, path = share
    name = f"calendar-{datetime.now().strftime('%Y%m%d-%H%M%S')}.db"
    try:
        _copy_database(UPLOAD_COPY)
        smb_share.upload(login, host, share_name, path, UPLOAD_COPY, name)
    except smb_share.ShareError as exc:
        raise BackupError(str(exc)) from None
    finally:
        if os.path.exists(UPLOAD_COPY):
            try:
                os.remove(UPLOAD_COPY)
            except OSError:
                pass
    for old, _, _ in _backups_in(smb_share.folder_setting(host, share_name, path))[KEEP:]:
        try:
            smb_share.remove(login, host, share_name, path, old)
        except smb_share.ShareError:
            logger.warning("Couldn't delete the old backup %s", old)
    return name


def scheduled_backup():
    """The nightly job (app.py). A failure is recorded and notified by run_backup; nothing is raised."""
    try:
        run_backup()
    except BackupError:
        pass


def backup_overdue(now=None):
    """True when no backup has worked in over a day (or ever): the app was off at BACKUP_HOUR, say."""
    db = get_db()
    try:
        last = _get(db, LAST_AT_KEY)
    finally:
        db.close()
    if not last:
        return True
    try:
        when = datetime.fromisoformat(last)
    except ValueError:
        return True
    return (now or datetime.now(timezone.utc)) - when > timedelta(hours=26)


@backups_bp.route("/api/settings/backup")
def get_backup():
    return jsonify(_status())


@backups_bp.route("/api/settings/backup", methods=["PATCH"])
def update_backup():
    data = json_object()
    if not isinstance(data.get("folder"), str):
        return jsonify({"error": "folder must be text (empty for the default)"}), 400
    folder = _clean_folder(data["folder"])
    if folder and os.path.normcase(os.path.abspath(folder)) == os.path.normcase(DEFAULT_FOLDER):
        folder = ""
    if folder and (problem := _folder_problem(folder)):
        return jsonify({"error": problem}), 400
    db = get_db()
    try:
        _set(db, FOLDER_KEY, folder)
        db.commit()
    finally:
        db.close()
    return jsonify(_status())


@backups_bp.route("/api/settings/backup/run", methods=["POST"])
def backup_now():
    try:
        run_backup()
    except BackupError as exc:
        return jsonify({"error": str(exc)}), 409 if "already" in str(exc) else 400
    return jsonify(_status())


@backups_bp.route("/api/settings/backup/network", methods=["POST"])
def connect_network_folder():
    """Checks the calendar can write in the share with that login, then keeps the login and backs up there."""
    data = json_object()
    fields = [data.get(k) for k in ("share", "username", "password")]
    if not all(isinstance(v, str) for v in fields):
        return jsonify({"error": "share, username and password are needed"}), 400
    try:
        host, share, folder, user = smb_share.check(*fields, writable=True, example="backups")
    except smb_share.ShareError as exc:
        return jsonify({"error": str(exc)}), 400
    LOGIN.save(host, user, fields[2])
    logger.info("Backups now go to the network folder %s", smb_share.unc(host, share, folder))
    db = get_db()
    try:
        _set(db, FOLDER_KEY, smb_share.folder_setting(host, share, folder))
        db.commit()
    finally:
        db.close()
    return jsonify(_status())


@backups_bp.route("/api/settings/backup/network", methods=["DELETE"])
def disconnect_network_folder():
    LOGIN.forget()
    db = get_db()
    try:
        if smb_share.from_setting(_get(db, FOLDER_KEY)):
            _set(db, FOLDER_KEY, "")  # back to the default
            db.commit()
    finally:
        db.close()
    return jsonify(_status())
