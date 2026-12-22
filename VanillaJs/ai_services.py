"""Where the optional AI services are: Ollama (reads photos and recipe pages) and Hermes (sends email, plans meals).

Set in Settings > AI & email, so the setup wizard can set and test them and a change needs no restart. Each value is
looked for in this order:
  1. app_settings (what Settings saved),
  2. .env, as before Settings had them: OLLAMA_URL, OLLAMA_VISION_MODEL, HERMES_WEBHOOK_URL / HERMES_WEBHOOK_SECRET
     (email), HERMES_MEAL_PLAN_URL / HERMES_MEAL_PLAN_SECRET (Plan with AI),
  3. the default (Ollama only; Hermes has none, so it is off until set).

How fast the AI computer is (ai_speed): "fast" with a graphics card, "slow" without one (a second Pi, a NAS). A slow
one gets longer to answer before the app gives up (ollama_timeout, meal_plan_wait_minutes). The setup script sets it.

Hermes is set as one address (e.g. http://192.168.1.20:8644). The app's two routes on it have fixed names, made with
`hermes webhook subscribe` (docs/SETUP_NOTES.md, section 5): highlight-email and highlight-meal-plan. Each route has
its own secret. The secrets are stored encrypted (token_crypto, like the calendar sign-ins) and never sent back to
the browser: it only learns whether each is set.
"""
import logging
import os
from urllib.parse import urlsplit

from cryptography.fernet import InvalidToken

from db import get_db

logger = logging.getLogger(__name__)

DEFAULT_OLLAMA_URL = "http://localhost:11434"
DEFAULT_OLLAMA_MODEL = "qwen3.5:9b"
EMAIL_ROUTE = "highlight-email"
MEAL_PLAN_ROUTE = "highlight-meal-plan"

# app_settings keys
OLLAMA_URL = "ollama_url"
OLLAMA_MODEL = "ollama_model"
HERMES_URL = "hermes_url"
EMAIL_SECRET = "hermes_email_secret"
MEAL_PLAN_SECRET = "hermes_meal_plan_secret"
AI_SPEED = "ai_speed"
SECRETS = (EMAIL_SECRET, MEAL_PLAN_SECRET)
KEYS = (OLLAMA_URL, OLLAMA_MODEL, HERMES_URL, AI_SPEED, *SECRETS)
MAX_LENGTH = 300

SPEEDS = ("fast", "slow")
# How long one Ollama request may take. Fast: a model on a graphics card answers in seconds, after a ~30s first load.
# Slow: a model on a CPU takes minutes for a photo. (The server's threads have no time limit: gunicorn.conf.py.)
OLLAMA_TIMEOUT_SECONDS = {"fast": 100, "slow": 600}
# How long Plan with AI waits for Hermes before calling it failed
MEAL_PLAN_WAIT_MINUTES = {"fast": 15, "slow": 60}


def _saved():
    """What Settings saved, secrets decrypted. A secret that can't be decrypted (TOKEN_ENCRYPTION_KEY changed) counts
    as not set, so it falls back to .env, and is logged."""
    db = get_db()
    try:
        rows = db.execute(
            f"SELECT key, value FROM app_settings WHERE key IN ({','.join('?' * len(KEYS))})", KEYS
        ).fetchall()
    finally:
        db.close()
    saved = {row["key"]: row["value"] for row in rows if row["value"]}
    for key in SECRETS:
        if key in saved:
            # Imported only when needed: modules using the AI (and their tests) load without TOKEN_ENCRYPTION_KEY
            from token_crypto import decrypt_token
            try:
                saved[key] = decrypt_token(saved[key])
            except InvalidToken:
                logger.warning("The saved %s can't be decrypted (TOKEN_ENCRYPTION_KEY changed?); set it again", key)
                del saved[key]
    return saved


def _env(name):
    return os.environ.get(name, "").strip()


def _hermes_base_from(route_url):
    """http://host:8644 from a .env route URL such as http://host:8644/webhooks/highlight-email."""
    parts = urlsplit(route_url)
    return f"{parts.scheme}://{parts.netloc}" if parts.scheme and parts.netloc else ""


def ollama_url(saved=None):
    saved = _saved() if saved is None else saved
    return (saved.get(OLLAMA_URL) or _env("OLLAMA_URL") or DEFAULT_OLLAMA_URL).rstrip("/")


def ollama_model(saved=None):
    saved = _saved() if saved is None else saved
    return saved.get(OLLAMA_MODEL) or _env("OLLAMA_VISION_MODEL") or DEFAULT_OLLAMA_MODEL


def ai_speed(saved=None):
    """'fast' (the AI computer has a graphics card) or 'slow' (it hasn't): how long the app waits for the AI."""
    saved = _saved() if saved is None else saved
    speed = saved.get(AI_SPEED)
    return speed if speed in SPEEDS else "fast"


def ollama_timeout():
    return OLLAMA_TIMEOUT_SECONDS[ai_speed()]


def meal_plan_wait_minutes():
    return MEAL_PLAN_WAIT_MINUTES[ai_speed()]


