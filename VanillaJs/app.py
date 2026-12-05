from dotenv import load_dotenv
load_dotenv()

import atexit
import logging
from flask import Flask, render_template, request, jsonify
import os

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")

from db import get_db, init_db
from scheduler import scheduler
from blueprints.calendar_accounts import calendar_bp, run_sync
from blueprints.events import events_bp
from blueprints.settings import settings_bp

app = Flask(__name__)
app.secret_key = os.environ["FLASK_SECRET_KEY"]
app.register_blueprint(calendar_bp)
app.register_blueprint(events_bp)
app.register_blueprint(settings_bp)

with app.app_context():
    init_db()  # creates calendar_accounts / synced_calendars / events / app_settings tables if missing


@app.route('/')
def shell():
    return render_template('index.html.jinja')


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
    # use_reloader=False is important: Flask's debug reloader spawns a second
    # process, which would otherwise start two competing schedulers
    app.run(host='0.0.0.0', port=5000, debug=True, use_reloader=False)