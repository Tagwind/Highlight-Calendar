"""Events read from a photo (POST /api/events/from-image) against a fake Ollama and a throwaway database: what is
sent to the model, how its answer is checked and cleaned, the photos and dates refused, and what the user is told
when Ollama can't be reached or answers badly. What is found is saved as pending events (GET/DELETE
/api/pending-events), which are covered here too. Nothing here needs Ollama running."""
import base64
import json
import os
import sys
import tempfile
from datetime import date

tmp = tempfile.mkdtemp()
os.environ["CALENDAR_DB_PATH"] = os.path.join(tmp, "test.db")
os.environ.setdefault("FLASK_SECRET_KEY", "test")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # VanillaJs
sys.path.insert(0, ROOT)

import requests
from flask import Flask

import ai_event_pipeline
from ai_event_pipeline import clean_events
from blueprints.events_ai import events_ai_bp
from blueprints.pending_events import pending_bp
from db import get_db, init_db

init_db()
app = Flask(__name__)
app.register_blueprint(events_ai_bp)
app.register_blueprint(pending_bp)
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
found = r.get_json()["events"]
assert len(found) == 1, found
bake_sale = found[0]
assert {k: bake_sale[k] for k in ("title", "date", "end_date", "start_time", "end_time", "location", "notes")} == {
    "title": "Spring Bake Sale", "date": "2026-03-14", "end_date": None, "start_time": "09:00",
    "end_time": "13:00", "location": "School Gym", "notes": "Cash or card.",
}, bake_sale
assert isinstance(bake_sale["id"], int) and bake_sale["batch_id"] and bake_sale["source"] == "photo", bake_sale
assert bake_sale["created_at"].endswith("Z"), bake_sale
# Saved before answering, so it is still there if the app closed mid-scan
assert client.get("/api/pending-events").get_json() == [bake_sale]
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
assert r.status_code == 200 and r.get_json() == {"events": [], "unknown_profiles": [], "corrected_profiles": []}, r.get_json()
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

# --- Pending events ---
def pending():
    return client.get("/api/pending-events").get_json()

# Nothing found, or Ollama failing, saves nothing
before = pending()
answer_with([])
post({"image": b64(JPEG)})
answer_with(error=requests.ConnectionError())
post({"image": b64(JPEG)})
assert pending() == before, pending()

# A second photo with two events: the newest batch comes first, its events in the order found
answer_with([{**base, "title": "Book Fair"}, {**base, "title": "Pizza Night"}])
two = post({"image": b64(JPEG)}).get_json()["events"]
assert two[0]["batch_id"] == two[1]["batch_id"] != bake_sale["batch_id"]
assert [p["title"] for p in pending()] == ["Book Fair", "Pizza Night", "Spring Bake Sale"], pending()

# Removing one (added to the calendar, or dismissed); doing it again is a 404, which the app treats as done
r = client.delete(f"/api/pending-events/{two[0]['id']}")
assert r.status_code == 200 and r.get_json() == {"deleted": two[0]["id"]}, r.get_json()
assert [p["title"] for p in pending()] == ["Pizza Night", "Spring Bake Sale"], pending()
r = client.delete(f"/api/pending-events/{two[0]['id']}")
assert r.status_code == 404 and "no longer waiting" in r.get_json()["error"], r.get_json()

# The table refuses an empty title even if something skipped the cleaning
db = get_db()
try:
    db.execute("INSERT INTO pending_events (batch_id, source, title, date, created_at) VALUES ('b', 'photo', '', "
               "'2026-01-01', '2026-01-01T00:00:00Z')")
    raise AssertionError("an empty title should be refused")
except __import__("sqlite3").IntegrityError:
    pass
finally:
    db.close()

# --- Where it came from: Hermes passes the email's sender ---
answer_with([{**base, "title": "Soccer"}])
r = post({"image": b64(JPEG), "source": "email", "source_detail": "  Sam   <sam@example.com> "})
ev = r.get_json()["events"][0]
assert ev["source"] == "email" and ev["source_detail"] == "Sam <sam@example.com>", ev
for body, message in [({"source": "fax"}, "source must be one of"), ({"source_detail": 5}, "must be text")]:
    r = post({"image": b64(JPEG), **body})
    assert r.status_code == 400 and message in r.get_json()["error"], r.get_json()

