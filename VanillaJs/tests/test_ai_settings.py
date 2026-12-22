"""Settings > AI & email (ai_services.py, blueprints/ai_settings.py): Settings beat .env, which beats the default;
secrets are stored encrypted and never sent back; email and Plan with AI use what Settings saved; the connection tests
tell Ollama and Hermes from nothing. Also the first-run setup flag (setup_complete) and its migration."""
import json
import os
import sqlite3
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # VanillaJs
sys.path.insert(0, ROOT)
tmp = tempfile.mkdtemp()
os.environ["CALENDAR_DB_PATH"] = os.path.join(tmp, "test.db")
os.environ["FLASK_SECRET_KEY"] = "test"
for name in ("OLLAMA_URL", "OLLAMA_VISION_MODEL", "HERMES_WEBHOOK_URL", "HERMES_WEBHOOK_SECRET",
             "HERMES_MEAL_PLAN_URL", "HERMES_MEAL_PLAN_SECRET"):
    os.environ[name] = ""  # set before app.py loads .env, which never overrides what is already set
from cryptography.fernet import Fernet  # noqa: E402
os.environ["TOKEN_ENCRYPTION_KEY"] = Fernet.generate_key().decode()

import app as appmod  # noqa: E402
import ai_event_pipeline  # noqa: E402
import ai_services  # noqa: E402
import db as dbmod  # noqa: E402
import mailer  # noqa: E402
from blueprints import meal_plans  # noqa: E402
from db import get_db  # noqa: E402

c = appmod.app.test_client()


def summary():
    return c.get("/api/settings/ai").get_json()


# --- defaults, then .env -----------------------------------------------------------------------------------------
s = summary()
assert s["ollama_url"] == "http://localhost:11434" and s["ollama_url_source"] == "default", s
assert s["ollama_model"] == "qwen3.5:9b" and s["hermes_url"] == "" and not s["email_ready"], s
assert not mailer.is_configured() and not meal_plans.is_configured()
os.environ["OLLAMA_URL"] = "http://10.0.0.5:11434/"
os.environ["HERMES_WEBHOOK_URL"] = "http://10.0.0.5:8644/webhooks/highlight-email"
os.environ["HERMES_WEBHOOK_SECRET"] = "env-secret"
s = summary()
assert s["ollama_url"] == "http://10.0.0.5:11434" and s["ollama_url_source"] == "env", s
assert s["hermes_url"] == "http://10.0.0.5:8644" and s["hermes_url_source"] == "env", s
assert s["email_ready"] and not s["meal_plan_ready"] and s["email_secret_source"] == "env", s
assert ai_event_pipeline.ollama_url() == "http://10.0.0.5:11434"
print("1 ok: the defaults, then .env, as before Settings had these")

# --- Settings beat .env; secrets are encrypted and never sent back -----------------------------------------------
r = c.patch("/api/settings/ai", json={"ollama_url": "192.168.1.20:11434", "ollama_model": "llava",
                                      "hermes_url": "http://192.168.1.20:8644/", "hermes_email_secret": "s3cret",
                                      "hermes_meal_plan_secret": "plan-secret"})
assert r.status_code == 200, r.get_json()
s = r.get_json()
assert s["ollama_url"] == "http://192.168.1.20:11434" and s["ollama_url_source"] == "settings", s
assert s["ollama_model"] == "llava" and s["hermes_url"] == "http://192.168.1.20:8644", s
assert s["email_ready"] and s["meal_plan_ready"] and s["email_secret_source"] == "settings", s
assert "s3cret" not in json.dumps(s) and "plan-secret" not in json.dumps(s)
db = get_db()
stored = db.execute("SELECT value FROM app_settings WHERE key='hermes_email_secret'").fetchone()["value"]
db.close()
assert "s3cret" not in stored, "kept encrypted"
assert mailer._settings() == ("http://192.168.1.20:8644/webhooks/highlight-email", "s3cret")
assert meal_plans._settings() == ("http://192.168.1.20:8644/webhooks/highlight-meal-plan", "plan-secret")
assert ai_event_pipeline.ollama_url() == "http://192.168.1.20:11434" and ai_event_pipeline.vision_model() == "llava"
print("2 ok: Settings beat .env; secrets are stored encrypted and never sent back")

