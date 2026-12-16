"""
The single shared APScheduler instance. Kept in its own module (rather than
inside app.py) so both app.py and blueprints/settings.py can import and
control the same scheduler without a circular import.

Only one process may run it: two would sync at the same time, and the sync lock (sync_engine.sync_lock) only works
within a process, so they could push the same change twice. claim_scheduler() makes sure of that, so a server
started with several workers, or the app started twice by mistake, still syncs from one process only.
"""

import logging
import os

from apscheduler.schedulers.background import BackgroundScheduler

logger = logging.getLogger(__name__)

scheduler = BackgroundScheduler()
_lock_file = None  # kept open while the process runs: closing it would let the lock go


def claim_scheduler(lock_path):
    """True if this process gets to run the scheduler: it holds an exclusive lock on `lock_path` until it exits
    (the operating system lets it go even after a crash). False if another process already has it."""
    global _lock_file
    if _lock_file is not None:
        return True
    handle = open(lock_path, "a+")
    try:
        handle.seek(0)
        if os.name == "nt":
            import msvcrt
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        handle.close()
        logger.warning("Another process is running the background jobs (lock %s held); this one won't", lock_path)
        return False
    _lock_file = handle
    return True
