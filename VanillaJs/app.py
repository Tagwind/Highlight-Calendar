import sys

try:
    from dotenv import load_dotenv
except ImportError:
    # The packages aren't installed, or this isn't the virtual environment's Python
    print("\nHighlight Calendar can't start: its Python packages aren't installed for this Python "
          f"({sys.executable}).\nRun `python install.py` in the VanillaJs folder, then start the app with the "
          "virtual environment's Python (venv/bin/python on the Pi, venv\\Scripts\\python on Windows).\n",
          file=sys.stderr, flush=True)
    raise SystemExit(3)
load_dotenv()

# Before anything else loads: a missing .env setting stops here with a message saying what to do
from startup_check import require_settings  # noqa: E402
require_settings()

import atexit
from datetime import datetime, timedelta
import logging
from flask import Flask, request, jsonify, send_from_directory, abort
from werkzeug.exceptions import HTTPException
import os
from urllib.parse import urlsplit

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")

from db import get_db, init_db, DB_PATH
from changes import changes_bp, announce_request_change
from scheduler import scheduler, claim_scheduler
from mdns import start_announcing, server_port
from blueprints.calendar_accounts import calendar_bp, run_sync
from blueprints.events import events_bp, extend_all_series
from blueprints.events_ai import events_ai_bp
from blueprints.pending_events import pending_bp
from blueprints.settings import settings_bp
from blueprints.profiles import profiles_bp
from blueprints.tasks import tasks_bp
from blueprints.rewards import rewards_bp
from blueprints.lists import lists_bp
from blueprints.meals import meals_bp
from blueprints.meal_plans import meal_plans_bp
from blueprints.pending_recipes import pending_recipes_bp
from recipe_pictures import recipe_pictures_bp, scheduled as scheduled_recipe_pictures
from blueprints.major_events import major_events_bp
from blueprints.notifications import notifications_bp
from blueprints.slideshow import slideshow_bp
from blueprints.weather import weather_bp
from blueprints.word_game import word_game_bp
from blueprints.smart_home import smart_home_bp
from blueprints.ai_settings import ai_settings_bp
from blueprints.google_setup import google_setup_bp
from blueprints.backups import backups_bp, scheduled_backup, backup_overdue, BACKUP_HOUR
from blueprints.updates import updates_bp, scheduled_check as scheduled_update_check, CHECK_HOURS

# No /static route: every page and file is the Angular app's, served by spa() below from frontend/
app = Flask(__name__, static_folder=None)
app.secret_key = os.environ["FLASK_SECRET_KEY"]
app.register_blueprint(calendar_bp)
app.register_blueprint(events_bp)
app.register_blueprint(events_ai_bp)
app.register_blueprint(pending_bp)
app.register_blueprint(settings_bp)
app.register_blueprint(profiles_bp)
app.register_blueprint(tasks_bp)
app.register_blueprint(rewards_bp)
app.register_blueprint(lists_bp)
app.register_blueprint(meals_bp)
app.register_blueprint(meal_plans_bp)
app.register_blueprint(pending_recipes_bp)
app.register_blueprint(recipe_pictures_bp)
app.register_blueprint(major_events_bp)
app.register_blueprint(notifications_bp)
app.register_blueprint(slideshow_bp)
app.register_blueprint(weather_bp)
app.register_blueprint(word_game_bp)
app.register_blueprint(smart_home_bp)
app.register_blueprint(ai_settings_bp)
app.register_blueprint(google_setup_bp)
app.register_blueprint(backups_bp)
app.register_blueprint(updates_bp)
app.register_blueprint(changes_bp)
# Every change made through the API is announced to the open screens, so they show it right away (changes.py)
app.after_request(announce_request_change)

with app.app_context():
    init_db()  # creates calendar_accounts / synced_calendars / events / app_settings / profile tables if missing

# Requests that change something must come from this app's own pages. There is no sign-in (anyone on the home
# network can use it), so without this any web page open in a browser on the network could quietly send a POST
# here (cross-site request forgery). Browsers say where a request comes from in Origin and Sec-Fetch-Site; other
# clients (curl, scripts) don't send them and are let through. ALLOWED_ORIGINS in .env (comma-separated, e.g.
# http://localhost:4200) adds other origins allowed to call the API.
UNSAFE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}


def _allowed_origins():
    return {o.strip().rstrip("/") for o in os.environ.get("ALLOWED_ORIGINS", "").split(",") if o.strip()}


RAW_UPLOADS = {"/api/settings/backup/restore-upload"}


@app.before_request
def same_origin_only():
    if request.method not in UNSAFE_METHODS or not request.path.startswith(("/api/", "/auth/")):
        return None
    origin = request.headers.get("Origin")
    if origin and origin != "null":
        if urlsplit(origin).netloc != request.host and origin.rstrip("/") not in _allowed_origins():
            app.logger.warning("Refused %s %s from origin %s", request.method, request.path, origin)
            abort(403, description="Requests from other sites aren't allowed")
    elif request.headers.get("Sec-Fetch-Site") == "cross-site" or origin == "null":
        abort(403, description="Requests from other sites aren't allowed")
    # A body must be JSON. A form or plain-text body is what a cross-site page can send without the browser asking
    # first, so refusing it closes the gap for browsers that send neither header above.
    # The one upload of a whole file (restoring a backup) is sent as application/octet-stream: not a type a page
    # can send without asking first either, so the same protection holds.
    if request.path in RAW_UPLOADS:
        if request.mimetype != "application/octet-stream":
            abort(415, description="Send the file as application/octet-stream")
        return None
    if request.path.startswith("/api/") and request.content_length and not request.is_json:
        abort(415, description="Send the body as JSON (Content-Type: application/json)")
    return None


