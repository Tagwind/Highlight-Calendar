"""Gets this folder ready to run Highlight Calendar. Run it from anywhere with any Python 3.10+:

    python install.py              (python3 install.py on the Pi)

It is safe to run again, and should be after every update, since new features can add packages. Each time it:
  1. checks the Python version,
  2. makes the virtual environment (venv/) if there isn't one, and installs requirements.txt into it,
  3. makes .env if there isn't one, and fills in FLASK_SECRET_KEY and TOKEN_ENCRYPTION_KEY if they're missing.
     A key that is already set is never changed: a new TOKEN_ENCRYPTION_KEY would mean reconnecting every
     calendar account,
  4. checks the built app (frontend/index.html) is there.

Only the standard library is used, because it runs before anything is installed.
Options:  --skip-packages   don't create the virtual environment or install packages (only .env and checks)
"""
import base64
import os
import secrets
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
VENV = os.path.join(HERE, "venv")
ENV_FILE = os.path.join(HERE, ".env")
REQUIREMENTS = os.path.join(HERE, "requirements.txt")
MIN_PYTHON = (3, 10)
WINDOWS = os.name == "nt"
VENV_PYTHON = os.path.join(VENV, "Scripts", "python.exe") if WINDOWS else os.path.join(VENV, "bin", "python")

# Written into a new .env below the generated keys: the optional settings, off until filled in.
# docs/SETUP_NOTES.md, section 1, says what each one does.
ENV_TEMPLATE_OPTIONAL = """
# --- Optional: remove the # and fill in to turn a feature on (docs/SETUP_NOTES.md, section 1) ---

# Google Calendar sync (section 3)
# GOOGLE_CLIENT_ID=
# GOOGLE_CLIENT_SECRET=
# OAUTH_REDIRECT_BASE=http://localhost:5000

# Port and network name: http://highlight-calendar.local:5000
# PORT=5000
# MDNS_NAME=highlight-calendar

# AI that reads photos (section 4). On the Pi: the PC's address, e.g. http://192.168.1.20:11434
# OLLAMA_URL=http://localhost:11434
# OLLAMA_VISION_MODEL=qwen3.5:9b

# Hermes: reward emails and Plan with AI (section 5). On the Pi: the PC's address instead of localhost
# HERMES_WEBHOOK_URL=http://localhost:8644/webhooks/highlight-email
# HERMES_WEBHOOK_SECRET=
# HERMES_MEAL_PLAN_URL=http://localhost:8644/webhooks/highlight-meal-plan
# HERMES_MEAL_PLAN_SECRET=

# Development only, never on the Pi
# FLASK_DEBUG=1
# ALLOWED_ORIGINS=http://localhost:4200
"""


def say(text=""):
    print(text, flush=True)


def fail(text):
    say(f"\n  [!!] {text}\n")
    raise SystemExit(1)


def generated_keys():
    return {
        # Signs the session cookie; any long random string
        "FLASK_SECRET_KEY": secrets.token_hex(32),
        # The same format as cryptography's Fernet.generate_key(): 32 random bytes, url-safe base64
        "TOKEN_ENCRYPTION_KEY": base64.urlsafe_b64encode(os.urandom(32)).decode(),
    }


def check_python():
    if sys.version_info < MIN_PYTHON:
        fail(f"Python {'.'.join(map(str, MIN_PYTHON))} or newer is needed; this is {sys.version.split()[0]}. "
             "On the Pi, use a current Raspberry Pi OS (Bookworm or newer).")
    say(f"  [ok] Python {sys.version.split()[0]}")


def install_packages():
    if not os.path.isfile(VENV_PYTHON):
        say("  [..] making the virtual environment (venv/)")
        result = subprocess.run([sys.executable, "-m", "venv", VENV])
        if result.returncode != 0 or not os.path.isfile(VENV_PYTHON):
            hint = "" if WINDOWS else " On the Pi: sudo apt install python3-venv, then run this again."
            fail(f"Couldn't make the virtual environment.{hint}")
    say("  [..] installing packages from requirements.txt (the first time on a Pi takes a few minutes)")
    result = subprocess.run([VENV_PYTHON, "-m", "pip", "install", "--disable-pip-version-check", "-q",
                             "-r", REQUIREMENTS])
    if result.returncode != 0:
        fail("Installing the packages failed (the reason is above). Check the internet connection and run this "
             "again.")
    say("  [ok] Packages installed in venv/")


