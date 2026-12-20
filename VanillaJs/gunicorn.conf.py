"""Production server settings. Run from this folder: gunicorn -c gunicorn.conf.py app:app

One worker, on purpose: the app keeps state in its process (the background sync and its lock, the scheduler),
so a second worker would not share it. scheduler.py makes sure only one process runs the jobs anyway, but every
request should also see the same sync lock. Threads let one worker serve several requests at once, which is plenty
for a household.

Each open screen keeps one live-updates stream open (changes.py), and each stream holds a thread for as long as the
screen is open. changes.MAX_STREAMS (24) caps them, so with 32 threads at least 8 are always left for requests.
"""
import os

from dotenv import load_dotenv

load_dotenv()

# PORT in .env, default 5000. PORT=80 drops the ':port' from the address, but ports below 1024 are kept for root:
# the systemd service needs AmbientCapabilities=CAP_NET_BIND_SERVICE (see docs/SETUP_NOTES.md)
bind = f"0.0.0.0:{os.environ.get('PORT') or 5000}"
workers = 1
threads = 32
# Long enough for a request that waits for a sync to finish (sync_lock waits up to 30 seconds) and then pushes
timeout = 120
graceful_timeout = 30
# Not preloaded: the app starts its scheduler thread when imported, and threads don't survive the fork into a worker
preload_app = False
accesslog = "-"
errorlog = "-"
loglevel = "info"


def post_worker_init(worker):
    """Ends the live-updates streams when the worker is told to stop (a restart, a deploy). Otherwise each open screen's
    stream would hold the stop up for graceful_timeout. The screens reconnect to the new worker by themselves."""
    import signal

    from changes import close_streams

    stop = signal.getsignal(signal.SIGTERM)

    def on_term(signum, frame):
        close_streams()
        if callable(stop):
            stop(signum, frame)

    signal.signal(signal.SIGTERM, on_term)
    signal.siginterrupt(signal.SIGTERM, False)  # as gunicorn sets it: the signal mustn't break off active requests
