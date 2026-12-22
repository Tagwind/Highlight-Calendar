"""
Provider-agnostic routes for connecting calendar accounts (Google, Outlook, ...)
and syncing their events. Register with:

    from blueprints.calendar_accounts import calendar_bp
    app.register_blueprint(calendar_bp)

Security notes:
  - OAuth `state` is generated per login attempt and signed with FLASK_SECRET_KEY (it carries the provider, the
    sync direction and where to return to), then verified on callback, so a forged or stale sign-in is refused.
    It isn't kept in a cookie: Google returns to OAUTH_REDIRECT_BASE (localhost), which is often a different
    address from the one the sign-in started on (highlight-calendar.local), and cookies don't cross addresses.
  - Google returns over plain http only to localhost, so a sign-in started from another device (a phone, a
    computer) comes back through a forwarding page instead, or by pasting the address it ended on: see "Signing in
    from another device" below. The state is checked the same way whichever way it comes back.
  - access_token / refresh_token are encrypted at rest via token_crypto before
    ever touching SQLite, and decrypted only in memory when needed for an API call.
"""

import base64
import json
import os
import secrets
import logging
import threading
import time
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, urlencode, urlsplit
from flask import Blueprint, Response, abort, current_app, redirect, request, jsonify
from markupsafe import escape
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer

from api_utils import json_object
from db import get_db
from mdns import announced_host, own_addresses, server_port
from calendar_providers import get_provider, available_providers, PROVIDERS
from calendar_providers.base import InvalidCredentialsError, ProviderError
from token_crypto import encrypt_token, decrypt_token
from sync_engine import (
    run_sync, refresh_calendar_list, sync_lock, SyncBusy, mark_account_ok, account_notification_keys,
)
from blueprints.notifications import remove_notification

logger = logging.getLogger(__name__)
calendar_bp = Blueprint("calendar_accounts", __name__)


@calendar_bp.errorhandler(SyncBusy)
def _sync_busy(exc):
    return jsonify({"error": str(exc)}), 409


# Where the provider sends the person back after they sign in. It has to be registered with the provider (Google
# Cloud console > Credentials > the OAuth client's redirect URIs) exactly as built here, so it is fixed rather than
# taken from the request: set OAUTH_REDIRECT_BASE in .env to the address the app is opened at, e.g.
# http://localhost:5000 on the Pi itself. (Google accepts plain http only for localhost; anything else needs https.)
_port = server_port()
DEFAULT_REDIRECT_BASE = "http://localhost" if _port == 80 else f"http://localhost:{_port}"


def _redirect_base() -> str:
    return (os.environ.get("OAUTH_REDIRECT_BASE") or DEFAULT_REDIRECT_BASE).rstrip("/")


def _redirect_uri(provider_key: str) -> str:
    return f"{_redirect_base()}/auth/{provider_key}/callback"


# A sign-in has this long to come back from the provider before its state counts as expired
STATE_MAX_AGE_SECONDS = 15 * 60
LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1"}


def _state_signer():
    return URLSafeTimedSerializer(current_app.secret_key, salt="calendar-oauth-state")


def _own_hostnames():
    """Names and addresses that reach this machine, which a finished sign-in may return the browser to."""
    hosts = LOOPBACK_HOSTS | own_addresses()
    if announced_host():
        hosts.add(announced_host())
    hosts.update(urlsplit(o.strip()).hostname or "" for o in os.environ.get("ALLOWED_ORIGINS", "").split(","))
    hosts.add((urlsplit(_redirect_base()).hostname or "").lower())
    return {h.lower() for h in hosts if h}


def _return_origin():
    """The address the sign-in was started on (e.g. http://highlight-calendar.local:5000), so the browser goes back
    there afterwards rather than to the redirect address. None when the Host isn't one of this machine's own names:
    a made-up Host header must not turn the callback into a redirect to another site."""
    host = (urlsplit(f"//{request.host}").hostname or "").lower()
    return f"{request.scheme}://{request.host}" if host in _own_hostnames() else None


def _signs_in_elsewhere():
    """True when the provider can't send this browser back: the redirect goes to localhost (all Google allows over
    plain http), and the browser is on another device, whose localhost isn't this machine."""
    if (urlsplit(_redirect_base()).hostname or "").lower() not in LOOPBACK_HOSTS:
        return False
    return (request.remote_addr or "").split("%")[0] not in own_addresses()


def _provider_or_404(provider_key, auth_type=None):
    """The provider, or a 404 when this server doesn't offer it (unknown, not set up, or signs in another way)."""
    provider = PROVIDERS.get(provider_key)
    if not provider or not provider.is_configured() or (auth_type and provider.auth_type != auth_type):
        abort(404)
    return provider


