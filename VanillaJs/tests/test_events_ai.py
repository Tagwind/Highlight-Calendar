"""Events read from a photo (POST /api/events/from-image) against a fake Ollama: what is sent to the model, how
its answer is checked and cleaned, the photos and dates refused, and what the user is told when Ollama can't be
reached or answers badly. Nothing here needs Ollama running."""
import base64
import json
import os
import sys
from datetime import date

os.environ.setdefault("FLASK_SECRET_KEY", "test")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # VanillaJs
sys.path.insert(0, ROOT)

import requests
from flask import Flask

import ai_event_pipeline
from ai_event_pipeline import clean_events
from blueprints.events_ai import events_ai_bp

app = Flask(__name__)
app.register_blueprint(events_ai_bp)
client = app.test_client()

JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 64
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
b64 = lambda data: base64.b64encode(data).decode()


class FakeResponse:
    def __init__(self, status=200, body=None, text=None):
        self.status_code = status
        self.ok = status < 400
        self._body = body
        self.text = text if text is not None else json.dumps(body)

    def json(self):
        if self._body is None:
            raise ValueError("not json")
        return self._body


sent = []


def answer_with(events=None, *, status=200, content=None, error=None):
    """Makes the next requests.post answer like Ollama would."""
    def fake_post(url, json=None, timeout=None):
        sent.append({"url": url, "json": json, "timeout": timeout})
        if error:
            raise error
        if status != 200:
            return FakeResponse(status, {"error": "boom"})
        body = content if content is not None else __import__("json").dumps({"events": events or []})
        return FakeResponse(200, {"message": {"role": "assistant", "content": body}})
    ai_event_pipeline.requests.post = fake_post


def post(body):
    return client.post("/api/events/from-image", json=body)


# --- A good answer comes back cleaned, and the request to Ollama is the one intended ---
answer_with([{
    "title": "  Spring   Bake Sale ", "date": "2026-03-14", "end_date": None, "start_time": "9:00",
    "end_time": "13:00", "location": "School Gym", "notes": "Cash or card.",
}])
r = post({"image": b64(JPEG), "today": "2026-12-16"})
assert r.status_code == 200, r.get_json()
assert r.get_json() == {"events": [{
    "title": "Spring Bake Sale", "date": "2026-03-14", "end_date": None, "start_time": "09:00",
    "end_time": "13:00", "location": "School Gym", "notes": "Cash or card.",
}]}, r.get_json()
req = sent[-1]
assert req["url"] == "http://localhost:11434/api/chat", req["url"]
assert req["json"]["think"] is False and req["json"]["stream"] is False
assert req["json"]["options"]["num_ctx"] == 8192
assert req["json"]["format"] == ai_event_pipeline.EVENTS_SCHEMA
assert req["json"]["messages"][0]["images"] == [b64(JPEG)]
assert "Today is 2026-12-16 (Wednesday)" in req["json"]["messages"][0]["content"]
assert req["timeout"] < 120, "must stay under gunicorn's worker timeout"

# A data: URL and a PNG are fine; no today means the server's date
answer_with([])
r = post({"image": "data:image/png;base64," + b64(PNG)})
assert r.status_code == 200 and r.get_json() == {"events": []}, r.get_json()
assert f"Today is {date.today().isoformat()}" in sent[-1]["json"]["messages"][0]["content"]

# OLLAMA_URL and OLLAMA_VISION_MODEL are used when set
os.environ["OLLAMA_URL"] = "http://192.168.1.20:11434/"
os.environ["OLLAMA_VISION_MODEL"] = "other:7b"
post({"image": b64(JPEG)})
assert sent[-1]["url"] == "http://192.168.1.20:11434/api/chat" and sent[-1]["json"]["model"] == "other:7b"
del os.environ["OLLAMA_URL"], os.environ["OLLAMA_VISION_MODEL"]

# --- Bad requests are refused before Ollama is asked ---
before = len(sent)
for body, message in [
    ({}, "Send the photo"),
    ({"image": 5}, "Send the photo"),
    ({"image": "not base64!!"}, "valid base64"),
    ({"image": b64(b"GIF89a" + b"\x00" * 20)}, "JPEG or PNG"),
    ({"image": "A" * (12 * 1024 * 1024)}, "too large"),
    ({"image": b64(JPEG), "today": "16/12/2026"}, "today must be"),
    ({"image": b64(JPEG), "today": 20261216}, "today must be"),
]:
    r = post(body)
    assert r.status_code == 400 and message in r.get_json()["error"], (message, r.get_json())
assert len(sent) == before, "nothing bad should reach Ollama"

# --- Ollama's problems become messages the user can act on ---
answer_with(error=requests.ConnectionError())
r = post({"image": b64(JPEG)})
assert r.status_code == 503 and "Couldn't reach Ollama" in r.get_json()["error"], r.get_json()

answer_with(error=requests.Timeout())
r = post({"image": b64(JPEG)})
assert r.status_code == 504 and "too long" in r.get_json()["error"], r.get_json()

answer_with(status=404)
r = post({"image": b64(JPEG)})
assert r.status_code == 503 and "ollama pull" in r.get_json()["error"], r.get_json()

answer_with(status=500)
r = post({"image": b64(JPEG)})
assert r.status_code == 502, r.get_json()

answer_with(content="Sure! Here are the events: ...")
r = post({"image": b64(JPEG)})
assert r.status_code == 502 and "couldn't be read" in r.get_json()["error"], r.get_json()

answer_with(content=json.dumps({"something": "else"}))
r = post({"image": b64(JPEG)})
assert r.status_code == 502 and "expected shape" in r.get_json()["error"], r.get_json()

# --- Cleaning what the model said ---
base = {"title": "T", "date": "2026-05-01", "end_date": None, "start_time": None, "end_time": None,
        "location": None, "notes": None}
ev = lambda **kw: {**base, **kw}
cleaned = clean_events({"events": [
    ev(title="   "),                                   # no title: dropped
    ev(date="2026-02-30"),                             # not a real date: dropped
    ev(date="May 1st"),                                # not ISO: dropped
    "not an object",                                   # dropped
    ev(title="All day"),                               # kept as all-day
    ev(title="Bad time", start_time="25:00", end_time="26:00"),       # bad start: all-day, end dropped too
    ev(title="Backwards", start_time="14:00", end_time="13:00"),      # end before start: end dropped
    ev(title="Overnight", start_time="22:00", end_time="02:00", end_date="2026-05-02"),  # fine over two days
    ev(title="Odd end day", end_date="2026-04-30"),                   # end_date before date: dropped
    ev(title="x" * 500, notes=" a \n b ", location=""),               # trimmed and squeezed
]})
titles = [e["title"] for e in cleaned]
assert titles == ["All day", "Bad time", "Backwards", "Overnight", "Odd end day", "x" * 200], titles
by = {e["title"]: e for e in cleaned}
assert by["Bad time"]["start_time"] is None and by["Bad time"]["end_time"] is None
assert by["Backwards"]["start_time"] == "14:00" and by["Backwards"]["end_time"] is None
assert by["Overnight"]["end_time"] == "02:00" and by["Overnight"]["end_date"] == "2026-05-02"
assert by["Odd end day"]["end_date"] is None
assert by["x" * 200]["notes"] == "a b" and by["x" * 200]["location"] is None

# At most MAX_EVENTS come back from one photo
many = clean_events({"events": [ev(title=f"E{i}") for i in range(500)]})
assert len(many) == ai_event_pipeline.MAX_EVENTS, len(many)

print("ALL PASSED")
