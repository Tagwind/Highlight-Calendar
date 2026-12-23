"""Restoring a backup (blueprints/backups.py): one from the backup folder or an uploaded file replaces the calendar's
data while the app runs; a copy of the calendar as it was is kept first; this machine's backup settings stay; an
older backup is brought up to date; a file that isn't a usable backup changes nothing; sign-ins encrypted with
another key are reported."""
import os
import shutil
import sqlite3
import sys
import tempfile
import time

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


def names():
    return sorted(p["name"] for p in c.get("/api/profiles").get_json())


def setting(key):
    db = get_db()
    try:
        row = db.execute("SELECT value FROM app_settings WHERE key=?", (key,)).fetchone()
        return row["value"] if row else None
    finally:
        db.close()


# --- a backup from the folder ------------------------------------------------------------------------------------
c.post("/api/profiles", json={"name": "Emma", "color": "#3366cc"})
c.post("/api/recipes", json={"title": "Pancakes"})
backup = c.post("/api/settings/backup/run").get_json()["backups"][0]["name"]
time.sleep(1.1)  # the before-restore copy is named by the second

# Changed since: a profile added, one renamed, the backup folder moved
c.post("/api/profiles", json={"name": "Noah", "color": "#cc3366"})
elsewhere = os.path.join(tmp, "elsewhere")
os.makedirs(elsewhere)
shutil.copy(os.path.join(tmp, "backups", backup), elsewhere)
assert c.patch("/api/settings/backup", json={"folder": elsewhere}).status_code == 200
assert names() == ["Emma", "Noah"]

r = c.post("/api/settings/backup/restore", json={"name": backup})
assert r.status_code == 200, r.get_json()
result = r.get_json()
assert result["sign_ins_readable"] is True and result["restarting"] is False, result
assert names() == ["Emma"] and [x["title"] for x in c.get("/api/recipes").get_json()] == ["Pancakes"]
# This machine's backup folder stays (the backup had the default)
assert setting("backup_folder") == elsewhere
# The calendar as it was is kept beside it
before = [f for f in os.listdir(tmp) if ".before-restore-" in f]
assert len(before) == 1 and os.path.basename(result["kept"]) == before[0], (before, result)
kept = sqlite3.connect(os.path.join(tmp, before[0]))
assert sorted(r[0] for r in kept.execute("SELECT name FROM profiles")) == ["Emma", "Noah"]
kept.close()
assert not os.path.exists(backups.RESTORE_COPY)
print("1 ok: a backup from the folder replaces the data; the calendar before it is kept; this machine's folder stays")

# --- an uploaded file -------------------------------------------------------------------------------------------
c.post("/api/profiles", json={"name": "Olivia", "color": "#33cc66"})
with open(os.path.join(elsewhere, backup), "rb") as f:
    data = f.read()
r = c.post("/api/settings/backup/restore-upload", data=data, content_type="application/octet-stream")
assert r.status_code == 200, r.get_json()
assert names() == ["Emma"] and not os.path.exists(backups.RESTORE_COPY)
print("2 ok: an uploaded backup file is restored")

# --- files that can't be restored change nothing -----------------------------------------------------------------
c.post("/api/profiles", json={"name": "Liam", "color": "#6633cc"})


def refused(body, words):
    r = c.post("/api/settings/backup/restore-upload", data=body, content_type="application/octet-stream")
    assert r.status_code == 400 and words in r.get_json()["error"], r.get_json()
    assert names() == ["Emma", "Liam"]


refused(b"", "Send the backup file")
refused(b"hello, not a database" * 100, "isn't a calendar backup")
other = os.path.join(tmp, "other.db")
sqlite3.connect(other).execute("CREATE TABLE notes (x)").connection.commit()
with open(other, "rb") as f:
    refused(f.read(), "isn't a calendar backup")
newer = os.path.join(tmp, "newer.db")
shutil.copy(os.path.join(elsewhere, backup), newer)
conn = sqlite3.connect(newer)
conn.execute(f"PRAGMA user_version = {len(dbmod.MIGRATIONS) + 1}")
conn.close()
with open(newer, "rb") as f:
    refused(f.read(), "newer version")
for bad in ({"name": "../test.db"}, {"name": "calendar-20200101-000000.db"}, {}):
    r = c.post("/api/settings/backup/restore", json=bad)
    assert r.status_code == 400, (bad, r.get_json())
assert names() == ["Emma", "Liam"]
# Only as a file upload: a form or plain text (which another site could send) is refused
r = c.post("/api/settings/backup/restore-upload", data=data, content_type="text/plain")
assert r.status_code == 415 and names() == ["Emma", "Liam"]
print("3 ok: a file that isn't a calendar backup, or is from a newer version, or isn't listed, changes nothing")

# --- an older backup is brought up to date ------------------------------------------------------------------------
older = os.path.join(tmp, "older.db")
shutil.copy(os.path.join(elsewhere, backup), older)
conn = sqlite3.connect(older)
conn.execute("ALTER TABLE recipes DROP COLUMN image_id")
conn.execute("DROP TABLE recipe_images")
conn.execute(f"PRAGMA user_version = {len(dbmod.MIGRATIONS) - 1}")
conn.commit()
conn.close()
with open(older, "rb") as f:
    r = c.post("/api/settings/backup/restore-upload", data=f.read(), content_type="application/octet-stream")
assert r.status_code == 200, r.get_json()
db = get_db()
assert db.execute("PRAGMA user_version").fetchone()[0] == len(dbmod.MIGRATIONS)
assert db.execute("SELECT COUNT(*) FROM recipe_images").fetchone()[0] == 0
db.close()
assert c.get("/api/recipes").get_json()[0]["image_id"] is None
print("4 ok: an older backup is brought up to date")

# --- sign-ins made with another key ----------------------------------------------------------------------------
foreign = os.path.join(tmp, "foreign.db")
shutil.copy(os.path.join(elsewhere, backup), foreign)
conn = sqlite3.connect(foreign)
token = Fernet(Fernet.generate_key()).encrypt(b"secret").decode()
conn.execute("INSERT INTO calendar_accounts (provider, email, access_token, refresh_token, expiry) "
             "VALUES ('google', 'a@example.com', ?, ?, '2030-01-01T00:00:00')", (token, token))
conn.commit()
conn.close()
with open(foreign, "rb") as f:
    r = c.post("/api/settings/backup/restore-upload", data=f.read(), content_type="application/octet-stream")
assert r.status_code == 200 and r.get_json()["sign_ins_readable"] is False, r.get_json()
# Only the newest few copies from before a restore are kept
assert len([f for f in os.listdir(tmp) if ".before-restore-" in f]) <= backups.KEEP_BEFORE_RESTORE
print("5 ok: sign-ins encrypted with another key are reported; only the newest copies from before are kept")

print("ALL PASSED")