# --- bad values are refused; clearing goes back to .env ----------------------------------------------------------
for bad in ({"ollama_url": "ftp://x"}, {"hermes_url": "http://x:8644/webhooks/highlight-email"},
            {"ollama_model": "two words"}, {"ollama_url": 5}):
    r = c.patch("/api/settings/ai", json=bad)
    assert r.status_code == 400 and r.get_json()["error"], (bad, r.get_json())
r = c.patch("/api/settings/ai", json={"ollama_url": "", "hermes_url": "", "hermes_email_secret": ""})
s = r.get_json()
assert s["ollama_url"] == "http://10.0.0.5:11434" and s["ollama_url_source"] == "env", s
assert s["hermes_url"] == "http://10.0.0.5:8644" and s["email_secret_source"] == "env", s
assert mailer._settings() == ("http://10.0.0.5:8644/webhooks/highlight-email", "env-secret")
# A secret saved under another key can't be read: it counts as not set (back to .env), not as an error
db = get_db()
db.execute("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('hermes_email_secret', ?)",
           (Fernet(Fernet.generate_key()).encrypt(b"x").decode(),))
db.commit()
db.close()
assert mailer._settings()[1] == "env-secret"
print("3 ok: bad values are refused; clearing one goes back to .env")


# --- the connection tests ----------------------------------------------------------------------------------------
class Fake(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):  # Ollama's model list
        body = json.dumps({"models": [{"name": "qwen3.5:9b"}, {"name": "llava:latest"}]}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):  # Hermes: an unknown route is a 404; the email route takes a signed request
        self.rfile.read(int(self.headers.get("Content-Length") or 0))
        signed = self.headers.get("X-Webhook-Signature-V2")
        self.send_response(200 if self.path == "/webhooks/highlight-email" and signed and accept_email[0] else 404)
        self.end_headers()


accept_email = [True]


server = HTTPServer(("127.0.0.1", 0), Fake)
threading.Thread(target=server.serve_forever, daemon=True).start()
fake = f"http://127.0.0.1:{server.server_port}"
free = HTTPServer(("127.0.0.1", 0), Fake)
nothing = f"http://127.0.0.1:{free.server_port}"
free.server_close()  # a port nobody listens on

r = c.post("/api/settings/ai/test-ollama", json={"url": fake, "model": "qwen3.5:9b"}).get_json()
assert r["ok"] and "has qwen3.5:9b" in r["message"], r
assert c.post("/api/settings/ai/test-ollama", json={"url": fake, "model": "llava"}).get_json()["ok"]  # :latest
r = c.post("/api/settings/ai/test-ollama", json={"url": fake, "model": "mistral:7b"}).get_json()
assert not r["ok"] and "ollama pull mistral:7b" in r["message"], r
r = c.post("/api/settings/ai/test-ollama", json={"url": nothing}).get_json()
assert not r["ok"] and "Couldn't reach Ollama" in r["message"], r
assert c.post("/api/settings/ai/test-ollama", json={"url": "ftp://x"}).status_code == 400
r = c.post("/api/settings/ai/test-hermes", json={"url": fake}).get_json()
assert r["ok"] and "listener answers" in r["message"], r
r = c.post("/api/settings/ai/test-hermes", json={"url": nothing}).get_json()
assert not r["ok"] and "Couldn't reach Hermes" in r["message"], r
# Nothing given: the address in use
c.patch("/api/settings/ai", json={"hermes_url": fake})
assert c.post("/api/settings/ai/test-hermes").get_json()["ok"]
# The test email: an address is needed; Hermes taking it, or refusing it (a wrong secret looks like a 404)
r = c.post("/api/settings/ai/test-email", json={"to": "not an address"}).get_json()
assert not r["ok"] and "Enter the email address" in r["message"], r
r = c.post("/api/settings/ai/test-email", json={"to": "grownup@example.com"}).get_json()
assert r["ok"] and "grownup@example.com" in r["message"], r
accept_email[0] = False
r = c.post("/api/settings/ai/test-email", json={"to": "grownup@example.com"}).get_json()
assert not r["ok"] and "refused" in r["message"], r
server.shutdown()
print("4 ok: the tests find Ollama and its model, and Hermes' listener, or say why not; the test email")

