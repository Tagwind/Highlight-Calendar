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

import secrets
import logging
import requests
from datetime import datetime, timedelta, timezone
from flask import Blueprint, redirect, request, jsonify, session
import threading

from db import get_db
from calendar_providers import get_provider, PROVIDERS
from token_crypto import encrypt_token, decrypt_token

logger = logging.getLogger(__name__)
SYNC_LOOKBACK_DAYS = 90  # how far back to import past events
calendar_bp = Blueprint("calendar_accounts", __name__)


def _redirect_uri(provider_key: str) -> str:
    # Adjust to your real domain/port; one callback path per provider.
    return f"http://localhost:5000/auth/{provider_key}/callback"


# ---------------------------------------------------------------------------
# Connect an account (works for any registered provider)
# ---------------------------------------------------------------------------

@calendar_bp.route("/auth/<provider_key>/login")
def login(provider_key):
    provider = get_provider(provider_key)  # raises ValueError -> 500 if unknown; fine for now

    state = secrets.token_urlsafe(32)
    session["oauth_state"] = state
    session["oauth_provider"] = provider_key
    # Wizard's sync-direction choice, captured before the redirect to Google so
    # it survives the full page navigation and can be applied in the callback.
    session["oauth_sync_direction"] = request.args.get("sync_direction", "pull")

    return redirect(provider.get_auth_url(_redirect_uri(provider_key), state))


@calendar_bp.route("/auth/<provider_key>/callback")
def callback(provider_key):
    provider = get_provider(provider_key)

    # --- CSRF check: state must match what we generated at /login, and must
    # belong to the same provider flow that was started. ---
    returned_state = request.args.get("state")
    expected_state = session.pop("oauth_state", None)
    expected_provider = session.pop("oauth_provider", None)
    sync_direction = session.pop("oauth_sync_direction", "pull")

    if not returned_state or not expected_state or returned_state != expected_state:
        return "Invalid or missing OAuth state — possible CSRF attempt. Please try connecting again.", 400
    if provider_key != expected_provider:
        return "Provider mismatch on OAuth callback.", 400

    code = request.args.get("code")
    if not code:
        return "Missing authorization code", 400

    tokens = provider.exchange_code(code, _redirect_uri(provider_key))
    expiry = (datetime.now(timezone.utc) + timedelta(seconds=tokens["expires_in"])).isoformat()

    encrypted_access = encrypt_token(tokens["access_token"])

    db = get_db()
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
            "UPDATE calendar_accounts SET access_token=?, refresh_token=?, expiry=?, sync_direction=? WHERE id=?",
            (encrypted_access, refresh_token, expiry, sync_direction, existing["id"]),
        )
        account_id = existing["id"]
    else:
        if not tokens["refresh_token"]:
            return ("No refresh token returned — disconnect this app in the provider's "
                    "account settings and reconnect."), 400
        cur = db.execute(
            "INSERT INTO calendar_accounts (provider, email, access_token, refresh_token, expiry, sync_direction) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (provider_key, tokens["email"], encrypted_access,
             encrypt_token(tokens["refresh_token"]), expiry, sync_direction),
        )
        account_id = cur.lastrowid

    db.commit()
    _sync_calendar_list(db, provider, account_id, tokens["access_token"])  # plaintext token for this immediate call
    db.close()

    # Resume the connect wizard at its "pick calendars" step, with the new
    # account's id so the frontend knows which one to show checkboxes for.
    return redirect(f"/#connect-wizard=pick-calendars&account_id={account_id}")


def _sync_calendar_list(db, provider, account_id, access_token):
    for cal in provider.list_calendars(access_token):
        db.execute(
            """INSERT INTO synced_calendars (account_id, calendar_id, summary, color)
               VALUES (?, ?, ?, ?)
               ON CONFLICT(account_id, calendar_id)
               DO UPDATE SET summary=excluded.summary, color=excluded.color""",
            (account_id, cal["calendar_id"], cal["summary"], cal["color"]),
        )
    db.commit()