def hermes_url(saved=None):
    """Hermes' address (scheme, host and port), or '' when it isn't set anywhere."""
    saved = _saved() if saved is None else saved
    return (saved.get(HERMES_URL) or _hermes_base_from(_env("HERMES_WEBHOOK_URL"))
            or _hermes_base_from(_env("HERMES_MEAL_PLAN_URL"))).rstrip("/")


def _route(route, secret_key, env_url, env_secret, saved):
    base = saved.get(HERMES_URL)
    url = f"{base.rstrip('/')}/webhooks/{route}" if base else _env(env_url)
    return url, saved.get(secret_key) or _env(env_secret)


def hermes_email(saved=None):
    """(url, secret) of Hermes' email route; either is '' when not set."""
    saved = _saved() if saved is None else saved
    return _route(EMAIL_ROUTE, EMAIL_SECRET, "HERMES_WEBHOOK_URL", "HERMES_WEBHOOK_SECRET", saved)


def hermes_meal_plan(saved=None):
    """(url, secret) of Hermes' Plan with AI route; either is '' when not set."""
    saved = _saved() if saved is None else saved
    return _route(MEAL_PLAN_ROUTE, MEAL_PLAN_SECRET, "HERMES_MEAL_PLAN_URL", "HERMES_MEAL_PLAN_SECRET", saved)


def _source(saved, key, *env_names):
    if saved.get(key):
        return "settings"
    return "env" if any(_env(n) for n in env_names) else "default"


def summary():
    """What Settings shows: the values in use and where each came from ('settings', 'env' or 'default'), and for
    each secret only whether it is set."""
    saved = _saved()
    email_url, email_secret = hermes_email(saved)
    plan_url, plan_secret = hermes_meal_plan(saved)
    return {
        "ollama_url": ollama_url(saved),
        "ollama_url_source": _source(saved, OLLAMA_URL, "OLLAMA_URL"),
        "ollama_model": ollama_model(saved),
        "ollama_model_source": _source(saved, OLLAMA_MODEL, "OLLAMA_VISION_MODEL"),
        "ai_speed": ai_speed(saved),
        "hermes_url": hermes_url(saved),
        "hermes_url_source": _source(saved, HERMES_URL, "HERMES_WEBHOOK_URL", "HERMES_MEAL_PLAN_URL"),
        "email_secret_set": bool(email_secret),
        "email_secret_source": _source(saved, EMAIL_SECRET, "HERMES_WEBHOOK_SECRET"),
        "meal_plan_secret_set": bool(plan_secret),
        "meal_plan_secret_source": _source(saved, MEAL_PLAN_SECRET, "HERMES_MEAL_PLAN_SECRET"),
        "email_ready": bool(email_url and email_secret),
        "meal_plan_ready": bool(plan_url and plan_secret),
    }


def clean_url(raw, what):
    """An http(s) address with a host, without a trailing slash or path; '' clears it. Raises ValueError for anything
    else, with a message for people."""
    url = (raw or "").strip().rstrip("/")
    if not url:
        return ""
    if "://" not in url:
        url = "http://" + url
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname or len(url) > MAX_LENGTH:
        raise ValueError(f"{what} should be an address like http://192.168.1.20:{'11434' if 'Ollama' in what else '8644'}")
    if parts.path not in ("", "/") or parts.query or parts.fragment:
        raise ValueError(f"{what} should be just the address and port, without a path")
    return f"{parts.scheme}://{parts.netloc}"


def save(changes):
    """Saves the given settings: ollama_url, ollama_model, ai_speed, hermes_url, hermes_email_secret,
    hermes_meal_plan_secret. An empty value clears one, so .env (or the default) is used again. Raises ValueError for a
    bad value."""
    values = {}
    if AI_SPEED in changes:
        speed = (changes[AI_SPEED] or "").strip()
        if speed and speed not in SPEEDS:
            raise ValueError("ai_speed must be fast or slow")
        values[AI_SPEED] = "" if speed == "fast" else speed  # fast is the default: nothing saved
    for key in (OLLAMA_URL, HERMES_URL):
        if key in changes:
            values[key] = clean_url(changes[key], "The Ollama address" if key == OLLAMA_URL else "Hermes' address")
    if OLLAMA_MODEL in changes:
        model = (changes[OLLAMA_MODEL] or "").strip()
        if len(model) > MAX_LENGTH or any(c.isspace() for c in model):
            raise ValueError("The model should be a name like qwen3.5:9b")
        values[OLLAMA_MODEL] = model
    for key in SECRETS:
        if key in changes:
            secret = (changes[key] or "").strip()
            if len(secret) > MAX_LENGTH:
                raise ValueError("That secret is too long")
            if secret:
                from token_crypto import encrypt_token
                values[key] = encrypt_token(secret)
            else:
                values[key] = ""
    db = get_db()
    try:
        for key, value in values.items():
            if value:
                db.execute("INSERT INTO app_settings (key, value) VALUES (?, ?) "
                           "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, value))
            else:
                db.execute("DELETE FROM app_settings WHERE key=?", (key,))
        db.commit()
    finally:
        db.close()