# ---------------------------------------------------------------------------
# Connect an account (works for any registered provider)
# ---------------------------------------------------------------------------

@calendar_bp.route("/auth/<provider_key>/login")
def login(provider_key):
    """Signing in on the device the app runs on (the wall display): the provider sends this same tab back to
    localhost. Other devices start with POST /api/calendar-accounts/oauth/start instead."""
    provider = _provider_or_404(provider_key, "oauth")

    if _signs_in_elsewhere():
        logger.info("%s sign-in from %s went to /login; it starts from the connect wizard", provider_key,
                    request.remote_addr)
        return _back_to_wizard("Start connecting from Settings > Calendars > Connect a calendar.")

    # Wizard's sync-direction choice, carried through the provider's page so it can be applied in the callback.
    # None when absent, so reconnecting just to grant new permissions keeps the existing setting.
    state, _ = _new_state(provider_key, request.args.get("sync_direction"), "here")
    return redirect(provider.get_auth_url(_redirect_uri(provider_key), state))


def _back_to_wizard(message, return_to=None):
    """Ends a sign-in that didn't work: back to the app, where the connect wizard opens and shows `message`."""
    return redirect(f"{return_to or ''}/#{urlencode({'connect-wizard': 'error', 'message': message})}")


# --- Signing in from another device (a phone, a computer) -------------------------------------------------------
# Google sends people back over plain http only to localhost, and another device's localhost isn't this machine.
# So a sign-in started elsewhere goes one of two ways ("via"):
#   forward  Google returns to FORWARD_URI, a static page (docs/connect/ on GitHub Pages, https, so Google accepts
#            it) that sends the browser on to this calendar's own address, read from the start of `state`. It
#            needs FORWARD_URI registered in the Google client, which the setup wizard asks for.
#   paste    the client doesn't list FORWARD_URI (set up before it existed): Google returns to localhost, which
#            doesn't load on that device, and the person pastes that page's address into the wizard instead.
# Either way the sign-in opens in a new tab, and the wizard waits in its own tab (GET .../oauth/<sign_in>), with a
# box to paste the address into (POST .../oauth/finish) if the forwarding page can't reach the calendar either.
FORWARD_URI = os.environ.get("OAUTH_FORWARD_URI") or "https://tagwind.github.io/Highlight-Calendar/connect/"
FORWARD_CHECK_OK_SECONDS = 3600
FORWARD_CHECK_RETRY_SECONDS = 60
_forward_checks = {}  # provider key -> (registered?, when it was checked)


def forget_forward_checks():
    """Called when a provider's client changes (google_setup.py), so it's checked afresh."""
    _forward_checks.clear()


def _forward_ready(provider):
    """Whether the provider's client lists FORWARD_URI. Asked of the provider, remembered for a while."""
    now = time.monotonic()
    known = _forward_checks.get(provider.key)
    if known and now - known[1] < (FORWARD_CHECK_OK_SECONDS if known[0] else FORWARD_CHECK_RETRY_SECONDS):
        return known[0]
    ready = provider.redirect_registered(FORWARD_URI) is True
    _forward_checks[provider.key] = (ready, now)
    return ready


def _connect_via(provider):
    """How a sign-in started from this browser comes back: 'here' (this machine), 'forward' or 'paste'."""
    if not _signs_in_elsewhere():
        return "here"
    return "forward" if _forward_ready(provider) else "paste"


def _redirect_for(provider_key, via):
    return FORWARD_URI if via == "forward" else _redirect_uri(provider_key)


def _new_state(provider_key, direction, via):
    """A signed `state` for a new sign-in, and its nonce (which the waiting wizard asks about)."""
    nonce = secrets.token_urlsafe(16)
    state = _state_signer().dumps({
        "provider": provider_key,
        "direction": direction if direction in ("pull", "two_way") else None,
        "return_to": _return_origin(),
        "via": via,
        "nonce": nonce,
    })
    if via == "forward":
        # The forwarding page reads where to send the browser from before the "~" (it can't check signatures);
        # it only sends it to addresses on a home network
        origin = (_return_origin() or "").encode()
        state = base64.urlsafe_b64encode(origin).decode().rstrip("=") + "~" + state
    return state, nonce


# Sign-ins from other devices that have come back, by nonce, for the wizard waiting in the other tab
_results = {}
_results_lock = threading.Lock()


def _record(nonce, result):
    now = time.monotonic()
    with _results_lock:
        for old, (_, at) in list(_results.items()):
            if now - at > STATE_MAX_AGE_SECONDS:
                del _results[old]
        _results[nonce] = (result, now)