# --- first-run setup ---------------------------------------------------------------------------------------------
setup = c.get("/api/settings/setup").get_json()
assert setup["complete"] is False  # a new database
assert setup["on_server"] is True  # the test client is 127.0.0.1, like the wall display's browser
assert all(a.startswith("http://") for a in setup["addresses"]), setup
assert c.get("/api/settings/setup", environ_base={"REMOTE_ADDR": "203.0.113.9"}).get_json()["on_server"] is False
assert c.put("/api/settings/setup", json={"complete": True}).get_json() == {"complete": True}
assert c.get("/api/settings/setup").get_json()["complete"] is True
assert c.put("/api/settings/setup", json={"complete": "yes"}).status_code == 400
# A database already in use when the flag arrived counts as set up; an empty one doesn't
for has_profile, expected in ((True, "1"), (False, None)):
    path = os.path.join(tmp, f"old-{has_profile}.db")
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    real_path, dbmod.DB_PATH = dbmod.DB_PATH, path
    try:
        for number, (migration, rebuilds) in enumerate(dbmod.MIGRATIONS[:21], start=1):
            dbmod._run_migration(conn, number, migration, rebuilds)  # as it stood before the flag
        if has_profile:
            conn.execute("INSERT INTO profiles (name, color) VALUES ('Emma', '#3366cc')")
            conn.commit()
        conn.isolation_level = None
        dbmod._run_migration(conn, 22, *dbmod.MIGRATIONS[21])
        row = conn.execute("SELECT value FROM app_settings WHERE key='setup_complete'").fetchone()
        assert (row[0] if row else None) == expected, (has_profile, row)
    finally:
        dbmod.DB_PATH = real_path
        conn.close()
print("5 ok: setup_complete is saved; databases already in use count as set up, new ones don't")

# --- a slow AI computer (no graphics card) gets longer --------------------------------------------------------------
assert summary()["ai_speed"] == "fast" and ai_services.ollama_timeout() == 100
assert ai_services.meal_plan_wait_minutes() == 15
s = c.patch("/api/settings/ai", json={"ai_speed": "slow"}).get_json()
assert s["ai_speed"] == "slow" and ai_services.ollama_timeout() == 600 and ai_services.meal_plan_wait_minutes() == 60
assert c.patch("/api/settings/ai", json={"ai_speed": "warp"}).status_code == 400
assert c.patch("/api/settings/ai", json={"ai_speed": "fast"}).get_json()["ai_speed"] == "fast"
db = get_db()
assert db.execute("SELECT 1 FROM app_settings WHERE key='ai_speed'").fetchone() is None, "fast is the default"
db.close()
print("6 ok: ai_speed is saved, and a slow AI computer gets longer to answer")

# --- the AI computer's downloads -------------------------------------------------------------------------------------
for path, name, inside in (("/api/settings/ai/setup-script", "setup_ai.py", b"def main("),
                           ("/api/settings/ai/calendar-tools", "highlight_calendar_mcp.py", b"suggest_meals")):
    r = c.get(path)
    assert r.status_code == 200 and inside in r.data, path
    assert name in r.headers["Content-Disposition"], r.headers
    r.close()
print("7 ok: the setup script and Hermes' calendar tools can be downloaded from the calendar")

print("ALL PASSED")
