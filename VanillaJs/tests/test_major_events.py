"""Major events: the US holidays are there from the start and fall on the right days, profiles' birthdays are added
by themselves, custom events are added and deleted, and holidays and birthdays are hidden and restored."""
import os
import sys
import tempfile
from datetime import date

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # VanillaJs
sys.path.insert(0, ROOT)
tmp = tempfile.mkdtemp()
# Set before app.py loads .env, which never overrides what is already set
os.environ["CALENDAR_DB_PATH"] = os.path.join(tmp, "test.db")
os.environ["FLASK_SECRET_KEY"] = "test"
os.environ["HERMES_WEBHOOK_URL"] = ""
from cryptography.fernet import Fernet  # noqa: E402
os.environ.setdefault("TOKEN_ENCRYPTION_KEY", Fernet.generate_key().decode())

import app as appmod  # noqa: E402
from holidays import US_HOLIDAYS, date_in, easter  # noqa: E402

c = appmod.app.test_client()


def events(today="2026-12-17"):
    return c.get(f"/api/major-events?today={today}").get_json()


def by_name(name, today="2026-12-17"):
    return next(e for e in events(today) if e["name"] == name)


# --- the rules ---------------------------------------------------------------------------------------------------
assert easter(2026) == date(2026, 4, 5) and easter(2027) == date(2027, 3, 28) and easter(2024) == date(2024, 3, 31)
rules = {k: v[2] for k, v in US_HOLIDAYS.items()}
assert date_in(rules["thanksgiving"], 2026) == date(2026, 11, 26)
assert date_in(rules["memorial_day"], 2026) == date(2026, 5, 25)
assert date_in(rules["labor_day"], 2026) == date(2026, 9, 7)
assert date_in(rules["mlk_day"], 2027) == date(2027, 1, 18)
assert date_in(rules["mothers_day"], 2026) == date(2026, 5, 10)
assert date_in(rules["fathers_day"], 2026) == date(2026, 6, 21)
print("1 ok: holiday rules give the right dates")

# --- holidays from the start -------------------------------------------------------------------------------------
start = events()
assert len(start) == len(US_HOLIDAYS) and all(e["kind"] == "holiday" and not e["hidden"] for e in start), start
assert [e["name"] for e in start[:3]] == ["Christmas Eve", "Christmas", "New Year's Eve"], start[:3]
assert start[0]["next"] == "2026-12-24" and start[0]["rule"] == "December 24"
assert by_name("New Year's Day")["next"] == "2027-01-01"
assert by_name("Thanksgiving")["rule"] == "4th Thursday of November"
assert by_name("Christmas", "2026-12-25")["next"] == "2026-12-25"  # today counts
assert by_name("Christmas", "2026-12-26")["next"] == "2027-12-25"
print("2 ok: the US holidays are there, soonest first, with their next date")

# --- birthdays ---------------------------------------------------------------------------------------------------
kid = c.post("/api/profiles", json={"name": "Emma", "color": "#ff0000", "birth_date": "2018-12-20"}).get_json()["id"]
c.post("/api/profiles", json={"name": "Nobody", "color": "#00ff00"})
leap = c.post("/api/profiles", json={"name": "Leap", "color": "#0000ff", "birth_date": "2016-02-29"}).get_json()["id"]
emma = by_name("Emma's birthday")
assert emma["kind"] == "birthday" and emma["next"] == "2026-12-20" and emma["turning"] == 8, emma
assert emma["emoji"] == "🎂" and emma["profile_id"] == kid
assert by_name("Leap's birthday")["next"] == "2027-02-28"  # no Feb 29 in 2027
assert not any(e["name"] == "Nobody's birthday" for e in events())
assert [e["name"] for e in events()[:2]] == ["Emma's birthday", "Christmas Eve"]
c.put(f"/api/profiles/{kid}", json={"name": "Emma", "color": "#ff0000", "birth_date": "2018-03-01"})
assert by_name("Emma's birthday")["next"] == "2027-03-01"
print("3 ok: profiles' birthdays are added and follow the profile")

# --- custom events -----------------------------------------------------------------------------------------------
r = c.post("/api/major-events", json={"name": " Disney trip ", "date": "2027-02-10", "emoji": "🏰"})
assert r.status_code == 201, r.get_json()
trip = r.get_json()
assert trip["name"] == "Disney trip" and trip["next"] == "2027-02-10" and not trip["yearly"] and trip["emoji"] == "🏰"
r = c.post("/api/major-events", json={"name": "Anniversary", "date": "2015-06-12", "yearly": True})
anniversary = r.get_json()
assert r.status_code == 201 and anniversary["emoji"] == "⭐" and anniversary["yearly"]
assert by_name("Anniversary")["next"] == "2027-06-12"
assert by_name("Disney trip", "2027-03-01")["next"] is None  # a one-off that has passed
assert events("2027-03-01")[-1]["name"] == "Disney trip"  # and goes last
assert c.post("/api/major-events", json={"name": "", "date": "2027-01-01"}).status_code == 400
assert c.post("/api/major-events", json={"name": "X", "date": "soon"}).status_code == 400
assert c.post("/api/major-events", json={"name": "X", "date": "2027-01-01", "yearly": "yes"}).status_code == 400
assert c.post("/api/major-events", json={"name": "X" * 61, "date": "2027-01-01"}).status_code == 400
assert c.delete(f"/api/major-events/{trip['id']}").status_code == 200
assert not any(e["name"] == "Disney trip" for e in events())
print("4 ok: custom events are added, once or yearly, and deleted")

# --- hiding and restoring ----------------------------------------------------------------------------------------
xmas = by_name("Christmas")["id"]
emma_id = by_name("Emma's birthday")["id"]
for event_id in (xmas, emma_id):
    assert c.delete(f"/api/major-events/{event_id}").status_code == 200
assert by_name("Christmas")["hidden"] and by_name("Emma's birthday")["hidden"]
assert by_name("Emma's birthday")["id"] == emma_id  # not made again
r = c.post(f"/api/major-events/{xmas}/restore")
assert r.status_code == 200 and not r.get_json()["hidden"]
assert c.delete("/api/major-events/9999").status_code == 404
assert c.post("/api/major-events/9999/restore").status_code == 404
c.delete(f"/api/profiles/{leap}")
assert not any(e["name"] == "Leap's birthday" for e in events())
print("5 ok: holidays and birthdays are hidden and restored; a deleted profile's birthday goes with it")

print("ALL PASSED")
