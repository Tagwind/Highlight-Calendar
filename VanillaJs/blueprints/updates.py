"""Which version of Highlight Calendar this is, and updates to it from GitHub.

The version is the VERSION file next to app.py (raise it for a release), plus the git commit when this copy was
installed with git clone (README.md). Such a copy checks GitHub for new commits on its branch every CHECK_HOURS
hours (and soon after starting); when there are some, the notification center says so once per new commit, and
Settings > General > Updates shows what's new. Installing it:

  1. git pull --ff-only: the new code, the built app included (frontend/ is in git),
  2. install.py: new packages, new .env keys, the service brought up to date. If that fails the pull is undone,
     so the app that restarts is the one that worked,
  3. a restart of the highlight service. The open screens notice the new build when they reconnect
     (GET /api/system/version) and reload themselves. install.py starts a new kiosk.sh on the screen itself. When
     part of the update still applies only from the next boot (system_setup.restart_needed), the Pi is restarted
     instead, if install.py's polkit rule lets this user; if not, the notifications ask for a restart.

Only a copy that runs as the highlight service (install.py) can install updates from the app, because something has
to start it again, and only when no tracked file was changed by hand, which a pull could clash with. Otherwise the
reason is shown and it is updated by hand: git pull, then ./install.sh. A copy sent by deploy.sh isn't a git
checkout, so it neither checks nor installs: deploy.sh updates it.

    GET  /api/system/version          {version, commit, build}: build changes with every new build of the app
    GET  /api/system/update           the above, the last check, the update if there is one, and what can be done
    POST /api/system/update/check     checks GitHub now
    POST /api/system/update/install   installs the update (in the background); the server restarts when it is done
    PUT  /api/system/update/auto-restart  {on}: whether an update that needs the Pi restarted does it by itself
"""
import hashlib
import json
import logging
import os
import shutil
import signal
import subprocess
import sys
import threading
import time
from datetime import datetime, timezone

from flask import Blueprint, jsonify

from api_utils import json_object
from blueprints.notifications import remove_notification, send_notification, upsert_notification
from changes import publish
from db import get_db
import system_setup
from system_setup import SERVICE, UNIT_PATH

logger = logging.getLogger(__name__)
updates_bp = Blueprint("updates", __name__)

APP_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VERSION_FILE = os.path.join(APP_DIR, "VERSION")
INDEX_HTML = os.path.join(APP_DIR, "frontend", "index.html")
LOG_FILE = os.path.join(APP_DIR, "update.log")
CHECK_HOURS = 12
MAX_CHANGES = 15
# The notification center: one for "there's an update" (per new commit), one for an update that failed
NOTIFICATION_KEY = "update-available"
FAILED_KEY = "update-failed"
RESTART_KEY = "update-restart"  # installed, but part of it waits for the Pi to restart (and it couldn't itself)
ACTION = "open-updates"  # the frontend opens Settings > General > Updates (app.ts)
# Settings keys
CHECK_KEY = "update_last_check"  # JSON {at, error}
NOTIFIED_KEY = "update_notified_commit"
# "0": an update that needs the Pi restarted asks for it in the notifications instead (the Settings switch)
AUTO_RESTART_KEY = "update_auto_restart"
HAND_UPDATE = "Update by hand instead: git pull, then ./install.sh (README.md, Updating)."

_busy = threading.Lock()  # one check or install at a time
_state = {"state": "idle", "error": None}  # idle | checking | installing | restarting | failed
_running = {}  # the version this process started with, read once: a pull changes the files, not the running code


class UpdateError(Exception):
    """An update couldn't be checked or installed. The message is meant for people."""


# ---------------------------------------------------------------------------
# Git and the version
# ---------------------------------------------------------------------------

def _git(*args, timeout=30):
    """Runs git in this folder. Never waits for a password (a private repository fails instead of hanging)."""
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "LC_ALL": "C"}
    try:
        return subprocess.run(["git", *args], cwd=APP_DIR, capture_output=True, text=True, timeout=timeout, env=env)
    except (OSError, subprocess.TimeoutExpired) as exc:
        return subprocess.CompletedProcess(args, 1, "", str(exc))


def _out(*args):
    result = _git(*args)
    return result.stdout.strip() if result.returncode == 0 else None


def _last_line(text):
    lines = [line.strip() for line in (text or "").splitlines() if line.strip()]
    return lines[-1] if lines else "no reason given"


def _read_version():
    try:
        with open(VERSION_FILE, encoding="utf-8") as f:
            return f.read().strip() or None
    except OSError:
        return None


def is_checkout():
    return shutil.which("git") is not None and _out("rev-parse", "--is-inside-work-tree") == "true"