# The API always answers in JSON, failures included, so the frontend can show what went wrong
# ({"error": "..."}) instead of trying to read an HTML error page.
@app.errorhandler(HTTPException)
def http_error(exc):
    if request.path.startswith("/api/"):
        return jsonify({"error": exc.description}), exc.code
    return exc


@app.errorhandler(Exception)
def unexpected_error(exc):
    # Registering this handler stops Flask from logging the traceback itself, so log it here
    app.logger.exception("Unhandled error on %s %s", request.method, request.path)
    if request.path.startswith("/api/"):
        # The details stay in the log: they can include paths and data that don't belong on screen
        return jsonify({"error": "Something went wrong on the server. The details are in its log."}), 500
    return "Internal Server Error", 500


FRONTEND_DIR = os.path.join(app.root_path, "frontend")
print("FRONTEND_DIR:", FRONTEND_DIR, "| index.html exists:", os.path.isfile(os.path.join(FRONTEND_DIR, "index.html")))

# Angular app: real files are served as-is, everything else is an Angular route
@app.route("/", defaults={"path": ""})
@app.route("/<path:path>")
def spa(path):
    if path.startswith(("api/", "auth/")):
        abort(404)
    if path and os.path.isfile(os.path.join(FRONTEND_DIR, path)):
        return send_from_directory(FRONTEND_DIR, path)
    return send_from_directory(FRONTEND_DIR, "index.html")


def _auto_sync_on():
    db = get_db()
    try:
        row = db.execute("SELECT value FROM app_settings WHERE key='auto_sync_enabled'").fetchone()
    finally:
        db.close()
    return not (row and row["value"] == "0")


def scheduled_sync():
    # The saved setting is checked on every run as well as pausing the job (blueprints/settings.py), so switching
    # auto-sync off holds even if the switch was handled by another process than the one running the jobs
    if _auto_sync_on():
        run_sync()


# Background sync every 2 minutes — pulls fresh events from every connected
# Google (etc.) account without anyone needing to click anything.
scheduler.add_job(scheduled_sync, "interval", minutes=2, id="calendar_sync")
# Repeating events are made ahead of time (about six months), so top them up as the days pass. Runs once
# at startup too. Separate from the sync job, so it still runs with auto-sync switched off.
scheduler.add_job(
    extend_all_series, "interval", hours=6, id="series_topup",
    next_run_time=datetime.now(), misfire_grace_time=600,
)
# The nightly database backup (blueprints/backups.py). The grace time lets one missed while the machine slept run
# when it wakes; coalesce makes several missed runs one.
scheduler.add_job(scheduled_backup, "cron", hour=BACKUP_HOUR, minute=0, id="nightly_backup",
                  misfire_grace_time=6 * 3600, coalesce=True)
# ...and one soon after starting when none has worked in over a day (the machine was off at night, or it's new).
# Not straight away: startup and the first sync come first.
if backup_overdue():
    scheduler.add_job(scheduled_backup, "date", run_date=datetime.now() + timedelta(minutes=10),
                      id="catch_up_backup")
# Keeps the pictures recipes are missing (recipe_pictures.py: ones that couldn't be fetched before, or from before
# pictures were kept) and tidies away unused ones: soon after starting, then daily
scheduler.add_job(scheduled_recipe_pictures, "interval", hours=24, id="recipe_pictures",
                  next_run_time=datetime.now() + timedelta(minutes=2), misfire_grace_time=3600, coalesce=True)
# Checks GitHub for a newer version (blueprints/updates.py), and a few minutes after starting, after the first sync
scheduler.add_job(scheduled_update_check, "interval", hours=CHECK_HOURS, id="update_check",
                  next_run_time=datetime.now() + timedelta(minutes=3), misfire_grace_time=3600, coalesce=True)
# Apply the saved auto-sync toggle immediately, so a Pi reboot respects
# whatever the user last set in Settings rather than always defaulting to on.
if not _auto_sync_on():
    scheduler.pause_job("calendar_sync")
    logging.info("Auto-sync starts paused (saved setting)")
# One process runs the jobs (see scheduler.py). The lock sits next to the database, so it is per installation.
if claim_scheduler(DB_PATH + ".scheduler.lock"):
    scheduler.start()
    atexit.register(lambda: scheduler.shutdown())
    # Same one process per installation announces the app's .local name on the network (see mdns.py)
    start_announcing()

if __name__ == '__main__':
    # This is Flask's development server. On the Pi, run the app with gunicorn and gunicorn.conf.py instead
    # (gunicorn -c gunicorn.conf.py app:app), which is made for serving and restarts a worker that hangs.
    # Debug mode turns on the interactive debugger, which runs any Python it is sent. The app listens on the
    # whole network, so it is only for development: set FLASK_DEBUG=1 in .env on your own machine, never on the Pi.
    # use_reloader=False is important: Flask's debug reloader spawns a second
    # process, which would otherwise start two competing schedulers
    debug = os.environ.get("FLASK_DEBUG") == "1"
    # PORT in .env, default 5000 (see mdns.py)
    app.run(host='0.0.0.0', port=server_port(), debug=debug, use_reloader=False)