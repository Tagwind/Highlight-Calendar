"""Setting up Google Calendar from the app: the Google Cloud OAuth client (client ID and secret) that every Google
sign-in goes through. The Google setup wizard (Settings > Calendars) walks people through making one in Google
Cloud, and sends it here, as the file Google downloads or as the two values. It is checked with Google before it is
saved, and saved in app_settings (the secret encrypted, like the sign-ins), so no .env edit and no restart. A client
in .env (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET) still works, when nothing is saved here.

    GET    /api/calendar-accounts/google/setup   {configured, source, client_id, redirect_uri, forward_uri,
                                                  forward_ready, connects_here}
    PUT    /api/calendar-accounts/google/setup   {client_json} or {client_id, client_secret}: checks, then saves
    DELETE /api/calendar-accounts/google/setup   forgets the saved client (.env's is used again, if any)

The secret never goes back to the browser.
"""
import json
import logging
import re

import requests
from flask import Blueprint, jsonify

from api_utils import json_object
from blueprints.calendar_accounts import FORWARD_URI, _forward_ready, _redirect_uri, forget_forward_checks
from calendar_providers import PROVIDERS
from calendar_providers.google_calendar import (
    CLIENT_ID_KEY, CLIENT_SECRET_KEY, TOKEN_URL, client_settings, redirect_registered,
)
from db import get_db

logger = logging.getLogger(__name__)
google_setup_bp = Blueprint("google_setup", __name__)

CLIENT_ID_PATTERN = re.compile(r"^[0-9]+-[0-9a-z]+\.apps\.googleusercontent\.com$")
MAX_FILE = 20_000
MAX_SECRET = 200
# Sent to Google's token endpoint to check a client: a code that can't be real. Google answers invalid_client when
# the client ID or secret is wrong, and invalid_grant (the code) when they're right
CHECK_CODE = "highlight-calendar-setup-check"


class SetupError(ValueError):
    """Something to show next to the form, for people."""


def status():
    client_id, _, source = client_settings()
    return {
        "configured": source is not None,
        "source": source,
        "client_id": client_id or None,
        "redirect_uri": _redirect_uri("google"),
        # The second redirect address, for connecting from phones and computers (calendar_accounts.py), and
        # whether the client lists it yet
        "forward_uri": FORWARD_URI,
        "forward_ready": source is not None and _forward_ready(PROVIDERS["google"]),
        "connects_here": True,
    }


def _from_file(text):
    """(client id, secret, its redirect URIs or None) from the JSON file Google Cloud downloads for a client."""
    if not isinstance(text, str) or len(text) > MAX_FILE:
        raise SetupError("That isn't the file Google Cloud downloads for a client.")
    try:
        data = json.loads(text)
    except ValueError:
        raise SetupError("That file isn't the one Google Cloud downloads: it should be a .json file whose name "
                         "starts with client_secret_.")
    if not isinstance(data, dict):
        raise SetupError("That isn't the file Google Cloud downloads for a client.")
    if "installed" in data and "web" not in data:
        raise SetupError("That client is a Desktop app. Make one of the type Web application instead (step 5).")
    client = data.get("web")
    if not isinstance(client, dict):
        raise SetupError("That isn't the file Google Cloud downloads for a client.")
    uris = client.get("redirect_uris")
    return client.get("client_id"), client.get("client_secret"), uris if isinstance(uris, list) else []


def _clean(client_id, secret):
    client_id = client_id.strip() if isinstance(client_id, str) else ""
    secret = secret.strip() if isinstance(secret, str) else ""
    if not client_id or not secret:
        raise SetupError("Fill in both the client ID and the client secret.")
    if not CLIENT_ID_PATTERN.match(client_id):
        raise SetupError("That doesn't look like a client ID. It's a long code that ends in "
                         ".apps.googleusercontent.com.")
    if len(secret) > MAX_SECRET or any(c.isspace() for c in secret):
        raise SetupError("That doesn't look like a client secret. It's a code with no spaces, usually starting "
                         "with GOCSPX-.")
    return client_id, secret


def check_with_google(client_id, secret):
    """None when Google accepts the client, else why not. A Google that can't be reached raises OSError."""
    try:
        response = requests.post(TOKEN_URL, data={
            "code": CHECK_CODE, "client_id": client_id, "client_secret": secret,
            "redirect_uri": _redirect_uri("google"), "grant_type": "authorization_code",
        }, timeout=(10, 20))
    except requests.RequestException as exc:
        raise OSError(str(exc)) from exc
    try:
        error = response.json().get("error")
    except ValueError:
        error = None
    if error == "invalid_client":
        return ("Google doesn't accept that client ID and secret. Check they were copied whole, or download the "
                "client's file again.")
    if error == "unauthorized_client":
        return "That client can't be used for this. Make one of the type Web application (step 5)."
    # invalid_grant: the client is fine, only the made-up code was refused. The token endpoint doesn't look at the
    # redirect address before refusing the code, so that's asked of the sign-in page
    if redirect_registered(client_id, _redirect_uri("google")) is False:
        return (f"The client doesn't have this calendar's redirect URI yet: add {_redirect_uri('google')} under "
                "Authorized redirect URIs (step 5), and Save.")
    return None


def save(client_id, secret):
    from token_crypto import encrypt_token
    db = get_db()
    try:
        for key, value in ((CLIENT_ID_KEY, client_id), (CLIENT_SECRET_KEY, encrypt_token(secret))):
            db.execute("INSERT INTO app_settings (key, value) VALUES (?, ?) "
                       "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, value))
        db.commit()
    finally:
        db.close()


@google_setup_bp.route("/api/calendar-accounts/google/setup")
def get_setup():
    return jsonify(status())


@google_setup_bp.route("/api/calendar-accounts/google/setup", methods=["PUT"])
def put_setup():
    data = json_object()
    warning = None
    try:
        if data.get("client_json") is not None:
            client_id, secret, uris = _from_file(data["client_json"])
            client_id, secret = _clean(client_id, secret)
            if _redirect_uri("google") not in uris:
                raise SetupError(f"That client doesn't have this calendar's redirect URI yet. In Google Cloud, open "
                                 f"the client, add {_redirect_uri('google')} under Authorized redirect URIs, "
                                 f"save, and download its file again.")
        else:
            client_id, secret = _clean(data.get("client_id"), data.get("client_secret"))
        try:
            problem = check_with_google(client_id, secret)
        except OSError as exc:
            logger.warning("Couldn't reach Google to check the client: %s", exc)
            problem = None
            warning = "Google couldn't be reached to check it, so it was saved unchecked."
        if problem:
            raise SetupError(problem)
    except SetupError as exc:
        return jsonify({"error": str(exc)}), 400
    save(client_id, secret)
    forget_forward_checks()
    logger.info("Google Calendar's client was set up in Settings")
    return jsonify({**status(), "warning": warning})


@google_setup_bp.route("/api/calendar-accounts/google/setup", methods=["DELETE"])
def delete_setup():
    db = get_db()
    try:
        db.execute("DELETE FROM app_settings WHERE key IN (?, ?)", (CLIENT_ID_KEY, CLIENT_SECRET_KEY))
        db.commit()
    finally:
        db.close()
    forget_forward_checks()
    return jsonify(status())
