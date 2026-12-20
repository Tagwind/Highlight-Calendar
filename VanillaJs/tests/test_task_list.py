"""GET /api/tasks: every task, due today or not, for the companion app's task list. Done one-off chores are marked
finished; repeating and seasonal ones never are."""
import os
import sys
import tempfile
from datetime import date, timedelta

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
from db import get_db  # noqa: E402

c = appmod.app.test_client()

db = get_db()
emma = db.execute("INSERT INTO profiles (name, color) VALUES ('Emma', '#123456')").lastrowid
jack = db.execute("INSERT INTO profiles (name, color) VALUES ('Jack', '#654321')").lastrowid
db.commit()
db.close()

today = date.today()
later = (today + timedelta(days=10)).isoformat()


def make(**body):
    r = c.post("/api/tasks", json={"kind": "chore", "start_date": today.isoformat(), **body})
    assert r.status_code == 201, r.get_json()
    return r.get_json()["ids"]


teeth = make(title="Brush teeth", kind="routine", bucket="morning", profile_ids=[emma, jack], stars=1,
             recurrence={"freq": "daily", "interval": 1, "ends": {"type": "never"}})
dentist = make(title="Dentist", profile_ids=[emma], start_date=later)
trash = make(title="Trash", up_for_grabs=True, stars=2)
gutters = make(title="Gutters", honey_do=True, season="fall")

listed = c.get("/api/tasks").get_json()
assert sorted(t["id"] for t in listed) == sorted(teeth + dentist + trash + gutters), listed
by_id = {t["id"]: t for t in listed}
assert by_id[dentist[0]]["start_date"] == later and by_id[dentist[0]]["list"] == "profile"
assert {by_id[i]["profile_id"] for i in teeth} == {emma, jack}
assert by_id[teeth[0]]["recurrence"]["freq"] == "daily"
assert by_id[trash[0]]["list"] == "grabs" and by_id[trash[0]]["profile_id"] is None
assert by_id[gutters[0]]["list"] == "honey_do" and by_id[gutters[0]]["season"] == "fall"
assert not any(t["finished"] for t in listed)
assert listed[0]["kind"] == "routine"  # routines first, as on the task screen
print("1 ok: every task is listed, including ones not due today, with whose list it is on")

assert c.post(f"/api/tasks/{trash[0]}/complete", json={"day": today.isoformat(), "profile_id": jack}).status_code < 300
assert c.post(f"/api/tasks/{teeth[0]}/complete", json={"day": today.isoformat()}).status_code < 300
by_id = {t["id"]: t for t in c.get("/api/tasks").get_json()}
assert by_id[trash[0]]["finished"] is True
assert by_id[teeth[0]]["finished"] is False
print("2 ok: a done one-off is finished; a repeating task done today is not")

print("ALL PASSED")