# --- Without `today`, it is today in the calendar's time zone (Settings), not the server's ---
from datetime import datetime
from zoneinfo import ZoneInfo
for zone in ("Pacific/Kiritimati", "Pacific/Pago_Pago"):  # UTC+14 and UTC-11: a day apart most of the time
    db = get_db()
    db.execute("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('time_zone', ?)", (zone,))
    db.commit()
    db.close()
    answer_with([])
    post({"image": b64(JPEG)})
    expected = datetime.now(ZoneInfo(zone)).date().isoformat()
    assert f"Today is {expected}" in sent[-1]["json"]["messages"][0]["content"], (zone, expected)
db = get_db()
db.execute("DELETE FROM app_settings WHERE key = 'time_zone'")
db.commit()
db.close()

# --- An event written in an email's text, handed over by Hermes ---
r = client.post("/api/pending-events", json={
    "title": " Dinner at Joe's ", "date": "2027-01-08", "start_time": "19:00", "end_time": "18:00",
    "location": "Joe's", "source": "email", "source_detail": "pat@example.com", "id": 999, "batch_id": "mine",
})
assert r.status_code == 201, r.get_json()
dinner = r.get_json()["events"][0]
assert r.get_json()["unknown_profiles"] == []
assert dinner["title"] == "Dinner at Joe's" and dinner["start_time"] == "19:00", dinner
assert dinner["end_time"] is None, "an end before the start is left off"
assert dinner["id"] != 999 and dinner["batch_id"] != "mine", "ids are the server's own"
assert dinner["source"] == "email" and dinner["source_detail"] == "pat@example.com", dinner
assert pending()[0]["id"] == dinner["id"], "newest first"
r = client.post("/api/pending-events", json={"title": "Nap"})
assert r.status_code == 400, r.get_json()
assert "title and a date" in r.get_json()["error"]
for body in [{"title": "", "date": "2027-01-08"}, {"title": "X", "date": "next friday"}, {"title": "X", "date": "2027-02-30"}]:
    r = client.post("/api/pending-events", json=body)
    assert r.status_code == 400, (body, r.get_json())
r = client.post("/api/pending-events", json={"title": "Nap", "date": "2027-01-09"})
assert r.status_code == 201 and r.get_json()["events"][0]["source"] == "chat", r.get_json()
r = client.post("/api/pending-events", json={"title": "Nap", "date": "2027-01-09", "source": "carrier pigeon"})
assert r.status_code == 400, r.get_json()

# --- Who events are for: profile names, as listed in an email subject ---
db = get_db()
ids = {}
for name in ("Emma", "Jack Smith", "Family", "Sam Lee", "Sam Park"):
    ids[name] = db.execute("INSERT INTO profiles (name, color) VALUES (?, '#123456')", (name,)).lastrowid
db.commit()
db.close()

def add(**body):
    return client.post("/api/pending-events", json={"title": "Practice", "date": "2027-02-01", **body})

# Case and spacing don't matter; a first name is enough when only one profile has it; a list works as well as text
r = add(profiles="  emma ,JACK,  family ")
assert r.status_code == 201, r.get_json()
assert r.get_json()["events"][0]["profile_ids"] == [ids["Emma"], ids["Jack Smith"], ids["Family"]], r.get_json()
assert r.get_json()["unknown_profiles"] == []
r = add(profiles=["Jack  Smith", "Emma, Family", "emma"])
assert r.get_json()["events"][0]["profile_ids"] == [ids["Jack Smith"], ids["Emma"], ids["Family"]], r.get_json()

# Names that match nothing, or more than one profile by first name, come back so Hermes can say so
r = add(profiles="Emma, Ghost, Sam")
assert r.get_json()["events"][0]["profile_ids"] == [ids["Emma"]], r.get_json()
assert r.get_json()["unknown_profiles"] == ["Ghost", "Sam"], r.get_json()
assert r.get_json()["corrected_profiles"] == [], r.get_json()