def read_env_lines():
    if not os.path.isfile(ENV_FILE):
        return None
    with open(ENV_FILE, encoding="utf-8-sig") as f:
        return f.read().splitlines()


def key_of(line):
    """The setting a .env line sets ('KEY=value' or 'export KEY=value'), or None for comments and blank lines."""
    stripped = line.strip()
    if not stripped or stripped.startswith("#") or "=" not in stripped:
        return None
    return stripped.removeprefix("export ").split("=", 1)[0].strip()


def value_of(line):
    return line.split("=", 1)[1].strip().strip("'\"")


def stored_secrets(lines):
    """True when the database holds anything encrypted with TOKEN_ENCRYPTION_KEY: calendar sign-ins or the Home
    Assistant token. Read with the standard library's sqlite3, since the app's packages may not be installed."""
    import sqlite3
    path = next((value_of(line) for line in lines if key_of(line) == "CALENDAR_DB_PATH" and value_of(line)),
                os.environ.get("CALENDAR_DB_PATH") or os.path.join(HERE, "calendar.db"))
    if not os.path.isfile(path):
        return False
    try:
        db = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
        try:
            tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            accounts = "calendar_accounts" in tables and db.execute(
                "SELECT 1 FROM calendar_accounts LIMIT 1").fetchone()
            ha = "app_settings" in tables and db.execute(
                "SELECT 1 FROM app_settings WHERE key='smart_home_token' AND value != ''").fetchone()
            return bool(accounts or ha)
        finally:
            db.close()
    except sqlite3.Error:
        return True  # can't tell: assume there are, rather than risk making them unreadable


def write_env(lines):
    with open(ENV_FILE, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(lines).rstrip("\n") + "\n")
    if not WINDOWS:
        os.chmod(ENV_FILE, 0o600)  # it holds secrets: only the owner may read it


def ensure_env():
    keys = generated_keys()
    lines = read_env_lines()
    if lines is None:
        write_env([
            "# Highlight Calendar settings. Never commit or share this file.",
            "# BACK IT UP: without TOKEN_ENCRYPTION_KEY every calendar account has to be connected again.",
            *(f"{k}={v}" for k, v in keys.items()),
            ENV_TEMPLATE_OPTIONAL,
        ])
        say("  [ok] Made .env with new keys")
        return True

    added = []
    for name, value in keys.items():
        found = [i for i, line in enumerate(lines) if key_of(line) == name]
        if found and value_of(lines[found[-1]]):
            continue  # already set: never replaced
        if name == "TOKEN_ENCRYPTION_KEY" and stored_secrets(lines):
            fail("TOKEN_ENCRYPTION_KEY is missing from .env, but the database already holds sign-ins encrypted "
                 "with it. A new key can't read them. Restore .env from your backup instead (or, as a last "
                 "resort, add a new key by hand and reconnect every calendar account and Home Assistant).")
        if found:
            lines[found[-1]] = f"{name}={value}"  # there, but empty
        else:
            lines.append(f"{name}={value}")
        added.append(name)
    if added:
        write_env(lines)
        say(f"  [ok] Added to .env: {', '.join(added)}")
    else:
        say("  [ok] .env has its keys (left as they were)")
    return bool(added)


def check_frontend():
    if os.path.isfile(os.path.join(HERE, "frontend", "index.html")):
        say("  [ok] The app's pages are in frontend/")
    else:
        say("  [!!] frontend/index.html is missing, so the app would show nothing. Build it on the PC with "
            "`npm run deploy` (in Angular/highlight-calendar), then deploy again.")


def main(args):
    say("\nHighlight Calendar: install\n")
    check_python()
    if "--skip-packages" in args:
        say("  [--] Packages skipped (--skip-packages)")
    else:
        install_packages()
    keys_new = ensure_env()
    check_frontend()

    run = r"venv\Scripts\python app.py" if WINDOWS else "venv/bin/gunicorn -c gunicorn.conf.py app:app"
    say("\nDone. Next:")
    say(f"  - Start it (from {HERE}):  {run}")
    if not WINDOWS:
        say("    On the Pi it runs as the highlight service: sudo systemctl restart highlight")
    say("  - Open http://highlight-calendar.local:5000 (or http://localhost:5000 on this machine).")
    say("  - Optional features (Google Calendar, AI, email) are switched on in .env: see docs/SETUP_NOTES.md.")
    if keys_new:
        say("  - Back up .env somewhere safe (not in git). TOKEN_ENCRYPTION_KEY can't be recovered if it's lost.")
    say("")


if __name__ == "__main__":
    main(sys.argv[1:])
