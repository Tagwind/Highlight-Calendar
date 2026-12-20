"""Backups (blueprints/backups.py): a backup is a whole, checked copy of the database; only the newest are kept; a
chosen folder must exist and be writable and is never created; a failed backup is noticed and notified until one
works; an overdue backup is spotted. Also: only the newest pre-migration copies are kept (db.py)."""
import os
import shutil
import sqlite3
import sys
import tempfile
from datetime import datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # VanillaJs
sys.path.insert(0, ROOT)
tmp = tempfile.mkdtemp()
os.environ["CALENDAR_DB_PATH"] = os.path.join(tmp, "test.db")
os.environ["FLASK_SECRET_KEY"] = "test"
from cryptography.fernet import Fernet  # noqa: E402
os.environ["TOKEN_ENCRYPTION_KEY"] = Fernet.generate_key().decode()

import app as appmod  # noqa: E402
import db as dbmod  # noqa: E402
from blueprints import backups  # noqa: E402
from db import get_db  # noqa: E402

c = appmod.app.test_client()
c.post("/api/profiles", json={"name": "Emma", "color": "#3366cc"})


def notifications():
    return [n["title"] for n in c.get("/api/notifications").get_json()]


# --- the default folder, beside the database ---------------------------------------------------------------------
s = c.get("/api/settings/backup").get_json()
assert s["folder"] == "" and s["on_this_machine"] and s["folder_in_use"] == os.path.join(tmp, "backups"), s
assert s["last_at"] is None and s["backups"] == [] and s["keep"] == 14, s
assert backups.backup_overdue()
r = c.post("/api/settings/backup/run")
assert r.status_code == 200, r.get_json()
s = r.get_json()
assert len(s["backups"]) == 1 and s["last_at"] and s["last_error"] is None, s
copy = sqlite3.connect(os.path.join(s["folder_in_use"], s["backups"][0]["name"]))
assert copy.execute("SELECT name FROM profiles").fetchall() == [("Emma",)]  # a whole, readable copy
copy.close()
assert not [n for n in os.listdir(s["folder_in_use"]) if n.endswith(".partial")]
assert not backups.backup_overdue()
assert backups.backup_overdue(datetime.now(timezone.utc) + timedelta(hours=27))
print("1 ok: a backup is a whole copy of the database, in backups/ beside it until a folder is chosen")

# --- only the newest are kept; other files are left alone --------------------------------------------------------
folder = s["folder_in_use"]
for day in range(1, 17):
    open(os.path.join(folder, f"calendar-202601{day:02d}-030000.db"), "w").close()
open(os.path.join(folder, "notes.txt"), "w").close()
s = c.post("/api/settings/backup/run").get_json()
names = [b["name"] for b in s["backups"]]
assert len(names) == 14 and names == sorted(names, reverse=True), names
assert "calendar-20260101-030000.db" not in names and "calendar-20260116-030000.db" in names
assert os.path.exists(os.path.join(folder, "notes.txt"))
print("2 ok: only the newest 14 are kept, and nothing else in the folder is touched")

# --- choosing a folder -------------------------------------------------------------------------------------------
nas = os.path.join(tmp, "nas")
missing = os.path.join(tmp, "not-mounted")
r = c.patch("/api/settings/backup", json={"folder": missing})
assert r.status_code == 400 and "doesn't exist" in r.get_json()["error"], r.get_json()
assert not os.path.exists(missing), "a chosen folder is never created"
assert c.patch("/api/settings/backup", json={"folder": "relative/path"}).status_code == 400
assert c.patch("/api/settings/backup", json={"folder": 5}).status_code == 400
os.mkdir(nas)
r = c.patch("/api/settings/backup", json={"folder": f'"{nas}"'})  # Windows' "Copy as path" adds quotes
assert r.status_code == 200 and r.get_json()["folder"] == nas and not r.get_json()["on_this_machine"], r.get_json()
s = c.post("/api/settings/backup/run").get_json()
assert s["folder_in_use"] == nas and len(s["backups"]) == 1, s
print("3 ok: a chosen folder must exist and be writable; backups go there")

# --- a failed backup is recorded and notified until one works ----------------------------------------------------
shutil.rmtree(nas)  # the share went away
r = c.post("/api/settings/backup/run")
assert r.status_code == 400 and "doesn't exist" in r.get_json()["error"], r.get_json()
assert not os.path.exists(nas), "an unmounted share's mount point isn't filled"
s = c.get("/api/settings/backup").get_json()
assert s["last_error"] and "doesn't exist" in s["last_error"], s
assert notifications().count("Backup failed") == 1
backups.scheduled_backup()  # the nightly job fails the same way, without raising, and doesn't pile up notifications
assert notifications().count("Backup failed") == 1
os.mkdir(nas)
assert c.post("/api/settings/backup/run").status_code == 200
assert "Backup failed" not in notifications()
assert c.get("/api/settings/backup").get_json()["last_error"] is None
# Back to the default
r = c.patch("/api/settings/backup", json={"folder": ""})
assert r.get_json()["folder"] == "" and r.get_json()["on_this_machine"]
print("4 ok: a failed backup is recorded and notified (once) until one works")

# --- pre-migration copies: only the newest are kept --------------------------------------------------------------
for i in range(8):
    path = f"{dbmod.DB_PATH}.v{i}-2026010{i}-120000.bak"
    open(path, "w").close()
    os.utime(path, (1_700_000_000 + i, 1_700_000_000 + i))
dbmod._prune_migration_backups()
left = sorted(n for n in os.listdir(tmp) if n.endswith(".bak"))
assert len(left) == dbmod.KEEP_MIGRATION_BACKUPS and left[0].startswith("test.db.v3-"), left
print("5 ok: only the newest pre-migration copies are kept")

# --- the nightly job is scheduled --------------------------------------------------------------------------------
job = appmod.scheduler.get_job("nightly_backup")
assert job is not None and "hour='3'" in str(job.trigger), job
db = get_db()
db.close()
print("ALL PASSED")