# Nonces of states already returned, so each sign-in comes back once (a reload or replay is refused). In memory:
# the app runs in one process (gunicorn.conf.py), and a restart forgets them, which only re-allows states from the
# last STATE_MAX_AGE_SECONDS.
_used_nonces = {}
_used_nonces_lock = threading.Lock()


def _use_nonce(nonce):
    """True the first time a sign-in's nonce comes back, False after that."""
    now = time.monotonic()
    with _used_nonces_lock:
        for old, at in list(_used_nonces.items()):
            if now - at > STATE_MAX_AGE_SECONDS:
                del _used_nonces[old]
        if nonce in _used_nonces:
            return False
        _used_nonces[nonce] = now
        return True


def _read_state(raw):
    """The sign-in's details from a returned `state`: (details, None), or (None, why it was refused)."""
    if not raw:
        return None, "missing"
    raw = raw.rsplit("~", 1)[-1]  # a forwarded sign-in's return address comes first
    try:
        details = _state_signer().loads(raw, max_age=STATE_MAX_AGE_SECONDS)
    except SignatureExpired:
        return None, "expired"
    except BadSignature:
        return None, "forged or from another server"
    if not isinstance(details, dict) or not details.get("nonce"):
        return None, "unreadable"
    if not _use_nonce(details["nonce"]):
        return None, "already used"
    return details, None


# What a provider sends back when the person doesn't finish signing in (OAuth 2.0's error codes)
OAUTH_ERRORS = {
    "access_denied": "The sign-in was cancelled, so nothing was connected.",
    "consent_required": "Access wasn't granted, so nothing was connected.",
}


class SignInError(Exception):
    """A sign-in that came back but didn't connect anything. The message is meant for people."""


def _complete(provider_key, provider, details, args):
    """Finishes a sign-in from what the provider sent back (args: its code, error and state, already read into
    details). Saves the account and fetches its calendars. Returns (account id, email); raises SignInError."""
    if args.get("error"):
        error = args["error"]
        logger.info("%s sign-in ended with %s", provider_key, error)
        raise SignInError(OAUTH_ERRORS.get(error, f"{provider.label} didn't finish the sign-in ({error})."))
    if provider_key != details.get("provider"):
        raise SignInError("That sign-in was for a different calendar service. Please connect again.")
    code = args.get("code")
    if not code:
        raise SignInError(f"{provider.label} didn't send the sign-in back. Please connect again.")
    sync_direction = details.get("direction")

    try:
        tokens = provider.exchange_code(code, _redirect_for(provider_key, details.get("via")))
    except ProviderError as exc:
        logger.warning("Connecting a %s account failed: %s", provider_key, exc)
        raise SignInError(f"Connecting the account didn't work: {exc}") from None
    expiry = (datetime.now(timezone.utc) + timedelta(seconds=tokens["expires_in"])).isoformat()

    encrypted_access = encrypt_token(tokens["access_token"])

    db = get_db()
    try:
        existing = db.execute(
            "SELECT id, refresh_token FROM calendar_accounts WHERE provider=? AND email=?",
            (provider_key, tokens["email"]),
        ).fetchone()

        if existing:
            if tokens["refresh_token"]:
                refresh_token = encrypt_token(tokens["refresh_token"])
            else:
                refresh_token = existing["refresh_token"]  # already encrypted from before
            db.execute(
                "UPDATE calendar_accounts SET access_token=?, refresh_token=?, expiry=?, "
                "sync_direction=COALESCE(?, sync_direction), scopes=? WHERE id=?",
                (encrypted_access, refresh_token, expiry, sync_direction, tokens.get("scopes"), existing["id"]),
            )
            account_id = existing["id"]
        else:
            if not tokens["refresh_token"]:
                raise SignInError(
                    f"{provider.label} didn't allow offline access. Remove this app from the account's "
                    "connected apps at the provider, then connect again.")
            cur = db.execute(
                "INSERT INTO calendar_accounts (provider, email, auth_type, access_token, refresh_token, expiry, "
                "sync_direction, scopes) VALUES (?, ?, 'oauth', ?, ?, ?, ?, ?)",
                (provider_key, tokens["email"], encrypted_access,
                 encrypt_token(tokens["refresh_token"]), expiry, sync_direction or "pull", tokens.get("scopes")),
            )
            account_id = cur.lastrowid

        db.commit()
        try:
            with sync_lock():
                # Reconnecting is how a refused sign-in is fixed: clear that, and the notifications about it
                mark_account_ok(db, account_id, synced=False)
                account = db.execute("SELECT * FROM calendar_accounts WHERE id=?", (account_id,)).fetchone()
                # New calendars come in switched off; the wizard's next step picks which to sync
                refresh_calendar_list(db, provider, account, tokens["access_token"])  # plaintext token for this call
        except (SyncBusy, ProviderError) as exc:
            db.rollback()
            logger.warning("Fetching the calendars of %s failed: %s", tokens["email"], exc)
            # The account is saved; the next sync fetches its calendars (switched off, to pick in Settings)
            raise SignInError(f"{tokens['email']} is connected, but its calendars couldn't be fetched yet. "
                              "They'll appear in Settings > Calendars after the next sync.") from None
    finally:
        db.close()
    return account_id, tokens["email"]


