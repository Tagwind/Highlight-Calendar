"""Smart Home: a screen for Home Assistant (lights, scenes, who is in which room).

Off until turned on in Settings (app_settings 'smart_home_enabled'). While it is off the screen is not in the side menu
and can't be opened.

Connecting is "Sign in with Home Assistant" (home_assistant.py explains the flow): /auth/home-assistant/login sends the
browser to HA, HA sends it back to /auth/home-assistant/callback, and the calendar keeps a long-lived token of its own,
encrypted (token_crypto). The token never goes to the browser.

Security notes:
  - The sign-in's `state` is made per attempt, kept in the Flask session and checked on the way back (CSRF).
  - The app's own address (the request's host) is its client_id. HA shows it on its sign-in page.
"""
import logging
import secrets
from urllib.parse import urlencode

from flask import Blueprint, jsonify, redirect, request, session

from api_utils import json_object
from db import get_db
import home_assistant as ha
from token_crypto import decrypt_token, encrypt_token

logger = logging.getLogger(__name__)
smart_home_bp = Blueprint("smart_home", __name__)

# app_settings
ENABLED_KEY = "smart_home_enabled"  # '1' on, anything else (or no row) off
URL_KEY = "smart_home_url"  # HA's address, kept after disconnecting so it needn't be typed again
TOKEN_KEY = "smart_home_token"  # the long-lived token, encrypted
USER_KEY = "smart_home_user"  # the HA user who signed in
HOME_KEY = "smart_home_home"  # the home's name in HA
CONNECTION_KEYS = (TOKEN_KEY, USER_KEY, HOME_KEY)

SETTINGS_PAGE = "/settings#smart-home"


def _get(db, key):
    row = db.execute("SELECT value FROM app_settings WHERE key=?", (key,)).fetchone()
    return row["value"] if row else None


def _set(db, key, value):
    db.execute(
        "INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        (key, value),
    )


def _settings(db):
    connected = bool(_get(db, TOKEN_KEY))
    return {
        "enabled": _get(db, ENABLED_KEY) == "1",
        "url": _get(db, URL_KEY) or "",
        "connected": connected,
        "user": (_get(db, USER_KEY) or "") if connected else "",
        "home": (_get(db, HOME_KEY) or "") if connected else "",
    }


def connection(db):
    """HA's address and the token, for talking to it, or None while it isn't connected."""
    url, token = _get(db, URL_KEY), _get(db, TOKEN_KEY)
    return (url, decrypt_token(token)) if url and token else None


@smart_home_bp.route("/api/settings/smart-home")
def get_settings():
    db = get_db()
    try:
        return jsonify(_settings(db))
    finally:
        db.close()


@smart_home_bp.route("/api/settings/smart-home", methods=["PATCH"])
def update_settings():
    data = json_object()
    db = get_db()
    try:
        if "enabled" in data:
            if not isinstance(data["enabled"], bool):
                return jsonify({"error": "enabled must be true or false"}), 400
            _set(db, ENABLED_KEY, "1" if data["enabled"] else "0")
            db.commit()
        return jsonify(_settings(db))
    finally:
        db.close()


@smart_home_bp.route("/api/smart-home/connection", methods=["DELETE"])
def disconnect():
    """Forgets the connection, and deletes the calendar's token in HA when HA can be reached. `token_deleted` false
    means it's still listed in HA (Profile › Security) for deleting by hand."""
    db = get_db()
    try:
        current = connection(db)
        deleted = ha.delete_own_token(*current) if current else True
        for key in CONNECTION_KEYS:
            db.execute("DELETE FROM app_settings WHERE key=?", (key,))
        db.commit()
        return jsonify({**_settings(db), "token_deleted": deleted})
    finally:
        db.close()


# ── Sign in with Home Assistant ──────────────────────────────────────────────────────────────────────────────────

def _client_id():
    # The address the app was opened at, e.g. http://highlight:5000/ (http://localhost:4200/ through the dev proxy)
    return request.host_url


def _redirect_uri():
    return request.host_url + "auth/home-assistant/callback"


def _back_with_error(message):
    return redirect(f"/settings#{urlencode({'smart-home': 'error', 'message': message})}")


@smart_home_bp.route("/auth/home-assistant/login")
def login():
    url = ha.normalize_url(request.args.get("url"))
    if not url:
        return _back_with_error("That doesn't look like a Home Assistant address, e.g. http://homeassistant.local:8123")
    state = secrets.token_urlsafe(32)
    session["ha_state"] = state
    session["ha_url"] = url
    session["ha_client_id"] = _client_id()
    return redirect(ha.authorize_url(url, _client_id(), _redirect_uri(), state))


@smart_home_bp.route("/auth/home-assistant/callback")
def callback():
    expected_state = session.pop("ha_state", None)
    url = session.pop("ha_url", None)
    client_id = session.pop("ha_client_id", None)
    returned_state = request.args.get("state")
    if not expected_state or not returned_state or not secrets.compare_digest(returned_state, expected_state):
        # Also what an old or reloaded sign-in page gives, so it's explained as that rather than as an attack
        logger.warning("Home Assistant sign-in returned an unknown state; refused")
        return _back_with_error("That sign-in had expired or was started elsewhere. Please sign in again.")
    code = request.args.get("code")
    if not code:
        return _back_with_error("Home Assistant didn't finish the sign-in. Please try again.")

    try:
        tokens = ha.exchange_code(url, client_id, code)
        try:
            made = ha.create_long_lived_token(url, tokens["access_token"])
        finally:
            if tokens.get("refresh_token"):
                ha.revoke_refresh_token(url, tokens["refresh_token"])
    except ha.HomeAssistantError as exc:
        logger.warning("Connecting Home Assistant at %s failed: %s", url, exc)
        return _back_with_error(str(exc))

    db = get_db()
    try:
        # Signing in again replaces the old token: delete it in HA too, so the list there doesn't grow
        old = connection(db)
        if old:
            ha.delete_own_token(*old)
        _set(db, URL_KEY, url)
        _set(db, TOKEN_KEY, encrypt_token(made["token"]))
        _set(db, USER_KEY, made["user"])
        _set(db, HOME_KEY, made["home"])
        db.commit()
    finally:
        db.close()
    logger.info("Connected Home Assistant at %s", url)
    return redirect(SETTINGS_PAGE)