def _valid_access_token(db, provider, account_row):
    """Returns a decrypted, usable access token — refreshing (and re-encrypting
    the new one into the DB) if the stored one has expired."""
    expiry = datetime.fromisoformat(account_row["expiry"])
    if expiry > datetime.now(timezone.utc) + timedelta(seconds=60):
        return decrypt_token(account_row["access_token"])

    refresh_token = decrypt_token(account_row["refresh_token"])
    refreshed = provider.refresh_access_token(refresh_token)
    new_expiry = (datetime.now(timezone.utc) + timedelta(seconds=refreshed["expires_in"])).isoformat()
    db.execute(
        "UPDATE calendar_accounts SET access_token=?, expiry=? WHERE id=?",
        (encrypt_token(refreshed["access_token"]), new_expiry, account_row["id"]),
    )
    db.commit()
    return refreshed["access_token"]


# ---------------------------------------------------------------------------
# Settings UI endpoints
# ---------------------------------------------------------------------------

@calendar_bp.route("/api/calendar-accounts")
def list_accounts():
    db = get_db()
    accounts = db.execute("SELECT id, provider, email FROM calendar_accounts").fetchall()
    result = []
    for acc in accounts:
        cals = db.execute(
            "SELECT sc.id, sc.calendar_id, sc.summary, sc.color, sc.sync_enabled, pc.profile_id "
            "FROM synced_calendars sc LEFT JOIN profile_calendars pc ON pc.synced_calendar_id = sc.id "
            "WHERE sc.account_id=?",
            (acc["id"],),
        ).fetchall()
        result.append({**dict(acc), "calendars": [dict(c) for c in cals]})
    db.close()
    return jsonify(result)


@calendar_bp.route("/api/calendar-accounts/providers")
def list_providers():
    """So the frontend can render one 'Connect' button per available provider."""
    return jsonify(list(PROVIDERS.keys()))


def _remove_imported_events(db, account_id, remote_calendar_id):
    """Switching a calendar off also clears the copies already imported from it."""
    return db.execute(
        "DELETE FROM events WHERE account_id=? AND remote_calendar_id=?",
        (account_id, remote_calendar_id),
    ).rowcount


@calendar_bp.route("/api/synced-calendars/<int:row_id>/toggle", methods=["POST"])
def toggle_calendar(row_id):
    db = get_db()
    db.execute("UPDATE synced_calendars SET sync_enabled = 1 - sync_enabled WHERE id=?", (row_id,))
    cal = db.execute(
        "SELECT account_id, calendar_id, sync_enabled FROM synced_calendars WHERE id=?", (row_id,)
    ).fetchone()
    removed = 0
    if cal and not cal["sync_enabled"]:
        removed = _remove_imported_events(db, cal["account_id"], cal["calendar_id"])
    db.commit()
    db.close()
    return jsonify({"ok": True, "removed": removed})


@calendar_bp.route("/api/synced-calendars/<int:row_id>/set", methods=["POST"])
def set_calendar_sync(row_id):
    data = request.get_json(force=True)
    enabled = bool(data.get("enabled", True))
    db = get_db()
    db.execute("UPDATE synced_calendars SET sync_enabled=? WHERE id=?", (int(enabled), row_id))
    removed = 0
    if not enabled:
        cal = db.execute("SELECT account_id, calendar_id FROM synced_calendars WHERE id=?", (row_id,)).fetchone()
        if cal:
            removed = _remove_imported_events(db, cal["account_id"], cal["calendar_id"])
    db.commit()
    db.close()
    return jsonify({"ok": True, "enabled": enabled, "removed": removed})


@calendar_bp.route("/api/calendar-accounts/<int:account_id>", methods=["DELETE"])
def disconnect_account(account_id):
    db = get_db()
    account = db.execute(
        "SELECT provider, refresh_token FROM calendar_accounts WHERE id=?", (account_id,)
    ).fetchone()

    revoked = False
    if account:
        provider = get_provider(account["provider"])
        try:
            revoked = provider.revoke_access(decrypt_token(account["refresh_token"]))
        except Exception:
            revoked = False  # local delete still proceeds below either way

    db.execute("DELETE FROM calendar_accounts WHERE id=?", (account_id,))  # cascades
    db.commit()
    db.close()
    return jsonify({"ok": True, "revoked": revoked})


