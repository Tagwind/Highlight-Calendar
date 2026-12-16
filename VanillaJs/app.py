from dotenv import load_dotenv
load_dotenv()

import atexit
from datetime import datetime
import logging
from flask import Flask, render_template, request, jsonify, send_from_directory, abort
from werkzeug.exceptions import HTTPException
import os

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")

from db import get_db, init_db
from scheduler import scheduler
from blueprints.calendar_accounts import calendar_bp, run_sync
from blueprints.events import events_bp, extend_all_series
from blueprints.settings import settings_bp
from blueprints.profiles import profiles_bp
from blueprints.tasks import tasks_bp
from blueprints.notifications import notifications_bp

app = Flask(__name__)
app.secret_key = os.environ["FLASK_SECRET_KEY"]
app.register_blueprint(calendar_bp)
app.register_blueprint(events_bp)
app.register_blueprint(settings_bp)
app.register_blueprint(profiles_bp)
app.register_blueprint(tasks_bp)
app.register_blueprint(notifications_bp)

with app.app_context():
    init_db()  # creates calendar_accounts / synced_calendars / events / app_settings / profile tables if missing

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

# The old vanilla UI stays reachable for side-by-side comparison
@app.route('/legacy')
def shell():
    return render_template('index.html.jinja')

# Angular app: real files are served as-is, everything else is an Angular route
@app.route("/", defaults={"path": ""})
@app.route("/<path:path>")
def spa(path):
    if path.startswith(("api/", "auth/")):
        abort(404)
    if path and os.path.isfile(os.path.join(FRONTEND_DIR, path)):
        return send_from_directory(FRONTEND_DIR, path)
    return send_from_directory(FRONTEND_DIR, "index.html")

@app.route('/view/calendar')
def view_calendar():
    return render_template('views/calendar.html')


@app.route('/view/rewards')
def view_rewards():
    return "<h3>Rewards program</h3><p>points: 5</p>"


@app.route('/view/settings')
def view_settings():
    return "<h3>System Settings</h3><button>Restart Pi</button>"

# Background sync every 2 minutes — pulls fresh events from every connected
# Google (etc.) account without anyone needing to click anything.
scheduler.add_job(run_sync, "interval", minutes=2, id="calendar_sync")
# Repeating events are made ahead of time (about six months), so top them up as the days pass. Runs once
# at startup too. Separate from the sync job, so it still runs with auto-sync switched off.
scheduler.add_job(
    extend_all_series, "interval", hours=6, id="series_topup",
    next_run_time=datetime.now(), misfire_grace_time=600,
)
scheduler.start()
atexit.register(lambda: scheduler.shutdown())

# Apply the saved auto-sync toggle immediately, so a Pi reboot respects
# whatever the user last set in Settings rather than always defaulting to on.
with app.app_context():
    db = get_db()
    row = db.execute("SELECT value FROM app_settings WHERE key='auto_sync_enabled'").fetchone()
    db.close()
    if row and row["value"] == "0":
        scheduler.pause_job("calendar_sync")
        logging.info("Auto-sync starts paused (saved setting)")

if __name__ == '__main__':
    # Debug mode turns on the interactive debugger, which runs any Python it is sent. The app listens on the
    # whole network, so it is only for development: set FLASK_DEBUG=1 in .env on your own machine, never on the Pi.
    # use_reloader=False is important: Flask's debug reloader spawns a second
    # process, which would otherwise start two competing schedulers
    debug = os.environ.get("FLASK_DEBUG") == "1"
    app.run(host='0.0.0.0', port=5000, debug=debug, use_reloader=False)