def _finished_page(message, ok):
    """What the sign-in's own tab shows when it was started on another device: the wizard is in the other tab."""
    title = "Connected" if ok else "Not connected"
    page = f"""<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title} · Highlight Calendar</title>
<style>body{{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.5rem;color:#222}}
h1{{font-size:1.4rem}}.no{{color:#b3261e}}</style></head>
<body><h1 class="{'' if ok else 'no'}">{'✓ ' if ok else ''}{title}</h1><p>{escape(message)}</p>
<p>Close this tab and go back to the calendar's tab{' to pick which calendars to show' if ok else ''}.</p>
</body></html>"""
    return Response(page, mimetype="text/html")


@calendar_bp.route("/auth/<provider_key>/callback")
def callback(provider_key):
    provider = _provider_or_404(provider_key, "oauth")

    # --- CSRF check: state must be one this server signed, recently, for this same provider ---
    details, refused = _read_state(request.args.get("state"))
    return_to = details.get("return_to") if details else None
    # Checked again: the state is signed, but a server whose own names changed shouldn't redirect off-machine
    if return_to and (urlsplit(return_to).hostname or "").lower() not in _own_hostnames():
        return_to = None
    elsewhere = details.get("via") in ("forward", "paste") if details else _signs_in_elsewhere()

    try:
        if refused and not request.args.get("error"):
            # Also what an old or reloaded sign-in page gives, so it's explained as that rather than as an attack
            logger.warning("%s sign-in returned a state that was %s; refused", provider_key, refused)
            raise SignInError("That sign-in had expired or was started elsewhere. Please connect again.")
        if refused:
            raise SignInError(OAUTH_ERRORS.get(request.args["error"], "The sign-in didn't finish."))
        account_id, email = _complete(provider_key, provider, details, request.args)
    except SignInError as exc:
        if elsewhere:
            if details:
                _record(details["nonce"], {"state": "failed", "error": str(exc)})
            return _finished_page(str(exc), ok=False)
        return _back_to_wizard(str(exc), return_to)

    if elsewhere:
        _record(details["nonce"], {"state": "done", "account_id": account_id})
        return _finished_page(f"{email} is connected to the calendar.", ok=True)
    # Resume the connect wizard at its "pick calendars" step, with the new
    # account's id so the frontend knows which one to show checkboxes for.
    return redirect(f"{return_to or ''}/#connect-wizard=pick-calendars&account_id={account_id}")


@calendar_bp.route("/api/calendar-accounts/oauth/start", methods=["POST"])
def start_sign_in():
    """Starts a sign-in from another device: {provider, sync_direction?} -> {url (to open in a new tab), via,
    sign_in (to wait on)}. via is 'here' on the device the app runs on, where /auth/<provider>/login is used."""
    data = json_object()
    provider = _provider_or_404(data.get("provider") if isinstance(data.get("provider"), str) else "", "oauth")
    via = _connect_via(provider)
    state, nonce = _new_state(provider.key, data.get("sync_direction"), via)
    return jsonify({"url": provider.get_auth_url(_redirect_for(provider.key, via), state), "via": via,
                    "sign_in": nonce})


@calendar_bp.route("/api/calendar-accounts/oauth/<sign_in>")
def sign_in_result(sign_in):
    """How a sign-in started from another device went: {state: waiting | done | failed, account_id?, error?}."""
    with _results_lock:
        result = _results.get(sign_in)
    return jsonify(result[0] if result else {"state": "waiting"})


