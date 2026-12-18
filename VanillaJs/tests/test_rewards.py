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
os.environ["HERMES_WEBHOOK_URL"] = ""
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
real_is_configured, real_send_in_background = mailer.is_configured, mailer.send_in_background
mailer.is_configured = lambda: True
mailer.send_in_background = lambda to, text, on_error=None: sent.append((to, text))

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
assert sent and sent[0][0] == ["mom@example.com", "dad@example.com"], sent
assert sent[0][1].startswith("🎉 Reward redeemed: Emma cashed in 🍦 Ice cream!"), sent
assert "Stars left: 5 stars" in sent[0][1], sent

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

# --- giving and taking away stars by hand ----------------------------------------------------------------------
r = c.post("/api/stars", json={"profile_ids": [emma, jack], "amount": 3})
assert r.status_code == 200, r.get_json()
assert r.get_json()["stars"] == [{"profile_id": emma, "stars": 8}, {"profile_id": jack, "stars": 4}], r.get_json()
assert board(emma)["stars"] == 8 and board(jack)["stars"] == 4
# Taking away more than one of them has changes no one's stars
r = c.post("/api/stars", json={"profile_ids": [emma, jack], "amount": -5})
assert r.status_code == 409 and r.get_json()["error"] == "Jack only has 4 stars", r.get_json()
assert board(emma)["stars"] == 8
r = c.post("/api/stars", json={"profile_ids": [emma], "amount": -5})
assert r.status_code == 200 and r.get_json()["stars"] == [{"profile_id": emma, "stars": 3}], r.get_json()
for bad in ({"profile_ids": [emma], "amount": 0}, {"profile_ids": [emma], "amount": 1000},
            {"profile_ids": [emma], "amount": True}, {"profile_ids": [emma], "amount": "2"},
            {"profile_ids": [], "amount": 1}):
    assert c.post("/api/stars", json=bad).status_code == 400, bad
assert c.post("/api/stars", json={"profile_ids": [999], "amount": 1}).status_code == 404
assert board(emma)["stars"] == 3 and board(jack)["stars"] == 4
# Put back what the next scenarios expect
c.post("/api/stars", json={"profile_ids": [emma], "amount": 2})
c.post("/api/stars", json={"profile_ids": [jack], "amount": -3})
print("4b ok: stars are given and taken away by hand, never below zero")

# --- handing the email to Hermes -----------------------------------------------------------------------------
import hashlib  # noqa: E402
import hmac  # noqa: E402
import json  # noqa: E402
import threading  # noqa: E402
from http.server import BaseHTTPRequestHandler, HTTPServer  # noqa: E402

mailer.is_configured, mailer.send_in_background = real_is_configured, real_send_in_background
received = []


class FakeHermes(BaseHTTPRequestHandler):
    """Checks the request the way Hermes' generic V2 webhook does: hex HMAC-SHA256 of "<timestamp>.<body>"."""

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        stamp = self.headers["X-Webhook-Timestamp"]
        expected = hmac.new(b"s3cret", stamp.encode() + b"." + body, hashlib.sha256).hexdigest()
        ok = self.path == "/webhooks/highlight-email" and hmac.compare_digest(
            expected, self.headers["X-Webhook-Signature-V2"])
        if ok:
            received.append(json.loads(body))
        self.send_response(200 if ok else 401)
        self.end_headers()
        self.wfile.write(b"{}")

    def log_message(self, *args):
        pass


server = HTTPServer(("127.0.0.1", 0), FakeHermes)
threading.Thread(target=server.serve_forever, daemon=True).start()
base = f"http://127.0.0.1:{server.server_port}"

r = c.post("/api/settings/rewards/test-email")
assert r.status_code == 400 and "HERMES_WEBHOOK_URL" in r.get_json()["error"], r.get_json()
assert c.get("/api/settings/rewards").get_json()["email_ready"] is False

os.environ["HERMES_WEBHOOK_URL"] = f"{base}/webhooks/highlight-email"
os.environ["HERMES_WEBHOOK_SECRET"] = "s3cret"
assert c.get("/api/settings/rewards").get_json()["email_ready"] is True
r = c.post("/api/settings/rewards/test-email")
assert r.status_code == 200, r.get_json()
assert [m["to"] for m in received] == ["mom@example.com", "dad@example.com"], received
assert "test" in received[0]["message"], received

os.environ["HERMES_WEBHOOK_SECRET"] = "wrong"
r = c.post("/api/settings/rewards/test-email")
assert r.status_code == 400 and "HERMES_WEBHOOK_SECRET" in r.get_json()["error"], r.get_json()
server.shutdown()
print("5 ok: email goes to Hermes' webhook, signed the way it checks, one request per address")

print("ALL PASSED")
