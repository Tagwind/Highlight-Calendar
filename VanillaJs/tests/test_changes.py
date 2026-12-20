"""Live updates (changes.py): changes made through the API, the sync and backend notifications are announced on
the stream, at once, with who made them; failed or read-only requests aren't; the stream sends heartbeats, catches
up after falling behind, is capped, and ends when the server stops."""
import json
import os
import queue
import sys
import tempfile
import threading
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # VanillaJs
sys.path.insert(0, ROOT)
tmp = tempfile.mkdtemp()
os.environ["CALENDAR_DB_PATH"] = os.path.join(tmp, "test.db")
os.environ["FLASK_SECRET_KEY"] = "test"
from cryptography.fernet import Fernet  # noqa: E402
os.environ["TOKEN_ENCRYPTION_KEY"] = Fernet.generate_key().decode()

import app as appmod  # noqa: E402
import changes  # noqa: E402
from blueprints.notifications import send_notification  # noqa: E402
from sync_engine import run_sync  # noqa: E402

c = appmod.app.test_client()


def events_after(action, wait=2.0):
    """Runs `action`, and returns the change events a stream that was open meanwhile received."""
    got = queue.Queue()
    done = threading.Event()
    stream = changes.stream_events()
    assert next(stream).startswith("retry:")  # the opening chunk: reconnect delay

    def listen():
        for chunk in stream:
            if done.is_set():
                break  # ends the stream from its own thread, as the server does
            if chunk.startswith("data: "):
                got.put(json.loads(chunk[len("data: "):]))
    thread = threading.Thread(target=listen, daemon=True)
    thread.start()
    time.sleep(0.05)
    action()
    out, deadline = [], time.monotonic() + wait
    while time.monotonic() < deadline:
        try:
            out.append(got.get(timeout=0.1))
        except queue.Empty:
            if out:
                break
    done.set()
    return out


# --- changes through the API are announced under the blueprint's name, with who made them ----------------------
started = time.monotonic()
got = events_after(lambda: c.post("/api/lists", json={"name": "Hardware", "color": "#3366cc"}, headers={"X-Client-Id": "tab-1"}))
assert got == [{"topics": ["lists"], "by": "tab-1"}], got
assert time.monotonic() - started < 1.5, "announced at once, not at the next heartbeat"
got = events_after(lambda: c.put("/api/settings/calendar-name", json={"name": "Home"}))
assert got == [{"topics": ["settings"], "by": None}], got
# A failed change and a read change nothing, so nothing is announced
assert events_after(lambda: c.post("/api/lists", json={}), wait=0.5) == []
assert events_after(lambda: c.get("/api/lists"), wait=0.5) == []
print("1 ok: a change through the API is announced at once with its blueprint and sender; failures and reads aren't")

# --- changes made outside a request announce themselves ----------------------------------------------------------
got = events_after(lambda: send_notification("Something happened"))
assert got == [{"topics": ["notifications"], "by": None}], got
got = events_after(lambda: run_sync())  # no accounts: nothing came in, but status and notifications may change
assert got == [{"topics": ["calendar_accounts", "notifications"], "by": None}], got
print("2 ok: backend notifications and the sync announce themselves")

# --- heartbeat, catching up, several changes ---------------------------------------------------------------------
changes.HEARTBEAT_SECONDS = 0.1
stream = changes.stream_events()
next(stream)
assert next(stream) == ": keep-alive\n\n"
# Two changes while the stream isn't reading: both arrive, in order
changes.publish("tasks", by="a")
changes.publish("rewards", "tasks", by="b")
assert json.loads(next(stream)[6:]) == {"topics": ["tasks"], "by": "a"}
assert json.loads(next(stream)[6:]) == {"topics": ["rewards", "tasks"], "by": "b"}
# Fallen further behind than is kept: told to reload everything
for i in range(changes.KEPT_CHANGES + 5):
    changes.publish("tasks")
assert json.loads(next(stream)[6:]) == {"topics": ["*"], "by": None}
stream.close()
print("3 ok: heartbeats while quiet; changes arrive in order; a stream that fell behind reloads everything")

# --- the endpoint: an event stream, capped, counted down when screens go -----------------------------------------
responses = []
for _ in range(changes.MAX_STREAMS):
    r = c.get("/api/changes/stream", buffered=False)
    assert r.status_code == 200 and r.mimetype == "text/event-stream", (r.status_code, r.mimetype)
    assert r.headers["Cache-Control"] == "no-cache"
    responses.append(r)
assert next(iter(responses[0].response)).startswith(b"retry:")
r = c.get("/api/changes/stream", buffered=False)
assert r.status_code == 503 and "Too many" in r.get_json()["error"], r.status_code
for r in responses:
    r.close()  # the screen went away: its place is free again, even for a stream that never started
assert changes._streams == 0, changes._streams
r = c.get("/api/changes/stream", buffered=False)
assert r.status_code == 200
r.close()
print("4 ok: the stream endpoint is capped, and a closed stream frees its place")

# --- stopping the server ends every stream -----------------------------------------------------------------------
changes.HEARTBEAT_SECONDS = 30
stream = changes.stream_events()
next(stream)
ended = threading.Event()
threading.Thread(target=lambda: (list(stream), ended.set()), daemon=True).start()
time.sleep(0.05)
changes.close_streams()
assert ended.wait(2), "the stream ended without waiting for its heartbeat"
assert c.get("/api/changes/stream").status_code == 503  # and no new ones start while stopping
print("5 ok: stopping the server ends the open streams")

print("ALL PASSED")
