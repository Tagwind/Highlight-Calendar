"""Gets this folder ready to run Highlight Calendar. Run it from anywhere with any Python 3.10+:

    python install.py              (on the Pi: ./install.sh in the repository's top folder, which runs this)

It is safe to run again, and should be after every update, since new features can add packages. Each time it:
  1. checks the Python version,
  2. makes the virtual environment (venv/) if there isn't one, and installs requirements.txt into it,
  3. makes .env if there isn't one, and fills in FLASK_SECRET_KEY and TOKEN_ENCRYPTION_KEY if they're missing.
     A key that is already set is never changed: a new TOKEN_ENCRYPTION_KEY would mean reconnecting every
     calendar account,
  4. checks the built app (frontend/index.html) is there,
  5. on Linux (the Pi), offers to start the app on boot (a systemd service) and to show it full-screen on the
     Pi's screen (the kiosk); lets an update restart the Pi when it needs to (with the service); restarts the
     service so an update takes effect (system_setup.py).

Only the standard library is used, because it runs before anything is installed.
Options:
  --skip-packages            don't create the virtual environment or install packages (only .env and checks)
  --service / --no-service   set up the service, or leave it out, without asking
  --kiosk / --no-kiosk       set up the kiosk, or leave it out, without asking
  --no-auto-restart          don't let an update restart the Pi when it needs to (it does by default, with the
                             service: a polkit rule)
  --remove-kiosk             take the kiosk out of the desktop's autostart, and stop
  --no-restart               don't restart the service (the app's own updater restarts it itself)
Questions are asked only in a terminal: run by deploy.sh nothing new is set up, but an existing service is restarted.
"""
import base64
import os
import secrets
import shutil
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

# Google Calendar sync (section 3). Easier: Settings > Calendars > Set up Google Calendar, which saves these
# for you and needs no restart. Set here, they're used when nothing is saved there.
# GOOGLE_CLIENT_ID=
# GOOGLE_CLIENT_SECRET=
# OAUTH_REDIRECT_BASE=http://localhost:5000

# Port and network name: http://highlight-calendar.local:5000
# PORT=5000
# MDNS_NAME=highlight-calendar

# Ollama and Hermes (photo reading, email, Plan with AI) are set in the app: Settings > AI & email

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


def venv_works():
    """venv/ has Python and pip. Without Debian's python3-venv, making it leaves a venv/ with Python but no pip."""
    if not os.path.isfile(VENV_PYTHON):
        return False
    return subprocess.run([VENV_PYTHON, "-m", "pip", "--version"], capture_output=True).returncode == 0


def make_venv():
    if os.path.isdir(VENV):
        shutil.rmtree(VENV)  # half made by an earlier try
    subprocess.run([sys.executable, "-m", "venv", VENV], capture_output=True)
    return venv_works()


def install_venv_package():
    """Debian and Raspberry Pi OS keep venv's pip in a package of its own. Offers to install it."""
    if WINDOWS or not shutil.which("apt-get") or not sys.stdin.isatty():
        return False
    version = f"python{sys.version_info.major}.{sys.version_info.minor}-venv"
    answer = input(f"  [??] Python's venv needs the {version} package. Install it now (sudo apt install)? [Y/n] ")
    if answer.strip().lower().startswith("n"):
        return False
    return subprocess.run(["sudo", "apt-get", "install", "-y", "python3-venv", version]).returncode == 0


def install_packages():
    if not venv_works():
        say("  [..] making the virtual environment (venv/)")
        if not make_venv() and not (install_venv_package() and make_venv()):
            hint = "" if WINDOWS else " On Debian or the Pi: sudo apt install python3-venv, then run this again."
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


def choice(args, name):
    """True for --name, False for --no-name, None when neither was given (ask)."""
    if f"--{name}" in args:
        return True
    if f"--no-{name}" in args:
        return False
    return None


def main(args):
    say("\nHighlight Calendar: install\n")
    if not WINDOWS and os.geteuid() == 0:
        fail("Run this as your normal user, without sudo: it asks for sudo itself when it needs it. Run as root, "
             "it would make a venv/ and .env that the app's service can't use.")
    import system_setup
    if "--remove-kiosk" in args:
        removed = system_setup.remove_kiosk()
        say("  [ok] The kiosk is taken out; it stops after the next restart" if removed else "  [--] No kiosk to remove")
        return
    check_python()
    if "--skip-packages" in args:
        say("  [--] Packages skipped (--skip-packages)")
    else:
        install_packages()
    keys_new = ensure_env()
    check_frontend()
    interactive = sys.stdin.isatty()
    system_setup.setup_service(interactive, choice(args, "service"), restart="--no-restart" not in args)
    system_setup.setup_kiosk(interactive, choice(args, "kiosk"))
    system_setup.setup_reboot(interactive, choice(args, "auto-restart"))
    system_setup.setup_logs(interactive, choice(args, "keep-logs"))

    say("\nDone. Next:")
    if os.path.isfile(system_setup.UNIT_PATH):
        say("  - It runs as the highlight service: sudo systemctl status highlight   (its log: journalctl -u highlight)")
    else:
        run = r"venv\Scripts\python app.py" if WINDOWS else "venv/bin/gunicorn -c gunicorn.conf.py app:app"
        say(f"  - Start it (from {HERE}):  {run}")
    say("  - Open http://highlight-calendar.local:5000 (http://localhost:5000 on this machine). The first time, a")
    say("    setup wizard walks through the rest: people, calendars, weather, AI and email, backups.")
    say("  - Updates: the calendar checks GitHub itself and offers them in its notifications and Settings. By")
    say("    hand: git pull, then run this again.")
    if keys_new:
        say("  - Back up .env somewhere safe (not in git). TOKEN_ENCRYPTION_KEY can't be recovered if it's lost.")
    say("")
    if "--no-restart" not in args:
        system_setup.finish_on_screen(interactive)


if __name__ == "__main__":
    main(sys.argv[1:])
