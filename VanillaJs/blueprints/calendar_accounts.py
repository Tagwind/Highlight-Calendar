"""
Provider-agnostic routes for connecting calendar accounts (Google, Outlook, ...)
and syncing their events. Register with:

    from blueprints.calendar_accounts import calendar_bp
    app.register_blueprint(calendar_bp)

Security notes:
  - OAuth `state` is generated per login attempt, stored in the Flask session,
    and verified on callback to prevent CSRF (an attacker tricking a user into
    completing an OAuth flow the attacker initiated).
  - access_token / refresh_token are encrypted at rest via token_crypto before
    ever touching SQLite, and decrypted only in memory when needed for an API call.
"""

import json
import os
import secrets
import logging
from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode
from flask import Blueprint, abort, redirect, request, jsonify, session

from api_utils import json_object
from db import get_db
from mdns import server_port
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


def _redirect_uri(provider_key: str) -> str:
    base = (os.environ.get("OAUTH_REDIRECT_BASE") or DEFAULT_REDIRECT_BASE).rstrip("/")
    return f"{base}/auth/{provider_key}/callback"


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
    provider = _provider_or_404(provider_key, "oauth")

    state = secrets.token_urlsafe(32)
    session["oauth_state"] = state
    session["oauth_provider"] = provider_key
    # Wizard's sync-direction choice, captured before the redirect to Google so
    # it survives the full page navigation and can be applied in the callback.
    # None when absent, so reconnecting just to grant new permissions keeps the existing setting.
    direction = request.args.get("sync_direction")
    session["oauth_sync_direction"] = direction if direction in ("pull", "two_way") else None

    return redirect(provider.get_auth_url(_redirect_uri(provider_key), state))


def _back_to_wizard(message):
    """Ends a sign-in that didn't work: back to the app, where the connect wizard opens and shows `message`."""
    return redirect(f"/#{urlencode({'connect-wizard': 'error', 'message': message})}")


# What a provider sends back when the person doesn't finish signing in (OAuth 2.0's error codes)
OAUTH_ERRORS = {
    "access_denied": "The sign-in was cancelled, so nothing was connected.",
    "consent_required": "Access wasn't granted, so nothing was connected.",
}


@calendar_bp.route("/auth/<provider_key>/callback")
def callback(provider_key):
    provider = _provider_or_404(provider_key, "oauth")

    # --- CSRF check: state must match what we generated at /login, and must
    # belong to the same provider flow that was started. ---
    returned_state = request.args.get("state")
    expected_state = session.pop("oauth_state", None)
    expected_provider = session.pop("oauth_provider", None)
    sync_direction = session.pop("oauth_sync_direction", None)

    if request.args.get("error"):
        error = request.args["error"]
        logger.info("%s sign-in ended with %s", provider_key, error)
        return _back_to_wizard(OAUTH_ERRORS.get(error, f"{provider.label} didn't finish the sign-in ({error})."))
    if not returned_state or not expected_state or returned_state != expected_state:
        # Also what an old or reloaded sign-in page gives, so it's explained as that rather than as an attack
        logger.warning("%s sign-in returned an unknown state; refused", provider_key)
        return _back_to_wizard("That sign-in had expired or was started elsewhere. Please connect again.")
    if provider_key != expected_provider:
        return _back_to_wizard("That sign-in was for a different calendar service. Please connect again.")

    code = request.args.get("code")
    if not code:
        return _back_to_wizard(f"{provider.label} didn't send the sign-in back. Please connect again.")

    try:
        tokens = provider.exchange_code(code, _redirect_uri(provider_key))
    except ProviderError as exc:
        logger.warning("Connecting a %s account failed: %s", provider_key, exc)
        return _back_to_wizard(f"Connecting the account didn't work: {exc}")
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
                return _back_to_wizard(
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
            return _back_to_wizard(f"{tokens['email']} is connected, but its calendars couldn't be fetched yet. "
                                   "They'll appear in Settings > Calendars after the next sync.")
    finally:
        db.close()

    # Resume the connect wizard at its "pick calendars" step, with the new
    # account's id so the frontend knows which one to show checkboxes for.
    return redirect(f"/#connect-wizard=pick-calendars&account_id={account_id}")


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
    [{"key", "label", "icon", "auth_type": "oauth" | "form", "supports_write", "fields": [form fields]}]."""
    return jsonify(available_providers())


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