@calendar_bp.route("/api/calendar-accounts/oauth/finish", methods=["POST"])
def finish_sign_in():
    """Finishes a sign-in from the address its tab ended on, pasted into the wizard: {address} (the whole
    http://localhost:5000/auth/google/callback?code=...&state=... address, or the forwarding page's). Returns
    {account_id} as the wait does, or {error}."""
    data = json_object()
    address = data.get("address")
    if not isinstance(address, str) or not address.strip():
        return jsonify({"error": "Paste the whole address from the sign-in tab's address bar."}), 400
    address = address.strip()
    query = urlsplit(address).query if "?" in address else address.lstrip("?")
    args = {k: v[0] for k, v in parse_qs(query).items() if v}
    if not args.get("state") or not (args.get("code") or args.get("error")):
        return jsonify({"error": "That isn't the address the sign-in ended on. Copy the whole address from the "
                                 "sign-in tab's address bar (it has code= and state= in it)."}), 400
    details, refused = _read_state(args["state"])
    if refused:
        logger.warning("A pasted sign-in's state was %s; refused", refused)
        why = "was already used" if refused == "already used" else "has expired or is from another calendar"
        return jsonify({"error": f"That sign-in {why}. Connect again."}), 400
    provider = _provider_or_404(details.get("provider") or "", "oauth")
    try:
        account_id, _ = _complete(provider.key, provider, details, args)
    except SignInError as exc:
        _record(details["nonce"], {"state": "failed", "error": str(exc)})
        return jsonify({"error": str(exc)}), 400
    _record(details["nonce"], {"state": "done", "account_id": account_id})
    return jsonify({"account_id": account_id})


@calendar_bp.route("/api/calendar-accounts/connect/<provider_key>", methods=["POST"])
def connect_with_form(provider_key):
    """Connect (or reconnect) an account of a provider that signs in with a form (auth_type 'form').
    Body: {"fields": {name: value, ...} (the provider's form_fields), "sync_direction"?: "pull" | "two_way"}.
    Returns {"account_id"}; the wizard then shows its calendars to pick, as after an OAuth sign-in."""
    provider = _provider_or_404(provider_key, "form")
    data = request.get_json(silent=True) or {}
    fields = data.get("fields")
    if not isinstance(fields, dict) or not all(isinstance(v, str) for v in fields.values()):
        return jsonify({"error": "fields must be an object of text values"}), 400
    missing = [f["label"] for f in provider.form_fields if not (fields.get(f["name"]) or "").strip()]
    if missing:
        return jsonify({"error": f"Fill in {', '.join(missing)}"}), 400
    direction = data.get("sync_direction")
    if direction not in (None, "pull", "two_way"):
        return jsonify({"error": "sync_direction must be 'pull' or 'two_way'"}), 400
    if direction == "two_way" and not provider.supports_write:
        return jsonify({"error": f"{provider.label} can only be synced one way"}), 400
    try:
        result = provider.connect({f["name"]: fields.get(f["name"], "").strip() for f in provider.form_fields})
    except InvalidCredentialsError as exc:
        return jsonify({"error": str(exc)}), 400
    except ProviderError as exc:
        logger.warning("Connecting a %s account failed: %s", provider_key, exc)
        # 400 rather than 502: the wizard shows it next to the form, like a wrong password
        return jsonify({"error": f"Couldn't connect to {provider.label}: {exc}"}), 400

    credentials = encrypt_token(json.dumps(result["credentials"]))
    db = get_db()
    try:
        with sync_lock():
            existing = db.execute("SELECT id FROM calendar_accounts WHERE provider=? AND email=?",
                                  (provider_key, result["account_name"])).fetchone()
            if existing:
                account_id = existing["id"]
                db.execute("UPDATE calendar_accounts SET credentials=?, sync_direction=COALESCE(?, sync_direction) "
                           "WHERE id=?", (credentials, direction, account_id))
            else:
                account_id = db.execute(
                    "INSERT INTO calendar_accounts (provider, email, auth_type, credentials, sync_direction) "
                    "VALUES (?, ?, 'form', ?, ?)",
                    (provider_key, result["account_name"], credentials, direction or "pull"),
                ).lastrowid
            db.commit()
            mark_account_ok(db, account_id, synced=False)
            account = db.execute("SELECT * FROM calendar_accounts WHERE id=?", (account_id,)).fetchone()
            try:
                refresh_calendar_list(db, provider, account, result["credentials"])
            except ProviderError as exc:
                db.rollback()
                # The account is saved; its calendars are fetched again by the next sync
                logger.warning("Fetching the calendars of %s failed: %s", result["account_name"], exc)
        return jsonify({"account_id": account_id}), 201
    finally:
        db.close()


# ---------------------------------------------------------------------------
# Settings UI endpoints
# ---------------------------------------------------------------------------

