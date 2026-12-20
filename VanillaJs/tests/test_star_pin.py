"""The star PIN: four digits, kept only as a hash, checked before a task with stars is created on the big screen.
Asking for it can't be turned on until a PIN exists."""
import os
import sys
import tempfile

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

s = c.get("/api/settings/tasks").get_json()
assert s["star_pin"] is False and s["star_pin_set"] is False, s
assert c.patch("/api/settings/tasks", json={"star_pin": True}).status_code == 400
assert c.post("/api/settings/star-pin/check", json={"pin": "1234"}).get_json() == {"ok": False}
print("1 ok: off with no PIN, and can't be turned on before one is made")

for bad in ("123", "12345", "abcd", 1234, None, " 1234"):
    assert c.put("/api/settings/star-pin", json={"pin": bad}).status_code == 400, bad
r = c.put("/api/settings/star-pin", json={"pin": "0427"})
assert r.status_code == 200 and r.get_json()["star_pin"] is True and r.get_json()["star_pin_set"] is True
db = get_db()
stored = db.execute("SELECT value FROM app_settings WHERE key='star_pin_hash'").fetchone()["value"]
db.close()
assert "0427" not in stored, stored
print("2 ok: only 4 digits make a PIN, making one turns it on, and it is kept hashed")

assert c.post("/api/settings/star-pin/check", json={"pin": "0427"}).get_json() == {"ok": True}
for wrong in ("0428", "", "427", 427):
    assert c.post("/api/settings/star-pin/check", json={"pin": wrong}).get_json() == {"ok": False}, wrong
print("3 ok: only the right PIN checks out")

assert c.patch("/api/settings/tasks", json={"star_pin": False}).get_json()["star_pin"] is False
assert c.get("/api/settings/tasks").get_json()["star_pin_set"] is True
assert c.patch("/api/settings/tasks", json={"star_pin": True}).get_json()["star_pin"] is True
assert c.patch("/api/settings/tasks", json={"star_pin": "yes"}).status_code == 400
c.put("/api/settings/star-pin", json={"pin": "9999"})
assert c.post("/api/settings/star-pin/check", json={"pin": "0427"}).get_json() == {"ok": False}
assert c.post("/api/settings/star-pin/check", json={"pin": "9999"}).get_json() == {"ok": True}
print("4 ok: turning it off keeps the PIN, and a new PIN replaces the old one")

print("ALL PASSED")
