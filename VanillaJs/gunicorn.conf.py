"""Production server settings. Run from this folder: gunicorn -c gunicorn.conf.py app:app

One worker, on purpose: the app keeps state in its process (the background sync and its lock, the scheduler),
so a second worker would not share it. scheduler.py makes sure only one process runs the jobs anyway, but every
request should also see the same sync lock. Threads let one worker serve several requests at once, which is plenty
for a household.
"""
import os

from dotenv import load_dotenv

load_dotenv()

# PORT in .env, default 5000. PORT=80 drops the ':port' from the address, but ports below 1024 are kept for root:
# the systemd service needs AmbientCapabilities=CAP_NET_BIND_SERVICE (see docs/SETUP_NOTES.md)
bind = f"0.0.0.0:{os.environ.get('PORT') or 5000}"
workers = 1
threads = 8
# Long enough for a request that waits for a sync to finish (sync_lock waits up to 30 seconds) and then pushes
timeout = 120
graceful_timeout = 30
# Not preloaded: the app starts its scheduler thread when imported, and threads don't survive the fork into a worker
preload_app = False
accesslog = "-"
errorlog = "-"
loglevel = "info"
