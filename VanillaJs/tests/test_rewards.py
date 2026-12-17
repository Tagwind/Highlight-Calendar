"""Rewards: made for several profiles at once but independent afterwards, redeemed only with enough stars and only
once, read only after, and an email goes to the addresses in Settings."""
import os
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # VanillaJs
sys.path.insert(0, ROOT)
tmp = tempfile.mkdtemp()
# Set before app.py loads .env, which never overrides what is already set
os.environ["CALENDAR_DB_PATH"] = os.path.join(tmp, "test.db")
os.environ["FLASK_SECRET_KEY"] = "test"
os.environ["SMTP_HOST"] = ""
from cryptography.fernet import Fernet  # noqa: E402
os.environ.setdefault("TOKEN_ENCRYPTION_KEY", Fernet.generate_key().decode())

import app as appmod  # noqa: E402
import mailer  # noqa: E402
from db import get_db  # noqa: E402

c = appmod.app.test_client()

db = get_db()
emma = db.execute("INSERT INTO profiles (name, color) VALUES ('Emma', '#123456')").lastrowid
jack = db.execute("INSERT INTO profiles (name, color) VALUES ('Jack', '#654321')").lastrowid
db.execute("INSERT INTO star_ledger (profile_id, amount, reason) VALUES (?, 25, 'task')", (emma,))
db.execute("INSERT INTO star_ledger (profile_id, amount, reason) VALUES (?, 5, 'task')", (jack,))
db.commit()
db.close()


def board(pid):
    return next(b for b in c.get("/api/rewards").get_json() if b["profile_id"] == pid)


# --- making rewards ----------------------------------------------------------------------------------------------
r = c.post("/api/rewards", json={"title": "Ice cream", "emoji": "🍦", "stars": 20, "profile_ids": [emma, jack]})
assert r.status_code == 201, r.get_json()
emma_ice, jack_ice = r.get_json()["ids"]
assert c.post("/api/rewards", json={"title": "", "stars": 5, "profile_ids": [emma]}).status_code == 400
assert c.post("/api/rewards", json={"title": "X", "stars": 0, "profile_ids": [emma]}).status_code == 400
assert c.post("/api/rewards", json={"title": "X", "stars": 5, "profile_ids": []}).status_code == 400
assert c.post("/api/rewards", json={"title": "X", "stars": 5, "profile_ids": [999]}).status_code == 404
assert c.post("/api/rewards", json={"title": "Movie", "stars": 50, "profile_ids": [emma]}).status_code == 201
b = board(emma)
assert b["stars"] == 25 and [x["title"] for x in b["rewards"]] == ["Ice cream", "Movie"], b
print("1 ok: a reward is made for each chosen profile, and bad ones are refused")

# --- each copy is its own --------------------------------------------------------------------------------------
assert c.put(f"/api/rewards/{jack_ice}", json={"title": "Big ice cream", "emoji": "🍨", "stars": 4}).status_code == 200
assert c.get(f"/api/rewards/{emma_ice}").get_json()["title"] == "Ice cream"
assert c.get(f"/api/rewards/{jack_ice}").get_json()["stars"] == 4
print("2 ok: changing one profile's copy leaves the others alone")

# --- redeeming -------------------------------------------------------------------------------------------------
sent = []
mailer.is_configured = lambda: True
mailer.send_in_background = lambda to, subject, text, html=None, on_error=None: sent.append((to, subject, text))

movie = board(emma)["rewards"][1]["id"]
r = c.post(f"/api/rewards/{movie}/redeem")
assert r.status_code == 409 and "25 more stars" in r.get_json()["error"], r.get_json()

# No address yet: redeemed, but nothing sent
r = c.post(f"/api/rewards/{jack_ice}/redeem")
assert r.status_code == 200 and r.get_json()["stars"] == 1 and r.get_json()["emailed"] is False, r.get_json()
assert not sent

assert c.patch("/api/settings/rewards", json={"email": "not an address"}).status_code == 400
r = c.patch("/api/settings/rewards", json={"email": "mom@example.com; dad@example.com"})
assert r.get_json()["email"] == "mom@example.com, dad@example.com", r.get_json()

r = c.post(f"/api/rewards/{emma_ice}/redeem")
assert r.status_code == 200 and r.get_json() == {**r.get_json(), "stars": 5, "emailed": True}, r.get_json()
assert sent and sent[0][0] == ["mom@example.com", "dad@example.com"] and "Emma" in sent[0][1], sent
assert "Ice cream" in sent[0][1] and "Stars left: 5 stars" in sent[0][2], sent

# Twice spends nothing more, and a redeemed reward can't be changed
assert c.post(f"/api/rewards/{emma_ice}/redeem").status_code == 409
assert board(emma)["stars"] == 5
assert c.put(f"/api/rewards/{emma_ice}", json={"title": "Free", "stars": 1}).status_code == 409
b = board(emma)
assert [x["title"] for x in b["rewards"]] == ["Movie", "Ice cream"] and b["rewards"][1]["redeemed_at"], b
print("3 ok: redeeming needs enough stars, spends them once, emails Settings' addresses and locks the reward")

# --- deleting keeps what was spent -----------------------------------------------------------------------------
assert c.delete(f"/api/rewards/{emma_ice}").status_code == 200
assert c.delete(f"/api/rewards/{emma_ice}").status_code == 404
assert board(emma)["stars"] == 5
print("4 ok: deleting a redeemed reward keeps the stars spent")

print("ALL PASSED")