def running_version():
    """{version, commit} of the code this process runs."""
    if not _running:
        _running["version"] = _read_version() or "unknown"
        _running["commit"] = _out("rev-parse", "--short", "HEAD") if is_checkout() else None
    return dict(_running)


def build_id():
    """Changes with every build of the app: its index.html names the bundles by their content's hash."""
    try:
        with open(INDEX_HTML, "rb") as f:
            return hashlib.sha1(f.read()).hexdigest()[:12]
    except OSError:
        return None


def check_problem():
    """Why this copy can't check for updates, or None."""
    if shutil.which("git") is None:
        return "Git isn't installed here, so updates can't be checked (sudo apt install git)."
    if not is_checkout():
        return ("This copy wasn't installed with git clone (deploy.sh copies it instead), so it is updated the way "
                "it was installed.")
    if _out("rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}") is None:
        return "This copy isn't on a branch that follows GitHub, so there's nothing to check against."
    return None


def under_service():
    """Runs as a systemd service (INVOCATION_ID) under gunicorn, so a stopped server is started again."""
    return os.name != "nt" and bool(os.environ.get("INVOCATION_ID")) and "gunicorn" in sys.modules


def install_problem():
    """Why the update can't be installed from the app, or None."""
    problem = check_problem()
    if problem:
        return problem
    if not under_service():
        return ("The calendar isn't running as the highlight service (install.py sets it up), so it can't restart "
                "itself after an update. " + HAND_UPDATE)
    if _out("status", "--porcelain", "--untracked-files=no"):
        return "Files of this copy were changed by hand, which an update could clash with. " + HAND_UPDATE
    if (_out("rev-list", "--count", "@{u}..HEAD") or "0") != "0":
        return "This copy has commits of its own that GitHub doesn't have. " + HAND_UPDATE
    return None


def available():
    """The update GitHub had at the last check, from what git fetched (no network): {version, commit, count,
    changes} or None. Worked out each time, so a pull made by hand is noticed."""
    count = int(_out("rev-list", "--count", "HEAD..@{u}") or 0)
    if not count:
        return None
    log = _out("log", "--no-merges", f"-n{MAX_CHANGES}", "--format=%s", "HEAD..@{u}") or ""
    return {
        "version": (_out("show", "@{u}:./VERSION") or "").strip() or None,
        "commit": _out("rev-parse", "--short", "@{u}"),
        "count": count,
        "changes": [line for line in log.splitlines() if line.strip()],
    }


# ---------------------------------------------------------------------------
# Saved state
# ---------------------------------------------------------------------------

def _get(db, key):
    row = db.execute("SELECT value FROM app_settings WHERE key=?", (key,)).fetchone()
    return row["value"] if row else ""