# ---------------------------------------------------------------------------
# Sync events from every enabled calendar, across every account/provider
# ---------------------------------------------------------------------------
_sync_lock = threading.Lock()
def _run_sync(provider_key=None, account_id=None):
    """
    Core sync logic, usable from a Flask route or from a background scheduler
    (i.e. no dependency on Flask's request context).
    Returns {"imported": int, "errors": [str, ...]}.
    """
    db = get_db()
    query = "SELECT * FROM calendar_accounts"
    conditions, args = [], []
    if provider_key:
        conditions.append("provider=?")
        args.append(provider_key)
    if account_id is not None:
        conditions.append("id=?")
        args.append(account_id)
    if conditions:
        query += " WHERE " + " AND ".join(conditions)
    accounts = db.execute(query, args).fetchall()

    imported, errors = 0, []
    # Look back 90 day rather than using the exact current instant — otherwise
    # any event that already ended earlier today (e.g. a 9am meeting synced
    # at 2pm) gets silently excluded by Google's timeMin filter.
    time_min = (datetime.now(timezone.utc) - timedelta(days=SYNC_LOOKBACK_DAYS)).isoformat()
    time_max = (datetime.now(timezone.utc) + timedelta(days=366)).isoformat()

    for account in accounts:
        provider = get_provider(account["provider"])
        try:
            access_token = _valid_access_token(db, provider, account)
        except RuntimeError as e:
            logger.warning("Sync: token refresh failed for %s: %s", account["email"], e)
            errors.append(str(e))
            continue

        calendars = db.execute(
            "SELECT * FROM synced_calendars WHERE account_id=? AND sync_enabled=1",
            (account["id"],),
        ).fetchall()

        for cal in calendars:
            try:
                events = provider.list_events(access_token, cal["calendar_id"], time_min, time_max)
            except Exception as e:
                logger.warning("Sync: fetching events failed for calendar %s: %s", cal["calendar_id"], e)
                errors.append(f"{cal['calendar_id']}: {e}")
                continue

            for ev in events:
                db.execute(
                    """INSERT INTO events
                    (title, start_time, end_time, all_day, source, account_id,
                        remote_calendar_id, remote_event_id, color)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(account_id, remote_calendar_id, remote_event_id)
                    DO UPDATE SET title=excluded.title, start_time=excluded.start_time,
                                    end_time=excluded.end_time, all_day=excluded.all_day""",
                    (ev["title"], ev["start"], ev["end"], int(ev.get("all_day", False)),
                    account["provider"], account["id"], cal["calendar_id"], ev["event_id"], cal["color"]),
                )
                imported += 1

    db.commit()
    db.close()

    logger.info("Sync complete: %d events imported, %d errors", imported, len(errors))
    return {"imported": imported, "errors": errors}

def run_sync(provider_key=None, account_id=None):
    if not _sync_lock.acquire(blocking=False):
        return {"imported": 0, "errors": ["A sync is already running"]}
    try:
        return _run_sync(provider_key, account_id)
    finally:
        _sync_lock.release()


@calendar_bp.route("/api/calendar/sync", methods=["POST"])
def sync_all_events():
    """Manual trigger. Optional ?account_id=N syncs one account; ?provider=google one provider."""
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
    return jsonify(run_sync(provider_key, account_id))

@calendar_bp.route("/api/calendar-accounts/<int:account_id>/calendars/select", methods=["POST"])
def select_calendars(account_id):
    """Wizard 'Finish': keep only the chosen calendars for this account.
    Unchosen ones are removed entirely, along with events already imported from them."""
    data = request.get_json(force=True)
    keep_ids = {int(i) for i in data.get("keep", [])}
    db = get_db()
    rows = db.execute(
        "SELECT id, calendar_id FROM synced_calendars WHERE account_id=?", (account_id,)
    ).fetchall()
    kept = removed = 0
    for row in rows:
        if row["id"] in keep_ids:
            db.execute("UPDATE synced_calendars SET sync_enabled=1 WHERE id=?", (row["id"],))
            kept += 1
        else:
            _remove_imported_events(db, account_id, row["calendar_id"])
            db.execute("DELETE FROM synced_calendars WHERE id=?", (row["id"],))
            removed += 1
    db.commit()
    db.close()
    return jsonify({"ok": True, "kept": kept, "removed": removed})