@calendar_bp.route("/api/calendar-accounts")
def list_accounts():
    """Every connected account with its calendars: only the ones picked in the connect wizard, or with ?all=1
    every calendar in the account (for the wizard, to pick from)."""
    every = request.args.get("all") == "1"
    db = get_db()
    accounts = db.execute(
        "SELECT id, provider, email, auth_type, sync_direction, scopes, status, last_error, last_sync_at "
        "FROM calendar_accounts"
    ).fetchall()
    result = []
    for acc in accounts:
        # synced_via: the account this same calendar is already synced through (one shared with both accounts),
        # so it isn't synced twice; see _synced_elsewhere
        cals = db.execute(
            "SELECT sc.id, sc.calendar_id, sc.summary, sc.color, sc.sync_enabled, sc.access_role, sc.remote_missing, "
            "sc.last_error, sc.chosen, pc.profile_id, "
            "  (SELECT a2.email FROM synced_calendars sc2 JOIN calendar_accounts a2 ON a2.id = sc2.account_id "
            "    WHERE sc2.calendar_id = sc.calendar_id AND a2.provider = ? AND sc2.account_id <> sc.account_id "
            "      AND sc2.sync_enabled = 1 LIMIT 1) AS synced_via "
            "FROM synced_calendars sc LEFT JOIN profile_calendars pc ON pc.synced_calendar_id = sc.id "
            "WHERE sc.account_id=?" + ("" if every else " AND sc.chosen = 1"),
            (acc["provider"], acc["id"]),
        ).fetchall()
        # status: 'ok' | 'error' | 'needs_reconnect'. last_sync_at: the last full sync that worked, SQLite UTC.
        info = {k: acc[k] for k in ("id", "provider", "email", "auth_type", "sync_direction", "status",
                                    "last_error", "last_sync_at")}
        provider = get_provider(acc["provider"])
        info["provider_label"] = provider.label or acc["provider"]
        info["supports_write"] = provider.supports_write
        # Changes made here not sent yet: lost if the account is disconnected
        info["pending_changes"] = db.execute(
            "SELECT COUNT(*) FROM events WHERE account_id=? AND dirty=1", (acc["id"],)
        ).fetchone()[0]
        # True/False once the granted scopes are known, None for accounts connected before they were stored
        info["can_write"] = get_provider(acc["provider"]).has_write_scope(acc["scopes"])
        result.append({**info, "calendars": [dict(c) for c in cals]})
    db.close()
    return jsonify(result)


@calendar_bp.route("/api/calendar-accounts/providers")
def list_providers():
    """The providers that can be connected here, one 'Connect' button each:
    [{"key", "label", "icon", "auth_type": "oauth" | "form", "supports_write", "fields": [form fields],
      "connects_here", "connect_via" (OAuth only)}]. connect_via says how a sign-in from this browser comes back:
    'here', 'forward' or 'paste' (see "Signing in from another device"). connects_here is always true now; it's
    kept for screens that still read it."""
    listed = []
    for p in available_providers():
        if p["auth_type"] == "oauth":
            p = {**p, "connect_via": _connect_via(PROVIDERS[p["key"]])}
        listed.append({**p, "connects_here": True})
    return jsonify(listed)


def _remove_imported_events(db, account_id, remote_calendar_id):
    """A calendar is being removed from this device: its events go with it, including changes still waiting to
    be pushed, since nothing could ever push them."""
    return db.execute(
        "DELETE FROM events WHERE account_id=? AND remote_calendar_id=?", (account_id, remote_calendar_id)
    ).rowcount


# Switching a calendar off pauses it: its events stay in the database but are hidden (see _LISTED in
# blueprints/events.py), nothing is pulled from or pushed to it, and changes to an event that is also on other
# calendars are queued for it. Switching it back on resumes where it left off, so events made here keep who they
# are for, their repeat and their other copies. Deleting them instead would lose all that, and the next pull
# would bring them back as plain, unlinked copies.

MISSING_MESSAGE = "This calendar is no longer in the account, so it can't be synced"


def _synced_elsewhere(db, row_id):
    """The email of another account the same calendar is already synced through, else None. A calendar shared
    with two connected accounts is listed under both, with the same provider id; syncing it through both would show
    every event twice."""
    row = db.execute(
        """SELECT a2.email FROM synced_calendars sc
             JOIN calendar_accounts a ON a.id = sc.account_id
             JOIN synced_calendars sc2 ON sc2.calendar_id = sc.calendar_id AND sc2.account_id <> sc.account_id
             JOIN calendar_accounts a2 ON a2.id = sc2.account_id AND a2.provider = a.provider
            WHERE sc.id = ? AND sc2.sync_enabled = 1 LIMIT 1""",
        (row_id,),
    ).fetchone()
    return row["email"] if row else None