def _set(db, key, value):
    if value:
        db.execute("INSERT INTO app_settings (key, value) VALUES (?, ?) "
                   "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, value))
    else:
        db.execute("DELETE FROM app_settings WHERE key=?", (key,))


def _last_check():
    db = get_db()
    try:
        raw = _get(db, CHECK_KEY)
    finally:
        db.close()
    try:
        saved = json.loads(raw) if raw else {}
    except ValueError:
        saved = {}
    return saved if isinstance(saved, dict) else {}


def _set_state(state, error=None):
    _state.update(state=state, error=error)
    publish("updates")


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def auto_restart_on():
    """The Settings switch (Settings > General > Updates): on unless turned off."""
    db = get_db()
    try:
        return _get(db, AUTO_RESTART_KEY) != "0"
    finally:
        db.close()


def _restart_plan(reboot):
    """What update.log says happens about a restart the update needs."""
    if reboot:
        return "Restarting it now."
    if not auto_restart_on():
        return "Restarting by itself is switched off in Settings, so a notification asks for it."
    return "It can not restart itself (install.py, in a terminal, can let it)."


def auto_restart_fix():
    """The command that turns automatic restarts on, for Settings to show when they're off: install.py adds the
    polkit rule, which needs the password once, so it's run in a terminal. In this copy's own folder."""
    folder = os.path.dirname(APP_DIR)  # the clone: install.sh is next to VanillaJs/
    home = os.path.expanduser("~")
    if folder == home or folder.startswith(home + os.sep):
        folder = "~" + folder[len(home):]
    return f"cd {folder} && ./install.sh"


def ssh_login():
    """How to reach this machine over ssh, e.g. pi@highlight.local: this user, at the machine's own name, which the
    Pi's avahi announces as <hostname>.local."""
    import getpass
    import socket
    try:
        user = getpass.getuser()
    except (KeyError, OSError):
        user = "pi"
    host = socket.gethostname().split(".")[0] or "raspberrypi"
    return f"{user}@{host}.local"


def status():
    problem = check_problem()
    last = _last_check()
    return {
        **running_version(),
        "build": build_id(),
        "check_problem": problem,
        "install_problem": install_problem() if not problem else problem,
        "checked_at": last.get("at"),
        "check_error": last.get("error"),
        "available": None if problem else available(),
        "state": _state["state"],
        "error": _state["error"],
        # Whether an update that needs the Pi restarted can do it itself (install.py's polkit rule); None where the
        # app isn't the service that installs updates, so there's nothing to say
        "auto_restart": system_setup.can_reboot() if under_service() else None,
        "auto_restart_on": auto_restart_on(),
        "auto_restart_fix": auto_restart_fix(),
        "ssh_login": ssh_login(),
    }


# ---------------------------------------------------------------------------
# Checking
# ---------------------------------------------------------------------------

def _notify(update):
    """Tells the notification center about a new update once per commit, and takes it back when there's none."""
    db = get_db()
    try:
        if not update:
            remove_notification(db, NOTIFICATION_KEY)
            _set(db, NOTIFIED_KEY, "")
        elif _get(db, NOTIFIED_KEY) != update["commit"]:
            new_version = update["version"] and update["version"] != running_version()["version"]
            title = f"Version {update['version']} is available" if new_version else "An update is available"
            upsert_notification(db, title, "Tap to see what's new and install it.", drop_off_minutes=0,
                                action_type=ACTION, key=NOTIFICATION_KEY)
            _set(db, NOTIFIED_KEY, update["commit"])
        db.commit()
    finally:
        db.close()
    publish("notifications")


def _check():
    """Fetches from GitHub and records the result. Call with _busy held."""
    fetch = _git("fetch", "--quiet", timeout=90)
    error = None if fetch.returncode == 0 else f"Couldn't reach GitHub: {_last_line(fetch.stderr)}"
    db = get_db()
    try:
        _set(db, CHECK_KEY, json.dumps({"at": _now(), "error": error}))
        db.commit()
    finally:
        db.close()
    if error:
        logger.warning("Update check failed: %s", error)
    else:
        update = available()
        logger.info("Update check: %s", f"{update['count']} new commit(s) on GitHub" if update else "up to date")
        _notify(update)


def check_now():
    """Checks GitHub now. Raises UpdateError when this copy can't, or something else is checking or installing."""
    problem = check_problem()
    if problem:
        raise UpdateError(problem)
    if not _busy.acquire(blocking=False):
        raise UpdateError("An update is already being checked or installed.")
    try:
        _set_state("checking")
        _check()  # its own problem goes in check_error, not the state
    finally:
        _set_state("idle")
        _busy.release()


def scheduled_check():
    """The background job (app.py). Quiet when this copy can't be checked or the user is already on it."""
    restart_done()
    if check_problem() is None:
        try:
            check_now()
        except UpdateError:
            pass


# ---------------------------------------------------------------------------
# Installing
# ---------------------------------------------------------------------------

def start_install():
    problem = install_problem()
    if problem:
        raise UpdateError(problem)
    if not available():
        raise UpdateError("There's no update to install. Check for updates first.")
    if not _busy.acquire(blocking=False):
        raise UpdateError("An update is already being checked or installed.")
    _set_state("installing")
    threading.Thread(target=_install, name="update", daemon=True).start()


def _install():
    try:
        db = get_db()
        try:
            remove_notification(db, FAILED_KEY)
            db.commit()
        finally:
            db.close()
        old = _out("rev-parse", "HEAD")
        with open(LOG_FILE, "w", encoding="utf-8") as log:
            log.write(f"Update started {_now()} from {running_version()}\n")
            log.flush()
            pull = subprocess.run(["git", "pull", "--ff-only"], cwd=APP_DIR, stdout=log, stderr=subprocess.STDOUT,
                                  stdin=subprocess.DEVNULL, timeout=600,
                                  env={**os.environ, "GIT_TERMINAL_PROMPT": "0"})
            if pull.returncode != 0:
                raise UpdateError("Couldn't download the update from GitHub. The details are in update.log.")
            log.write("\n--- install.py ---\n")
            log.flush()
            # Its own process, with this venv's Python. --no-restart: the restart comes last, below
            install = subprocess.run([sys.executable, os.path.join(APP_DIR, "install.py"), "--no-restart"],
                                     cwd=APP_DIR, stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                                     timeout=1800)
            if install.returncode != 0:
                undo = _git("reset", "--keep", old)
                log.write(f"\ninstall.py failed; went back to {old}: {'ok' if undo.returncode == 0 else undo.stderr}\n")
                raise UpdateError("Installing the new version failed, so the calendar stays on the version it was "
                                  "on. The details are in update.log.")
            # install.py starts a new kiosk.sh itself; what it couldn't apply now waits for a restart of the Pi
            waiting = system_setup.pending_restart()
            reboot = bool(waiting) and auto_restart_on() and system_setup.can_reboot()
            if waiting:
                log.write(f"\nApplies once the Pi restarts: {', '.join(waiting)}. {_restart_plan(reboot)}\n")
        # The new files onto the SD card now. Linux writes them out up to a minute later; the power going off
        # before then left updated files empty (0 bytes), and an empty kiosk.sh means no calendar on the screen
        if hasattr(os, "sync"):
            os.sync()
        _notify(None)
        if reboot:
            _set_state("rebooting")
            time.sleep(1)  # lets the screens hear it before the Pi goes
            if _reboot():
                return
        if waiting:
            send_notification("Restart the Pi to finish the update",
                              "The update is installed. Part of it starts working once the Pi restarts.",
                              drop_off_minutes=0, action_type=ACTION, key=RESTART_KEY)
        _set_state("restarting")
        time.sleep(1)  # lets the screens hear it before the server goes
        _restart()
    except UpdateError as exc:
        _failed(str(exc))
    except Exception:
        logger.exception("The update failed")
        _failed("The update failed. The details are in the server's log.")
    finally:
        _busy.release()


def _failed(message):
    logger.warning("Update failed: %s", message)
    _set_state("failed", message)
    try:
        send_notification("The update didn't install", message, drop_off_minutes=0, action_type=ACTION,
                          key=FAILED_KEY)
    except ValueError:
        pass


def _reboot():
    """Restarts the Pi (systemd-logind; install.py's polkit rule lets this user). False when it was refused."""
    logger.info("Update installed: restarting the Pi, which part of it needs")
    system_setup.clear_restart()
    try:
        result = subprocess.run(["systemctl", "reboot"], capture_output=True, text=True, timeout=30)
    except (OSError, subprocess.TimeoutExpired) as exc:
        logger.warning("Couldn't restart the Pi: %s", exc)
        return False
    if result.returncode != 0:
        logger.warning("Couldn't restart the Pi: %s", _last_line(result.stderr))
        system_setup.restart_needed("the update")
        return False
    return True


def restart_done():
    """At start-up: once the Pi has restarted, "Restart the Pi" is taken out of the notifications."""
    if system_setup.pending_restart() is None:
        db = get_db()
        try:
            remove_notification(db, RESTART_KEY)
            db.commit()
        finally:
            db.close()


def _restart():
    """Stops this server so systemd starts the new version. The unit install.py makes restarts it whenever it stops
    (Restart=always), so stopping gunicorn is enough; an older unit needs systemctl, through sudo without a
    password (the Pi's first user has that)."""
    try:
        with open(UNIT_PATH, encoding="utf-8") as f:
            restarts_always = "Restart=always" in f.read()
    except OSError:
        restarts_always = False
    if restarts_always:
        logger.info("Update installed: stopping gunicorn so the service starts the new version")
        os.kill(os.getppid(), signal.SIGTERM)  # the gunicorn master; it stops this worker too
        return
    result = subprocess.run(["sudo", "-n", "systemctl", "restart", SERVICE], capture_output=True)
    if result.returncode != 0:
        raise UpdateError(f"The update is installed, but the calendar couldn't restart itself. Restart the Pi, or "
                          f"run: sudo systemctl restart {SERVICE}")


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------

@updates_bp.route("/api/system/version")
def get_version():
    return jsonify({**running_version(), "build": build_id()})


@updates_bp.route("/api/system/update")
def get_update():
    return jsonify(status())


@updates_bp.route("/api/system/update/check", methods=["POST"])
def post_check():
    try:
        check_now()
    except UpdateError as exc:
        return jsonify({"error": str(exc)}), 409
    return jsonify(status())


@updates_bp.route("/api/system/update/auto-restart", methods=["PUT"])
def put_auto_restart():
    """The Settings switch: {"on": true|false}. Off, an update that needs the Pi restarted asks for it instead."""
    on = json_object().get("on")
    if not isinstance(on, bool):
        return jsonify({"error": "on must be true or false"}), 400
    db = get_db()
    try:
        _set(db, AUTO_RESTART_KEY, "1" if on else "0")
        db.commit()
    finally:
        db.close()
    publish("updates")
    return jsonify(status())


@updates_bp.route("/api/system/update/install", methods=["POST"])
def post_install():
    try:
        start_install()
    except UpdateError as exc:
        return jsonify({"error": str(exc)}), 409
    return jsonify(status()), 202
