"""Live updates: tells every open screen, as it happens, that some data changed, so a task ticked off on a phone shows
on the wall display within a second instead of at the next minute's refresh.

How it works
  - Something changes: app.py announces it after every successful change made through the API (POST, PUT, PATCH or
    DELETE), naming it after the blueprint that made it ("tasks", "events", "meals", ...). Work done outside a
    request announces itself: the calendar sync ("events", "calendar_accounts") and backend notifications
    ("notifications").
  - Screens listen on GET /api/changes/stream, a Server-Sent Events stream (one connection each, kept open). Each
    change arrives as one line of JSON: {"topics": ["tasks"], "by": "<tab id>"}. The screen reloads what depends on
    those topics (services/live-updates.service.ts). `by` is the X-Client-Id the change was sent with, so the tab
    that made a change, which already shows it, can skip reloading.
  - A comment line is sent every HEARTBEAT_SECONDS while nothing changes. It keeps proxies and phones from closing
    a quiet connection, and lets the server notice a screen that has gone.

In memory, in this process: the app runs as one process (gunicorn.conf.py). Each open stream holds one of
gunicorn's threads, so at most MAX_STREAMS are served at once, leaving threads for ordinary requests; a screen
refused one keeps working on its slower timed refresh and tries again later.
"""
import json
import logging
import threading
from collections import deque

from flask import Blueprint, Response, request

logger = logging.getLogger(__name__)
changes_bp = Blueprint("changes", __name__)

HEARTBEAT_SECONDS = 20
# Leaves threads for ordinary requests: gunicorn.conf.py runs 32
MAX_STREAMS = 24
# Changes remembered for streams catching up between two waits; one that falls further behind reloads everything
KEPT_CHANGES = 200
# Tells the browser how long to wait before reconnecting after the connection drops (milliseconds)
RECONNECT_MS = 3000

_cond = threading.Condition()
_log = deque(maxlen=KEPT_CHANGES)  # (sequence number, topics, by)
_seq = 0
_streams = 0
_closing = False


def publish(*topics, by=None):
    """Announces that data under these topics changed. Safe from any thread; call it after the change is committed,
    or a screen could load the data before it changes."""
    global _seq
    topics = sorted({t for t in topics if t})
    if not topics:
        return
    with _cond:
        _seq += 1
        _log.append((_seq, topics, by))
        _cond.notify_all()


def close_streams():
    """Ends every open stream, so the server can stop without waiting for them (gunicorn.conf.py, on shutdown)."""
    global _closing
    with _cond:
        _closing = True
        _cond.notify_all()


def _event(data):
    return f"data: {json.dumps(data, separators=(',', ':'))}\n\n"


def stream_events():
    """The stream's text, piece by piece: what changed since it started, and a heartbeat while nothing does."""
    with _cond:
        seen = _seq
    yield f"retry: {RECONNECT_MS}\n: connected\n\n"
    while True:
        with _cond:
            if not _closing and _seq == seen:
                _cond.wait(timeout=HEARTBEAT_SECONDS)
            if _closing:
                return
            missed = bool(_log) and _log[0][0] > seen + 1
            new = [entry for entry in _log if entry[0] > seen]
            seen = _seq
        if missed:
            # Fell behind what is kept: reload everything rather than miss something
            yield _event({"topics": ["*"], "by": None})
        else:
            for _, topics, by in new:
                yield _event({"topics": topics, "by": by})
        if not new and not missed:
            yield ": keep-alive\n\n"


class _CountedStream:
    """The stream's body. The server calls close() when the stream ends for any reason (the screen went away, noticed
    at the next write; the server stopping), even if it never started, which a generator's `finally` wouldn't see."""

    def __init__(self):
        self._events = stream_events()
        self._closed = False

    def __iter__(self):
        return self._events

    def close(self):
        global _streams
        if self._closed:
            return
        self._closed = True
        self._events.close()
        with _cond:
            _streams -= 1


@changes_bp.route("/api/changes/stream")
def stream():
    global _streams
    with _cond:
        stopping, busy = _closing, _streams >= MAX_STREAMS
        if not (stopping or busy):
            _streams += 1
    if stopping:
        return {"error": "The server is restarting"}, 503
    if busy:
        logger.warning("Live updates refused a screen: %d streams already open", MAX_STREAMS)
        return {"error": "Too many screens are listening for live updates"}, 503
    return Response(_CountedStream(), mimetype="text/event-stream", headers={
        "Cache-Control": "no-cache",
        "X-Accel-Buffering": "no",  # a proxy in front (nginx) mustn't hold the events back
    })


def announce_request_change(response):
    """app.py's after_request: a change made through the API is announced under its blueprint's name."""
    if (request.method in ("POST", "PUT", "PATCH", "DELETE") and request.path.startswith("/api/")
            and 200 <= response.status_code < 300 and request.blueprint):
        publish(request.blueprint, by=request.headers.get("X-Client-Id") or None)
    return response