def _switch(db, row_id, enabled):
    # Switched back on: the next pull fetches every event, since nothing was pulled while it was off. A calendar
    # that syncs is always listed, so switching one on also makes it chosen.
    db.execute("UPDATE synced_calendars SET sync_enabled=?, sync_cursor=CASE WHEN ? THEN NULL ELSE sync_cursor END, "
               "chosen=MAX(chosen, ?) WHERE id=?", (int(enabled), int(enabled), int(enabled), row_id))


def _set_enabled(row_id, enabled):
    """Switches a calendar on or off (None: the other way round). Returns the response."""
    db = get_db()
    try:
        with sync_lock():
            cal = db.execute("SELECT sync_enabled, remote_missing FROM synced_calendars WHERE id=?",
                             (row_id,)).fetchone()
            if not cal:
                return jsonify({"error": "Unknown calendar"}), 404
            enabled = (not cal["sync_enabled"]) if enabled is None else enabled
            if enabled and cal["remote_missing"]:
                return jsonify({"error": MISSING_MESSAGE}), 409
            if enabled and (other := _synced_elsewhere(db, row_id)):
                return jsonify({"error": f"This calendar is already synced through {other}. "
                                         "Switch it off there first."}), 409
            if bool(enabled) != bool(cal["sync_enabled"]):
                _switch(db, row_id, enabled)
            db.commit()
        return jsonify({"ok": True, "enabled": enabled})
    finally:
        db.close()


@calendar_bp.route("/api/synced-calendars/<int:row_id>/toggle", methods=["POST"])
def toggle_calendar(row_id):
    """Prefer /set: flipping whatever the server has goes wrong from a screen that is out of date."""
    return _set_enabled(row_id, None)


@calendar_bp.route("/api/synced-calendars/<int:row_id>/set", methods=["POST"])
def set_calendar_sync(row_id):
    data = json_object()
    return _set_enabled(row_id, bool(data.get("enabled", True)))


@calendar_bp.route("/api/synced-calendars/<int:row_id>", methods=["DELETE"])
def remove_missing_calendar(row_id):
    """Removes a calendar that is gone at the provider (remote_missing), with its events. One still there is
    switched off instead: it would only come back with the next check of the calendar list."""
    db = get_db()
    try:
        with sync_lock():
            cal = db.execute("SELECT * FROM synced_calendars WHERE id=?", (row_id,)).fetchone()
            if not cal:
                return jsonify({"ok": True})
            if not cal["remote_missing"]:
                return jsonify({"error": "Only a calendar that is no longer in the account can be removed. "
                                         "Switch it off instead."}), 409
            removed = _remove_imported_events(db, cal["account_id"], cal["calendar_id"])
            db.execute("DELETE FROM synced_calendars WHERE id=?", (row_id,))
            remove_notification(db, f"calendar-missing:{row_id}")
            db.commit()
        return jsonify({"ok": True, "removed": removed})
    finally:
        db.close()


@calendar_bp.route("/api/calendar-accounts/<int:account_id>", methods=["DELETE"])
def disconnect_account(account_id):
    db = get_db()
    account = db.execute(
        "SELECT provider, auth_type, refresh_token, credentials FROM calendar_accounts WHERE id=?", (account_id,)
    ).fetchone()

    revoked = False
    if account:
        provider = get_provider(account["provider"])
        try:
            if account["auth_type"] == "form":
                revoked = provider.revoke_access(json.loads(decrypt_token(account["credentials"])))
            else:
                revoked = provider.revoke_access(decrypt_token(account["refresh_token"]))
        except Exception:
            revoked = False  # local delete still proceeds below either way

    try:
        with sync_lock():  # a sync mid-way would otherwise write events for an account that is gone
            for key in account_notification_keys(db, account_id):
                remove_notification(db, key)
            db.execute("DELETE FROM calendar_accounts WHERE id=?", (account_id,))  # cascades
            db.commit()
    finally:
        db.close()
    return jsonify({"ok": True, "revoked": revoked})


