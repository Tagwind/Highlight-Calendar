"""Checks, before the rest of the app loads, that this machine can run it: a new enough Python, and the settings in
.env without which nothing works. A first install that skipped `python install.py` then gets one clear message
saying what to do, instead of a Python traceback from deep inside the app.

Exits with code 3 because that is what gunicorn reads as "the worker couldn't boot": it stops with the message
rather than restarting the worker forever. `python app.py` just prints the message and stops.
"""
import base64
import binascii
import os
import sys

MIN_PYTHON = (3, 10)
ENV_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env")
REQUIRED = {
    "FLASK_SECRET_KEY": "signs the steps of signing in to Google Calendar and Home Assistant",
    "TOKEN_ENCRYPTION_KEY": "encrypts the calendar sign-ins stored in the database",
}


def _stop(problems):
    lines = ["", "Highlight Calendar can't start:", *(f"  - {p}" for p in problems), "",
             "Run the installer from the VanillaJs folder, which fills in what's missing and never changes keys",
             "that are already set:",
             "    python install.py", "", "See docs/SETUP_NOTES.md, section 1.", ""]
    print("\n".join(lines), file=sys.stderr, flush=True)
    raise SystemExit(3)


def _valid_fernet_key(key):
    try:
        return len(base64.urlsafe_b64decode(key.encode())) == 32
    except (binascii.Error, ValueError):
        return False


def require_settings():
    """Stops the app with an explanation when Python is too old or a required .env setting is missing or broken."""
    problems = []
    if sys.version_info < MIN_PYTHON:
        problems.append(f"Python {'.'.join(map(str, MIN_PYTHON))} or newer is needed; this is {sys.version.split()[0]}.")
    where = ENV_FILE if os.path.isfile(ENV_FILE) else f"{ENV_FILE} (the file doesn't exist yet)"
    for key, why in REQUIRED.items():
        if not os.environ.get(key, "").strip():
            problems.append(f"{key} is missing from {where}. It {why}.")
    key = os.environ.get("TOKEN_ENCRYPTION_KEY", "").strip()
    if key and not _valid_fernet_key(key):
        problems.append("TOKEN_ENCRYPTION_KEY in .env isn't a valid key (it should be 44 characters ending in '='). "
                        "If it was copied from a backup, check it was copied whole; making a new one means "
                        "reconnecting every calendar account.")
    if problems:
        _stop(problems)