# Typos: a letter missing, extra or wrong, or two swapped, when only one profile is that near
r = add(profiles="Emmma, Jak, Famliy, jack smiht")
assert r.get_json()["events"][0]["profile_ids"] == [ids["Emma"], ids["Jack Smith"], ids["Family"]], r.get_json()
assert r.get_json()["unknown_profiles"] == [], r.get_json()
assert r.get_json()["corrected_profiles"] == [
    {"typed": "Emmma", "profile": "Emma"}, {"typed": "Jak", "profile": "Jack Smith"},
    {"typed": "Famliy", "profile": "Family"}, {"typed": "jack smiht", "profile": "Jack Smith"},
], r.get_json()
# ...but not when two profiles are as near ("Sma": Sam Lee or Sam Park?), the name is too short to guess at,
# or it's too far off
r = add(profiles="Sma, Em, Emmmaaa, Jason")
assert r.get_json()["events"][0]["profile_ids"] == [], r.get_json()
assert r.get_json()["unknown_profiles"] == ["Sma", "Em", "Emmmaaa", "Jason"], r.get_json()
r = add(profiles="Nobody")
assert r.status_code == 201 and r.get_json()["events"][0]["profile_ids"] == [], "still saved, just for no one"

# Bad lists are refused
for bad in [5, ["Emma", 5], ["x" * 61], ", ".join(f"P{i}" for i in range(21))]:
    r = add(profiles=bad)
    assert r.status_code == 400 and "profile" in r.get_json()["error"].lower(), (bad if len(str(bad)) < 50 else "long", r.get_json())

# A photo's events are all for the profiles given
answer_with([{**base, "title": "Game 1"}, {**base, "title": "Game 2"}])
r = post({"image": b64(JPEG), "source": "email", "profiles": "Jack, Ghost"})
assert [e["profile_ids"] for e in r.get_json()["events"]] == [[ids["Jack Smith"]], [ids["Jack Smith"]]], r.get_json()
assert r.get_json()["unknown_profiles"] == ["Ghost"], r.get_json()
answer_with([])
r = post({"image": b64(JPEG), "profiles": "Ghost"})
assert r.get_json() == {"events": [], "unknown_profiles": ["Ghost"], "corrected_profiles": []}, r.get_json()

# Listed with their profiles; a profile deleted since drops out of the list
game = next(p for p in pending() if p["title"] == "Game 1")
assert game["profile_ids"] == [ids["Jack Smith"]], game
db = get_db()
db.execute("DELETE FROM profiles WHERE id = ?", (ids["Jack Smith"],))
db.commit()
db.close()
game = next(p for p in pending() if p["title"] == "Game 1")
assert game["profile_ids"] == [], game

# --- The notification center says while events are waiting, and clicking it opens the review list ---
def review_notifications():
    db = get_db()
    try:
        return [dict(r) for r in db.execute("SELECT * FROM notifications WHERE key = 'pending-events'")]
    finally:
        db.close()

def clear_pending():
    for p in pending():
        assert client.delete(f"/api/pending-events/{p['id']}").status_code == 200

clear_pending()
assert review_notifications() == [], "goes once nothing is waiting"

answer_with([])
post({"image": b64(JPEG)})
assert review_notifications() == [], "nothing found, nothing to say"

answer_with([{**base, "title": "Bake sale"}, {**base, "title": "Book fair"}])
post({"image": b64(JPEG), "source": "email", "source_detail": "Pat <pat@example.com>"})
[n] = review_notifications()
assert n["title"] == "2 events ready for review", n
assert n["description"] == "Emailed by Pat <pat@example.com>: Bake sale, Book fair", n
assert n["action_type"] == "open-review" and n["expires_at"] is None, "clickable, and stays until dismissed"

# Another batch replaces it, with the new total and the newest events
add(title="Dentist")
[n2] = review_notifications()
assert n2["title"] == "3 events ready for review" and n2["description"] == "Sent to Hermes: Dentist", n2

# Checking one updates the count without making it new again; checking the last takes it away
first = pending()[0]
client.delete(f"/api/pending-events/{first['id']}")
[n3] = review_notifications()
assert n3["title"] == "2 events ready for review" and n3["created_at"] == n2["created_at"], n3
clear_pending()
assert review_notifications() == [], "nothing left to check"

# A notification that can't be sent never loses the events
import blueprints.pending_events as pe
real = pe.upsert_notification
pe.upsert_notification = lambda *a, **k: (_ for _ in ()).throw(RuntimeError("boom"))
try:
    r = add(title="Still saved")
    assert r.status_code == 201 and [p["title"] for p in pending()] == ["Still saved"], r.get_json()
finally:
    pe.upsert_notification = real

print("ALL PASSED")