# ---------------------------------------------------------------------------
# Sync events from every enabled calendar, across every account/provider
# ---------------------------------------------------------------------------
@calendar_bp.route("/api/calendar-accounts/<int:account_id>/sync-direction", methods=["POST"])
def set_sync_direction(account_id):
    """Body: {"direction": "pull" | "two_way"}. Switching to two_way on an account that was
    connected read-only returns needs_reconnect=true; send the user through /auth/<provider>/login."""
    direction = json_object().get("direction")
    if direction not in ("pull", "two_way"):
        return jsonify({"error": "direction must be 'pull' or 'two_way'"}), 400
    db = get_db()
    acc = db.execute("SELECT provider, scopes, sync_direction FROM calendar_accounts WHERE id=?", (account_id,)).fetchone()
    db.close()
    if not acc:
        return jsonify({"error": "Unknown account"}), 404
    provider = get_provider(acc["provider"])
    if direction == "two_way" and not provider.supports_write:
        return jsonify({"error": f"{acc['provider']} does not support two-way sync yet"}), 400

    was = acc["sync_direction"]
    if direction == "pull" and was == "two_way":
        # Send what is queued while pushing is still allowed. Whatever fails stays queued.
        run_sync(account_id=account_id, push_only=True, wait=True)

    db = get_db()
    db.execute("UPDATE calendar_accounts SET sync_direction=? WHERE id=?", (direction, account_id))
    if direction == "pull":
        # Nothing is pushed any more, so "changes couldn't be sent" no longer applies. What is still queued is
        # reported in the response (unsynced_changes) and goes out if two-way is switched back on.
        remove_notification(db, f"push-failing:{account_id}")
    db.commit()
    # Edits and deletes of events already at the provider that could not be pushed: they stay queued
    # and only go out if the account is switched back to two-way
    stranded = db.execute(
        "SELECT COUNT(*) FROM events WHERE account_id=? AND dirty=1 AND (deleted=1 OR remote_etag IS NOT NULL)",
        (account_id,),
    ).fetchone()[0]
    db.close()

    needs_reconnect = direction == "two_way" and provider.has_write_scope(acc["scopes"]) is False
    body = {"ok": True, "direction": direction, "needs_reconnect": needs_reconnect}
    if direction == "pull":
        body["unsynced_changes"] = stranded
    elif was != "two_way" and not needs_reconnect:
        # Events made while this account was pull-only were held back: send them now
        body["sync"] = run_sync(account_id=account_id, push_only=True, wait=True)
    return jsonify(body)


@calendar_bp.route("/api/calendar/sync", methods=["POST"])
def sync_all_events():
    """Manual trigger (the Sync button). Optional ?account_id=N syncs one account; ?provider=google one provider.
    Always a full pull: someone pressing Sync expects every change at the provider to come in, including the ones
    an incremental pull can't see (see sync_engine.FULL_PULL_EVERY)."""
    provider_key = request.args.get("provider")
    account_id = request.args.get("account_id", type=int)
    if provider_key and provider_key not in PROVIDERS:
        return jsonify({"imported": 0, "errors": [f"Unknown provider: {provider_key}"]}), 400
    if account_id is not None:
        db = get_db()
        found = db.execute("SELECT 1 FROM calendar_accounts WHERE id=?", (account_id,)).fetchone()
        db.close()
        if not found:
            return jsonify({"imported": 0, "errors": ["Unknown account"]}), 404
    return jsonify(run_sync(provider_key, account_id, full=True))

@calendar_bp.route("/api/calendar-accounts/<int:account_id>/calendars/select", methods=["POST"])
def select_calendars(account_id):
    """Wizard 'Finish': sync the chosen calendars of this account and switch the others off. Only the chosen ones
    are listed in Settings from then on (see list_accounts); events of the others, if any were imported, are kept
    hidden (paused). A calendar gone at the provider keeps its place, so it can still be removed in Settings."""
    keep = json_object().get("keep", [])
    if not isinstance(keep, list) or not all(isinstance(i, int) and not isinstance(i, bool) for i in keep):
        return jsonify({"error": "keep must be a list of calendar ids"}), 400
    keep_ids = set(keep)
    db = get_db()
    try:
        with sync_lock():
            rows = db.execute(
                "SELECT id, remote_missing, sync_enabled, chosen FROM synced_calendars WHERE account_id=?",
                (account_id,),
            ).fetchall()
            kept = duplicates = 0
            for row in rows:
                enabled = row["id"] in keep_ids and not row["remote_missing"]
                if enabled and _synced_elsewhere(db, row["id"]):
                    enabled = False  # already synced through another account
                    duplicates += 1
                if bool(enabled) != bool(row["sync_enabled"]):
                    _switch(db, row["id"], enabled)
                chosen = row["id"] in keep_ids or (row["remote_missing"] and row["chosen"])
                db.execute("UPDATE synced_calendars SET chosen=? WHERE id=?", (int(bool(chosen)), row["id"]))
                kept += enabled
            db.commit()
        # duplicates: chosen, but left off because another account already syncs them
        return jsonify({"ok": True, "kept": kept, "switched_off": len(rows) - kept, "duplicates": duplicates})
    finally:
        db.close()