"""
Sync engine: pushes local changes to the provider, then pulls remote changes.

Per account, a run does:
  1. (two_way accounts only) PUSH every row with dirty=1: create, patch or delete.
  2. PULL each enabled calendar. Rows that still have dirty=1 are never overwritten,
     so a local edit that failed to push isn't lost to the next pull.

Conflict policy: the later change wins. If the remote copy changed since our last pull
(etag mismatch) we compare the provider's "updated" time with the time of our local edit
(updated_at, which a pending row only gets from a local edit or delete). If the remote change
is newer we keep it and discard the local edit, or restore the event if we were deleting it,
otherwise we re-send our version without If-Match (or go ahead with the delete).
Either way the conflict is reported. This compares whole events, not single fields, and
depends on this device's clock being roughly right.
Copies of one event on several calendars share a group_id. When one copy changes at its provider,
the new title/description/start/end are copied onto the other copies and queued for pushing,
so every calendar on the event ends up the same. If a sibling was also changed, the later change
wins. Only rows and the normalized event dict are used, so this works for any provider.
Only the fields we own (title, description, start, end) are overwritten remotely.
If an event was deleted remotely but edited locally, the edit recreates it.

Failures:
  * A whole account (sign-in, calendar list, every calendar's events) is recorded on calendar_accounts.status.
    A refused sign-in (AuthExpiredError) makes it 'needs_reconnect': the scheduled sync stops trying it and a
    notification asks for a reconnect. Anything else makes it 'error'; a notification follows only once it has
    lasted FAILING_NOTIFY_AFTER, so a short outage stays quiet. Both are cleared by the next sync that works.
  * A row that fails to push is retried with a growing wait (_push_due); once it has failed
    PUSH_NOTIFY_AFTER_ATTEMPTS times a notification says so.
  * A calendar that disappears from the provider is marked remote_missing and switched off (its events are kept,
    hidden), with a notification. Calendars new at the provider are added switched off.
"""

import json
import logging
import threading
import uuid
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone

from cryptography.fernet import InvalidToken

from changes import publish
from db import get_db
from calendar_providers import get_provider
from calendar_providers.base import (
    ConflictError, NotFoundError, AlreadyExistsError, PermissionDeniedError, ProviderError,
    AuthExpiredError, RateLimitError, UnauthorizedError, FullSyncRequiredError,
)
from blueprints.notifications import upsert_notification, remove_notification
from token_crypto import encrypt_token, decrypt_token

logger = logging.getLogger(__name__)

SYNC_LOOKBACK_DAYS = 90  # how far back to import past events
WRITABLE_ROLES = ("owner", "writer")
RECONNECT_MESSAGE = "Write access not granted: reconnect this account to allow editing"
RATE_LIMIT_MESSAGE = "The calendar service is limiting requests; this will be retried"

CALENDAR_LIST_EVERY = timedelta(hours=1)        # how often to look for calendars added or removed at the provider
# With a provider that lists changes (list_changes), most pulls fetch only what changed. Every event is still
# fetched this often, which catches anything incremental pulls can miss (events that move into the synced window
# as time passes, a provider that drops a change).
# Also how long a change only an incremental pull can't see takes to show up: Google doesn't move an event's
# `updated` time when only its reminders change, so those come in with a full pull (or the Sync button, which always
# does one)
FULL_PULL_EVERY = timedelta(hours=1)
# The longest reminder an event can have here (db.py _v7_event_reminders)
MAX_REMINDER_MINUTES = 40320
FAILING_NOTIFY_AFTER = timedelta(minutes=15)    # an account failing this long gets a notification
PUSH_NOTIFY_AFTER_ATTEMPTS = 5                  # failed pushes before a row is counted as stuck (about an hour)
MAX_PUSH_BACKOFF = timedelta(hours=6)
# The notification center opens Settings > Calendars for these (registered in the frontend's App)
SETTINGS_ACTION = "open-calendar-accounts"

# Reentrant, so a route holding it (sync_lock) can still run a sync itself
_sync_lock = threading.RLock()


class SyncBusy(Exception):
    """sync_lock() couldn't get the lock in time: a long sync is running."""


@contextmanager
def sync_lock(timeout=30):
    """Hold the sync lock while changing accounts or calendars, so a sync running at the same moment can't write
    events for a calendar that is being changed under it. Raises SyncBusy after `timeout` seconds."""
    if not _sync_lock.acquire(timeout=timeout):
        raise SyncBusy("A sync is running. Try again in a moment.")
    try:
        yield
    finally:
        _sync_lock.release()


def _now():
    return datetime.now(timezone.utc)


def _db_time(moment):
    """A time in the form SQLite's datetime('now') writes, which the other timestamps here use."""
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


def new_remote_event_id() -> str:
    """Client-chosen id for new events. Lowercase hex satisfies Google's id rules
    (a-v, 0-9, 5-1024 chars) and makes a retried create idempotent."""
    return uuid.uuid4().hex


# ---------------------------------------------------------------------------
# Accounts / calendars
# ---------------------------------------------------------------------------

def refresh_calendar_list(db, provider, account, access_token):
    """Brings the account's calendars in line with the provider's list. Calendars new there are added switched off,
    so nothing syncs until someone picks them (the connect wizard, or Settings). One that has gone is marked
    remote_missing and switched off; its events are kept, hidden. One that comes back is unmarked but stays off.
    Commits."""
    remote = provider.list_calendars(access_token)  # complete, or it raises
    seen = set()
    for cal in remote:
        if not (isinstance(cal, dict) and isinstance(cal.get("calendar_id"), str) and cal["calendar_id"]):
            # Without an id it can't be stored, and the list can't be trusted to say which calendars are gone
            raise ProviderError(f"{provider.key} returned a calendar without an id")
        seen.add(cal["calendar_id"])
        db.execute(
            """INSERT INTO synced_calendars (account_id, calendar_id, summary, color, access_role, sync_enabled)
               VALUES (?, ?, ?, ?, ?, 0)
               ON CONFLICT(account_id, calendar_id)
               DO UPDATE SET summary=excluded.summary, color=excluded.color,
                             access_role=excluded.access_role, remote_missing=0""",
            (account["id"], cal["calendar_id"], cal.get("summary"), cal.get("color"), cal.get("access_role")),
        )
    for cal in db.execute("SELECT * FROM synced_calendars WHERE account_id=?", (account["id"],)).fetchall():
        if cal["calendar_id"] in seen:
            remove_notification(db, f"calendar-missing:{cal['id']}")
        elif not cal["remote_missing"]:
            _calendar_missing(db, provider, account, cal)
    db.execute("UPDATE calendar_accounts SET calendars_checked_at=? WHERE id=?", (_db_time(_now()), account["id"]))
    db.commit()


def _calendar_missing(db, provider, account, cal):
    """The calendar is no longer in the account at the provider (deleted there, or no longer shared with it)."""
    db.execute("UPDATE synced_calendars SET remote_missing=1, sync_enabled=0 WHERE id=?", (cal["id"],))
    logger.info("Calendar %s of %s is gone at the provider", cal["calendar_id"], account["email"])
    if cal["sync_enabled"]:  # one nobody synced isn't worth a notification
        upsert_notification(
            db,
            f"{cal['summary'] or 'A calendar'} is no longer in {account['email']}",
            f"It was deleted or unshared in {provider.label or provider.key}. Its events are hidden here and changes "
            "to them can't be sent. Remove it in Settings > Calendars.",
            drop_off_minutes=0, action_type=SETTINGS_ACTION, key=f"calendar-missing:{cal['id']}",
        )


def _calendar_list_due(db, account):
    """The calendar list is fetched every CALENDAR_LIST_EVERY, and straight away while a synced calendar's access
    role is unknown (calendars imported before roles were tracked)."""
    checked = _parse_ts(account["calendars_checked_at"])
    if checked is None or _now() - checked >= CALENDAR_LIST_EVERY:
        return True
    return db.execute(
        "SELECT 1 FROM synced_calendars WHERE account_id=? AND sync_enabled=1 AND access_role IS NULL",
        (account["id"],),
    ).fetchone() is not None


def account_auth(db, provider, account_row):
    """What the provider's calls need for this account (`auth` in calendar_providers/base.py): an access token for
    an OAuth account (renewed when it has expired), the stored credentials for a form one."""
    if not provider.is_configured():
        raise ProviderError(f"{provider.label or provider.key} isn't set up on this server any more")
    if account_row["auth_type"] == "form":
        try:
            return json.loads(decrypt_token(account_row["credentials"]))
        except (InvalidToken, ValueError):
            raise AuthExpiredError("The saved sign-in can't be read (was TOKEN_ENCRYPTION_KEY changed?)")
    return valid_access_token(db, provider, account_row)


def valid_access_token(db, provider, account_row):
    """Returns a decrypted, usable access token — refreshing (and re-encrypting
    the new one into the DB) if the stored one has expired."""
    try:
        expiry = datetime.fromisoformat(account_row["expiry"])
        if expiry > _now() + timedelta(seconds=60):
            return decrypt_token(account_row["access_token"])
        refresh_token = decrypt_token(account_row["refresh_token"])
    except InvalidToken:
        raise AuthExpiredError("The saved sign-in can't be read (was TOKEN_ENCRYPTION_KEY changed?)")

    refreshed = provider.refresh_access_token(refresh_token)
    new_expiry = (_now() + timedelta(seconds=refreshed["expires_in"])).isoformat()
    db.execute(
        "UPDATE calendar_accounts SET access_token=?, expiry=? WHERE id=?",
        (encrypt_token(refreshed["access_token"]), new_expiry, account_row["id"]),
    )
    if refreshed.get("refresh_token"):  # providers that replace it on every refresh: the old one is now dead
        db.execute("UPDATE calendar_accounts SET refresh_token=? WHERE id=?",
                   (encrypt_token(refreshed["refresh_token"]), account_row["id"]))
    db.commit()
    return refreshed["access_token"]


# ---------------------------------------------------------------------------
# Account status
# ---------------------------------------------------------------------------

def account_notification_keys(db, account_id):
    """Every notification key the sync may have sent about this account and its calendars."""
    keys = [f"account-reconnect:{account_id}", f"account-failing:{account_id}", f"push-failing:{account_id}"]
    keys += [f"calendar-missing:{r[0]}"
             for r in db.execute("SELECT id FROM synced_calendars WHERE account_id=?", (account_id,))]
    return keys


def mark_account_ok(db, account_id, synced=True):
    """The account's sign-in works again (synced=True: a full sync just worked). Clears its failure and the
    notifications about it. Commits."""
    db.execute(
        "UPDATE calendar_accounts SET status='ok', last_error=NULL, failing_since=NULL"
        + (", last_sync_at=?" if synced else "") + " WHERE id=?",
        (_db_time(_now()), account_id) if synced else (account_id,),
    )
    remove_notification(db, f"account-reconnect:{account_id}")
    remove_notification(db, f"account-failing:{account_id}")
    db.commit()


def _account_needs_reconnect(db, provider, account, error):
    logger.warning("Sync: %s needs to be reconnected: %s", account["email"], error)
    db.execute("UPDATE calendar_accounts SET status='needs_reconnect', last_error=? WHERE id=?",
               (str(error), account["id"]))
    remove_notification(db, f"account-failing:{account['id']}")
    upsert_notification(
        db,
        f"Reconnect {account['email']}",
        f"{provider.label or provider.key} stopped accepting this account's sign-in, so its calendars aren't "
        "syncing. Open Settings > Calendars and reconnect it.",
        drop_off_minutes=0, action_type=SETTINGS_ACTION, key=f"account-reconnect:{account['id']}",
    )
    db.commit()


def _account_failed(db, provider, account, error):
    """A sync of the account failed for a reason that may pass (offline, the provider is down, rate limits)."""
    logger.warning("Sync: %s failed: %s", account["email"], error)
    since = account["failing_since"] or _db_time(_now())
    db.execute("UPDATE calendar_accounts SET status='error', last_error=?, failing_since=? WHERE id=?",
               (str(error), since, account["id"]))
    if _now() - _parse_ts(since) >= FAILING_NOTIFY_AFTER:
        upsert_notification(
            db,
            f"Can't sync {account['email']}",
            f"{provider.label or provider.key} has failed since {since} UTC: {error}. It keeps trying by itself.",
            drop_off_minutes=0, action_type=SETTINGS_ACTION, key=f"account-failing:{account['id']}",
        )
    db.commit()


def _report_stuck_pushes(db, provider, account):
    """A notification while any of the account's changes has failed to send PUSH_NOTIFY_AFTER_ATTEMPTS times."""
    stuck = db.execute(
        "SELECT COUNT(*) FROM events WHERE account_id=? AND dirty=1 AND sync_attempts>=?",
        (account["id"], PUSH_NOTIFY_AFTER_ATTEMPTS),
    ).fetchone()[0]
    key = f"push-failing:{account['id']}"
    if not stuck:
        remove_notification(db, key)
    else:
        changes = "1 change" if stuck == 1 else f"{stuck} changes"
        upsert_notification(
            db,
            f"{changes} couldn't be sent to {account['email']}",
            "They are kept here and retried less and less often. Open the event to see what went wrong.",
            drop_off_minutes=0, action_type=SETTINGS_ACTION, key=key,
        )
    db.commit()


def writable_calendar(db, account_id, remote_calendar_id, queue_ok=False, paused_ok=False):
    """(ok, reason) for whether events on this calendar may be created/edited/deleted
    and pushed to the provider.

    queue_ok=True is for a change that only gets queued on this device: a new event, or one that has
    never reached the provider. A pull-only account accepts those (they are held back until two-way
    sync is switched on), so the direction and write-scope checks are skipped for it.

    paused_ok=True is for a copy of an event on a calendar that is switched off. The copy is kept while the
    calendar is off, so a change to the event is made to it too and queued until the calendar is switched
    back on. A new copy can't be put on a calendar that is off."""
    row = db.execute(
        """SELECT a.provider, a.sync_direction, a.scopes, sc.access_role, sc.sync_enabled
           FROM synced_calendars sc JOIN calendar_accounts a ON a.id = sc.account_id
           WHERE sc.account_id=? AND sc.calendar_id=?""",
        (account_id, remote_calendar_id),
    ).fetchone()
    if not row or not (row["sync_enabled"] or paused_ok):
        return False, "Calendar is not synced"
    two_way = row["sync_direction"] == "two_way"
    if not two_way and not queue_ok:
        return False, "This account is pull-only, so its imported events are read-only"
    provider = get_provider(row["provider"])
    if not provider.supports_write:
        return False, f"{row['provider']} does not support editing yet"
    if two_way and provider.has_write_scope(row["scopes"]) is False:
        return False, RECONNECT_MESSAGE
    if row["access_role"] is not None and row["access_role"] not in WRITABLE_ROLES:
        return False, "This calendar is read-only"
    return True, None


def skip_occurrence(db, series_id, key):
    """An occurrence of a repeating event is gone: deleted here, or deleted at its provider. Remember it, so
    extending the series doesn't make it again. While a copy of it is still on another calendar it isn't gone, so
    nothing is remembered. A series with no events left is removed."""
    series = db.execute("SELECT skipped FROM event_series WHERE id=?", (series_id,)).fetchone()
    if not series:
        return
    still_there = db.execute(
        "SELECT 1 FROM events WHERE series_id=? AND occurrence=? AND deleted=0 LIMIT 1", (series_id, key)
    ).fetchone()
    skipped = json.loads(series["skipped"])
    if key and not still_there and key not in skipped:
        skipped.append(key)
        db.execute("UPDATE event_series SET skipped=? WHERE id=?", (json.dumps(skipped), series_id))
    if not db.execute("SELECT 1 FROM events WHERE series_id=? AND deleted=0 LIMIT 1", (series_id,)).fetchone():
        db.execute("DELETE FROM event_series WHERE id=?", (series_id,))


# ---------------------------------------------------------------------------
# Push: local -> provider
# ---------------------------------------------------------------------------

class _RemoteWon(Exception):
    """Raised by _push_upsert when the remote copy is newer than the local edit."""
    def __init__(self, remote):
        super().__init__("remote copy is newer")
        self.remote = remote


def _parse_ts(value):
    """Local times are SQLite 'YYYY-MM-DD HH:MM:SS' (UTC), the provider's are RFC 3339."""
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(str(value).strip().replace("Z", "+00:00").replace(" ", "T"))
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _remote_if_newer(provider, access_token, row):
    """The current remote copy if it was changed after our local edit, else None.
    Any doubt (can't fetch it, missing timestamps) counts as None, so the local edit wins."""
    try:
        remote = provider.get_event(access_token, row["remote_calendar_id"], row["remote_event_id"])
    except Exception as e:
        logger.info("Could not fetch event %s to compare edit times: %s", row["id"], e)
        return None
    if not remote or remote.get("cancelled"):
        return None
    if row["remote_etag"] and remote.get("etag") == row["remote_etag"]:
        return None  # unchanged since our last sync
    remote_ts, local_ts = _parse_ts(remote.get("updated")), _parse_ts(row["updated_at"])
    if remote_ts and local_ts and remote_ts > local_ts:
        return remote
    return None


def _apply_remote(db, row_id, remote):
    """Replace the local copy with the remote one and clear the pending change (a pending delete too)."""
    if "reminder_minutes" in remote:
        _take_reminder(db, row_id, remote["reminder_minutes"])
    db.execute(
        """UPDATE events SET title=?, description=?, start_time=?, end_time=?, all_day=?,
                  remote_etag=?, remote_updated=?, dirty=0, deleted=0, sync_error=NULL, sync_attempts=0,
                  last_attempt_at=NULL, updated_at=datetime('now') WHERE id=?""",
        (remote["title"], remote.get("description"), remote["start"], remote["end"],
         int(remote.get("all_day", False)), remote.get("etag"), remote.get("updated"), row_id),
    )


def _take_reminder(db, row_id, minutes):
    """The provider's reminder becomes the event's here. It then counts as this app's (reminder_pushed), so
    turning it off here takes it off at the provider too."""
    db.execute("UPDATE events SET reminder_minutes=?, reminder_pushed=? WHERE id=?",
               (minutes, int(minutes is not None), row_id))


def _when(value, all_day):
    """A start/end in a form that compares equal for the same moment, whatever offset it was written in."""
    if not value:
        return None
    if all_day or len(str(value)) == 10:
        return str(value)[:10]
    dt = _parse_ts(value)
    return dt.astimezone(timezone.utc).isoformat() if dt else str(value)


def _content_key(title, description, start, end, all_day):
    all_day = bool(all_day)
    return ((title or "").strip(), (description or "").strip(),
            _when(start, all_day), _when(end, all_day), all_day)


def _propagate_to_siblings(db, source_id, group_id, remote, shared):
    """One copy of a grouped event changed at its provider: copy its content onto the other copies
    and queue them for pushing. A sibling with its own pending change made after this one keeps it.
    Only copies that can be pushed (two-way accounts, writable calendars) or are still held back
    for two-way sync are touched. `shared` collects {"count", "accounts"} for the caller."""
    changed_at = _parse_ts(remote.get("updated")) or datetime.now(timezone.utc)
    stamp = changed_at.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
    key = _content_key(remote["title"], remote.get("description"), remote["start"], remote["end"],
                       remote.get("all_day"))
    reports = "reminder_minutes" in remote  # else each copy keeps its reminder
    siblings = db.execute(
        """SELECT e.id, e.account_id, e.dirty, e.updated_at, e.title, e.description, e.start_time,
                  e.end_time, e.all_day, e.reminder_minutes, a.sync_direction
           FROM events e
           JOIN calendar_accounts a ON a.id = e.account_id
           LEFT JOIN synced_calendars sc ON sc.id = e.synced_calendar_id
           WHERE e.group_id=? AND e.id!=? AND e.deleted=0
                 AND (a.sync_direction='two_way' OR (e.dirty=1 AND e.remote_etag IS NULL))
                 AND (sc.access_role IS NULL OR sc.access_role IN ('owner', 'writer'))""",
        (group_id, source_id),
    ).fetchall()
    for sib in siblings:
        if _content_key(sib["title"], sib["description"], sib["start_time"], sib["end_time"],
                        sib["all_day"]) == key and (not reports or sib["reminder_minutes"] == remote["reminder_minutes"]):
            continue
        pending_at = _parse_ts(sib["updated_at"]) if sib["dirty"] else None
        if pending_at and pending_at >= changed_at:
            continue  # it has its own, later change
        db.execute(
            """UPDATE events SET title=?, description=?, start_time=?, end_time=?, all_day=?,
                      dirty=1, sync_error=NULL, updated_at=? WHERE id=?""",
            (remote["title"], remote.get("description"), remote["start"], remote["end"],
             int(bool(remote.get("all_day"))), stamp, sib["id"]),
        )
        if reports:  # the push then sends it to the sibling's provider, as a reminder set here would be
            db.execute("UPDATE events SET reminder_minutes=? WHERE id=?", (remote["reminder_minutes"], sib["id"]))
        shared["count"] += 1
        if sib["sync_direction"] == "two_way":
            shared["accounts"].add(sib["account_id"])


def _payload(row):
    return {"title": row["title"], "description": row["description"],
            "start": row["start_time"], "end": row["end_time"], "all_day": bool(row["all_day"]),
            "reminder_minutes": row["reminder_minutes"],
            # The reminder was turned off here, and the provider still has one: take it off there too
            "clear_reminders": row["reminder_minutes"] is None and bool(row["reminder_pushed"])}


def _mark_synced(db, row_id, remote):
    db.execute(
        """UPDATE events SET remote_etag=?, remote_updated=?, dirty=0, sync_error=NULL, sync_attempts=0,
                  last_attempt_at=NULL, reminder_pushed=(reminder_minutes IS NOT NULL), updated_at=datetime('now')
            WHERE id=?""",
        (remote.get("etag"), remote.get("updated"), row_id),
    )


def _push_backoff(attempts):
    """How long to wait after `attempts` failed pushes in a row: 2, 4, 8 ... minutes, at most MAX_PUSH_BACKOFF."""
    return min(timedelta(minutes=2 ** min(attempts, 20)), MAX_PUSH_BACKOFF)


def _push_due(row, now):
    """Whether a row that is waiting to be pushed should be tried in this run. An edit made since its last failure
    is tried straight away: it may be what fixes it."""
    last = _parse_ts(row["last_attempt_at"])
    if not row["sync_attempts"] or last is None:
        return True
    edited = _parse_ts(row["updated_at"])
    # >=: both are kept to the second, so an edit in the same second as the failure still counts as newer (at
    # worst that is one extra try)
    if edited and edited >= last:
        return True
    return now >= last + _push_backoff(row["sync_attempts"])


def _push_failed(db, row_id, message):
    db.execute(
        "UPDATE events SET sync_error=?, sync_attempts=sync_attempts+1, last_attempt_at=? WHERE id=?",
        (message, _db_time(_now()), row_id),
    )


def push_pending(db, provider, access_token, account, shared=None):
    """Send every dirty row of `account` to the provider.
    Returns {"pushed": int, "conflicts": [...], "errors": [...]}."""
    result = {"pushed": 0, "conflicts": [], "errors": []}
    if shared is None:
        shared = {"count": 0, "accounts": set()}

    rows = db.execute(
        """SELECT e.* FROM events e
           JOIN synced_calendars sc ON sc.id = e.synced_calendar_id
           WHERE e.account_id=? AND e.dirty=1 AND sc.sync_enabled=1
                 AND sc.access_role IN ('owner', 'writer')
           ORDER BY e.id""",
        (account["id"],),
    ).fetchall()
    now = _now()
    rows = [r for r in rows if _push_due(r, now)]

    # Only complain about missing write access when there is something to push.
    if rows and provider.has_write_scope(account["scopes"]) is False:
        db.execute("UPDATE events SET sync_error=? WHERE account_id=? AND dirty=1",
                   (RECONNECT_MESSAGE, account["id"]))
        db.commit()
        result["errors"].append(f"{account['email']}: {RECONNECT_MESSAGE}")
        return result

    for row in rows:
        cal_id, remote_id = row["remote_calendar_id"], row["remote_event_id"]
        try:
            if row["deleted"]:
                newer = _remote_if_newer(provider, access_token, row)
                if newer is not None:  # edited at the provider after we deleted it here: bring it back
                    result["conflicts"].append({"event_id": row["id"], "title": row["title"], "resolved": "remote"})
                    _apply_remote(db, row["id"], newer)
                else:
                    provider.delete_event(access_token, cal_id, remote_id)
                    db.execute("DELETE FROM events WHERE id=?", (row["id"],))
                    result["pushed"] += 1
            else:
                try:
                    remote = _push_upsert(db, provider, access_token, row, result)
                    _mark_synced(db, row["id"], remote)
                    result["pushed"] += 1
                except _RemoteWon as won:  # edited later at the provider: keep that version
                    _apply_remote(db, row["id"], won.remote)
                    if row["group_id"]:
                        _propagate_to_siblings(db, row["id"], row["group_id"], won.remote, shared)
        except UnauthorizedError:
            raise  # the token, not this row: the account fails as a whole (see _sync_accounts)
        except RateLimitError:
            # Not this row's fault: stop for this run without counting it as a failed attempt
            db.execute("UPDATE events SET sync_error=? WHERE id=?", (RATE_LIMIT_MESSAGE, row["id"]))
            result["errors"].append(f"{account['email']}: {RATE_LIMIT_MESSAGE}")
            db.commit()
            break
        except PermissionDeniedError as e:
            # Every remaining row would fail the same way — stop and tell the user why.
            msg = RECONNECT_MESSAGE if "insufficient" in str(e).lower() else str(e)
            _push_failed(db, row["id"], msg)
            result["errors"].append(f"{account['email']}: {msg}")
            db.commit()
            break
        except Exception as e:  # leave dirty=1 so a later run retries, after a wait (_push_due)
            logger.warning("Push failed for event %s: %s", row["id"], e)
            _push_failed(db, row["id"], str(e))
            result["errors"].append(f"event {row['id']}: {e}")
        db.commit()  # per row, so one failure never undoes earlier successes
    return result


def _recreate(db, provider, access_token, row, payload):
    """The event was deleted at the provider but edited here, so the edit brings it back. It needs a new id:
    providers keep a deleted event's id reserved (Google answers a create with it with 409, every time).
    The new id is saved before the create, so if the create's answer is lost the next push retries it as a
    plain create (remote_etag is NULL) and can't make a second copy."""
    new_id = new_remote_event_id()
    db.execute("UPDATE events SET remote_event_id=?, remote_etag=NULL WHERE id=?", (new_id, row["id"]))
    db.commit()
    return provider.create_event(access_token, row["remote_calendar_id"], new_id, payload)


def _push_upsert(db, provider, access_token, row, result):
    cal_id, remote_id, payload = row["remote_calendar_id"], row["remote_event_id"], _payload(row)

    if row["remote_etag"] is None:
        # Never confirmed remotely: either brand new, or imported before etags were tracked.
        try:
            return provider.create_event(access_token, cal_id, remote_id, payload)
        except AlreadyExistsError:
            # A previous attempt succeeded, or it was imported before etags were tracked.
            try:
                remote = provider.update_event(access_token, cal_id, remote_id, payload, etag=None)
            except NotFoundError:  # the id belongs to an event deleted at the provider
                return _recreate(db, provider, access_token, row, payload)
            return _recreate(db, provider, access_token, row, payload) if remote.get("cancelled") else remote

    try:
        remote = provider.update_event(access_token, cal_id, remote_id, payload, etag=row["remote_etag"])
    except ConflictError:
        newer = _remote_if_newer(provider, access_token, row)
        if newer is not None:
            result["conflicts"].append({"event_id": row["id"], "title": row["title"], "resolved": "remote"})
            raise _RemoteWon(newer)
        result["conflicts"].append({"event_id": row["id"], "title": row["title"], "resolved": "local"})
        remote = provider.update_event(access_token, cal_id, remote_id, payload, etag=None)
    except NotFoundError:  # deleted remotely: the edit brings it back
        return _recreate(db, provider, access_token, row, payload)
    # Some providers still accept a change to a deleted event, which leaves it deleted
    return _recreate(db, provider, access_token, row, payload) if remote.get("cancelled") else remote


# ---------------------------------------------------------------------------
# Pull: provider -> local
# ---------------------------------------------------------------------------

def _checked_event(ev):
    """A provider's event in the normalized shape (see calendar_providers/base.py), or None if it isn't one: it is
    then skipped, rather than stored half-formed. A deleted one needs only its id."""
    if not isinstance(ev, dict) or not isinstance(ev.get("event_id"), str) or not ev["event_id"]:
        return None
    if ev.get("cancelled"):
        return {"event_id": ev["event_id"], "cancelled": True}
    all_day = bool(ev.get("all_day"))
    for key in ("start", "end"):
        value = ev.get(key)
        if not isinstance(value, str):
            return None
        if all_day:
            try:
                date.fromisoformat(value[:10])
            except ValueError:
                return None
        else:
            moment = _parse_ts(value)
            # A time without an offset would be read as UTC, which is wrong anywhere else: refuse it
            if moment is None or not (value.endswith("Z") or "+" in value[10:] or "-" in value[10:]):
                return None
    title = ev.get("title")
    description = ev.get("description")
    checked = {**ev, "title": title if isinstance(title, str) and title else "(no title)",
               "description": description if isinstance(description, str) else None,
               "all_day": all_day, "cancelled": False}
    if "reminder_minutes" in ev:  # one this app can't hold (the database refuses it) counts as none
        minutes = ev["reminder_minutes"]
        valid = isinstance(minutes, int) and not isinstance(minutes, bool) and 0 <= minutes <= MAX_REMINDER_MINUTES
        checked["reminder_minutes"] = minutes if valid else None
    return checked


def _full_pull_due(cal):
    if not cal["sync_cursor"]:
        return True
    last = _parse_ts(cal["full_pull_at"])
    return last is None or _now() - last >= FULL_PULL_EVERY


def _fetch_events(provider, access_token, cal, time_min, time_max, force_full=False):
    """(events, whether they are every event in the window, the cursor for next time). force_full lists every event
    even when an incremental pull would do."""
    if not provider.supports_changes:
        return provider.list_events(access_token, cal["calendar_id"], time_min, time_max), True, None
    full = force_full or _full_pull_due(cal)
    try:
        events, cursor = provider.list_changes(access_token, cal["calendar_id"], None if full else cal["sync_cursor"],
                                               time_min, time_max)
    except FullSyncRequiredError:
        full = True
        events, cursor = provider.list_changes(access_token, cal["calendar_id"], None, time_min, time_max)
    return events, full, cursor


def _remove_pulled(db, account, cal, remote_event_id):
    """An event deleted at the provider: remove its row, unless it has a change of its own waiting (the push then
    brings it back, as for any edit of an event deleted remotely). Returns how many rows went (0 or 1)."""
    row = db.execute(
        """SELECT id, series_id, occurrence FROM events
           WHERE account_id=? AND remote_calendar_id=? AND remote_event_id=? AND dirty=0""",
        (account["id"], cal["calendar_id"], remote_event_id),
    ).fetchone()
    if not row:
        return 0
    db.execute("DELETE FROM events WHERE id=?", (row["id"],))
    if row["series_id"]:
        # An occurrence of a repeating event made here was deleted at the provider. Without this, extending
        # the series would see it missing, make it again and push it straight back.
        skip_occurrence(db, row["series_id"], row["occurrence"])
    return 1


def _pull_calendar(db, provider, access_token, account, cal, time_min, time_max, shared=None, force_full=False):
    """Brings one calendar's events in. Returns (events received, rows removed)."""
    if shared is None:
        shared = {"count": 0, "accounts": set()}
    events, full, cursor = _fetch_events(provider, access_token, cal, time_min, time_max, force_full)

    seen, removed, invalid = set(), 0, 0
    for raw in events:
        ev = _checked_event(raw)
        if ev is None:
            invalid += 1
            continue
        if ev["cancelled"]:
            # A full list leaves out deleted events (they are found missing, below); a list of changes names them
            if not full:
                removed += _remove_pulled(db, account, cal, ev["event_id"])
            continue
        seen.add(ev["event_id"])
        before = db.execute(
            """SELECT id, group_id, dirty, deleted, title, description, start_time, end_time, all_day,
                      reminder_minutes
               FROM events WHERE account_id=? AND remote_calendar_id=? AND remote_event_id=?""",
            (account["id"], cal["calendar_id"], ev["event_id"]),
        ).fetchone()
        # WHERE events.dirty = 0: never clobber a local edit that hasn't been pushed yet.
        # remote_etag IS NOT: leave a row that hasn't changed alone, rather than rewriting every event every run
        # (the provider gives a new etag to every change). A different reminder also counts as a change, so events
        # pulled before reminders were read pick theirs up on the next full pull.
        # :reports is 0 when the provider doesn't report reminders: the one kept here is then left alone.
        reports = int("reminder_minutes" in ev)
        db.execute(
            """INSERT INTO events
                   (title, description, start_time, end_time, all_day, source, account_id,
                    remote_calendar_id, remote_event_id, color, remote_etag, remote_updated,
                    reminder_minutes, reminder_pushed)
               VALUES (:title, :description, :start, :end, :all_day, :source, :account_id,
                       :calendar_id, :event_id, :color, :etag, :updated,
                       :reminder, :reminder IS NOT NULL)
               ON CONFLICT(account_id, remote_calendar_id, remote_event_id)
               DO UPDATE SET title=excluded.title, description=excluded.description,
                             start_time=excluded.start_time, end_time=excluded.end_time,
                             all_day=excluded.all_day, remote_etag=excluded.remote_etag,
                             remote_updated=excluded.remote_updated,
                             reminder_minutes=CASE WHEN :reports THEN excluded.reminder_minutes
                                                   ELSE events.reminder_minutes END,
                             reminder_pushed=CASE WHEN :reports THEN excluded.reminder_pushed
                                                  ELSE events.reminder_pushed END,
                             updated_at=datetime('now')
               WHERE events.dirty = 0
                     AND (events.remote_etag IS NOT excluded.remote_etag
                          OR (:reports AND events.reminder_minutes IS NOT excluded.reminder_minutes))""",
            {"title": ev["title"], "description": ev["description"], "start": ev["start"], "end": ev["end"],
             "all_day": int(ev["all_day"]), "source": account["provider"], "account_id": account["id"],
             "calendar_id": cal["calendar_id"], "event_id": ev["event_id"], "color": cal["color"],
             "etag": ev.get("etag"), "updated": ev.get("updated"),
             "reminder": ev.get("reminder_minutes"), "reports": reports},
        )
        # A copy of a grouped event changed at the provider: share it with the other copies
        if before and before["group_id"] and not before["dirty"] and not before["deleted"]:
            was = _content_key(before["title"], before["description"], before["start_time"],
                               before["end_time"], before["all_day"])
            now = _content_key(ev["title"], ev["description"], ev["start"], ev["end"], ev["all_day"])
            reminder_changed = reports and before["reminder_minutes"] != ev["reminder_minutes"]
            if was != now or reminder_changed:
                _propagate_to_siblings(db, before["id"], before["group_id"], ev, shared)
    if invalid:
        logger.warning("Sync: skipped %s malformed event(s) from %s calendar %s",
                       invalid, provider.key, cal["calendar_id"])

    db.execute(
        "UPDATE synced_calendars SET sync_cursor=?, full_pull_at=COALESCE(?, full_pull_at) WHERE id=?",
        (cursor, _db_time(_now()) if full else None, cal["id"]),
    )
    if not full:
        return len(seen), removed
    if invalid:
        # An event that couldn't be read is missing from `seen`; removing what wasn't seen would delete it here
        return len(seen), removed

    # Events deleted remotely just stop appearing. Remove local copies that start well inside
    # the synced window (a day of margin at each edge) and weren't returned. Skip rows with
    # pending local changes, and rows touched in the last 2 minutes (just pushed).
    lo = (datetime.fromisoformat(time_min) + timedelta(days=1)).isoformat()
    hi = (datetime.fromisoformat(time_max) - timedelta(days=1)).isoformat()
    stale = db.execute(
        """SELECT id, remote_event_id, series_id, occurrence FROM events
           WHERE account_id=? AND remote_calendar_id=? AND remote_event_id IS NOT NULL
                 AND dirty=0 AND start_utc BETWEEN datetime(?) AND datetime(?)
                 AND datetime(updated_at) < datetime('now', '-2 minutes')""",
        (account["id"], cal["calendar_id"], lo, hi),
    ).fetchall()
    gone = [r for r in stale if r["remote_event_id"] not in seen]
    for r in gone:
        db.execute("DELETE FROM events WHERE id=?", (r["id"],))
        if r["series_id"]:
            skip_occurrence(db, r["series_id"], r["occurrence"])  # see _remove_pulled
    return len(seen), removed + len(gone)


# ---------------------------------------------------------------------------
# Entry points
# ---------------------------------------------------------------------------

def _run_sync(provider_key=None, account_id=None, push_only=False, full=False):
    """
    Core sync logic, usable from a Flask route or the scheduler (no request context).
    Returns {"imported", "pushed", "removed", "conflicts", "errors"}.
    """
    db = get_db()
    try:
        return _sync_accounts(db, provider_key, account_id, push_only, full)
    finally:
        db.close()


def _sync_accounts(db, provider_key, account_id, push_only, full=False):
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

    out = {"imported": 0, "pushed": 0, "removed": 0, "shared": 0, "conflicts": [], "errors": []}
    shared = {"count": 0, "accounts": set()}  # changes copied onto sibling copies during this run
    tokens = {}
    # Look back rather than using the exact current instant — otherwise an event that
    # already ended earlier today gets excluded by the provider's timeMin filter.
    time_min = (_now() - timedelta(days=SYNC_LOOKBACK_DAYS)).isoformat()
    time_max = (_now() + timedelta(days=366)).isoformat()
    # A sync someone asked for (Sync button, the connect wizard) as opposed to the scheduled one or a push after an edit
    requested = account_id is not None and not push_only

    for account in accounts:
        provider = get_provider(account["provider"])
        if account["status"] == "needs_reconnect" and not requested:
            # Its sign-in was refused; trying every 2 minutes changes nothing until it is reconnected
            out["errors"].append(f"{account['email']}: needs to be reconnected")
            continue
        try:
            _sync_account(db, provider, account, push_only, requested, time_min, time_max, out, shared, tokens,
                          full)
        except AuthExpiredError as e:
            db.rollback()
            _account_needs_reconnect(db, provider, account, e)
            out["errors"].append(f"{account['email']}: {e}")
            continue
        except Exception as e:  # anything else may pass: record it, notify if it lasts
            db.rollback()
            if isinstance(e, UnauthorizedError):
                # The access token was refused before it expired (revoked): get a new one next run, and if that
                # is refused too, the account needs reconnecting
                db.execute("UPDATE calendar_accounts SET expiry=? WHERE id=?",
                           (datetime(2000, 1, 1, tzinfo=timezone.utc).isoformat(), account["id"]))
            _account_failed(db, provider, account, e)
            out["errors"].append(f"{account['email']}: {e}")
            continue
        if push_only:
            if account["status"] == "needs_reconnect":
                mark_account_ok(db, account["id"], synced=False)  # its sign-in works after all
        else:
            mark_account_ok(db, account["id"])

    # Changes shared onto sibling copies are pushed now rather than waiting for the next run
    for account in accounts:
        if account["id"] not in shared["accounts"] or account["id"] not in tokens:
            continue
        provider = get_provider(account["provider"])
        try:
            pushed = push_pending(db, provider, tokens[account["id"]], account)
            out["pushed"] += pushed["pushed"]
            out["conflicts"] += pushed["conflicts"]
            out["errors"] += pushed["errors"]
        except Exception as e:
            db.rollback()
            logger.warning("Sync: pushing shared changes failed for %s: %s", account["email"], e)
            out["errors"].append(f"{account['email']}: {e}")
    out["shared"] = shared["count"]

    logger.info("Sync complete: %(imported)d pulled, %(pushed)d pushed, %(removed)d removed, "
                "%(n)d errors", {**out, "n": len(out["errors"])})
    return out


def _sync_account(db, provider, account, push_only, requested, time_min, time_max, out, shared, tokens,
                  full=False):
    """Pushes and pulls one account. Raises when the account as a whole fails: its sign-in, its calendar list, rate
    limits, or every calendar it syncs. A single calendar or event that fails is recorded on its row instead."""
    access_token = account_auth(db, provider, account)
    tokens[account["id"]] = access_token

    if not push_only and (requested or _calendar_list_due(db, account)):
        refresh_calendar_list(db, provider, account, access_token)

    if account["sync_direction"] == "two_way" and provider.supports_write:
        pushed = push_pending(db, provider, access_token, account, shared)
        out["pushed"] += pushed["pushed"]
        out["conflicts"] += pushed["conflicts"]
        out["errors"] += pushed["errors"]
        _report_stuck_pushes(db, provider, account)

    if push_only:
        return

    calendars = db.execute(
        "SELECT * FROM synced_calendars WHERE account_id=? AND sync_enabled=1", (account["id"],)
    ).fetchall()
    failed = 0
    for cal in calendars:
        try:
            n, removed = _pull_calendar(db, provider, access_token, account, cal, time_min, time_max, shared,
                                        force_full=full)
            out["imported"] += n
            out["removed"] += removed
            db.execute("UPDATE synced_calendars SET last_error=NULL WHERE id=? AND last_error IS NOT NULL",
                       (cal["id"],))
            db.commit()
        except NotFoundError:  # the calendar itself is gone at the provider
            db.rollback()
            _calendar_missing(db, provider, account, cal)
            db.commit()
        except (RateLimitError, UnauthorizedError):
            db.rollback()
            raise  # the rest of the account would be refused too
        except Exception as e:
            db.rollback()
            failed += 1
            logger.warning("Sync: fetching events failed for calendar %s: %s", cal["calendar_id"], e)
            db.execute("UPDATE synced_calendars SET last_error=? WHERE id=?", (str(e), cal["id"]))
            db.commit()
            out["errors"].append(f"{cal['summary'] or cal['calendar_id']}: {e}")
    if calendars and failed == len(calendars):
        raise ProviderError(f"None of its calendars could be fetched ({out['errors'][-1]})")


def run_sync(provider_key=None, account_id=None, push_only=False, wait=False, full=False):
    """Serialised by a lock so the scheduler and a manual/edit-triggered sync never overlap
    (an overlap could push the same new event twice). `wait=True` blocks up to 20s for the lock.
    Accounts that need reconnecting are skipped, unless this sync is for that account (account_id, not push_only).
    `full=True` (the Sync button) lists every event of every calendar instead of only the ones changed since the
    last pull, so changes an incremental pull misses (a reminder changed at Google) come in too."""
    if not _sync_lock.acquire(blocking=wait, timeout=20 if wait else -1):
        return {"imported": 0, "pushed": 0, "removed": 0, "conflicts": [],
                "errors": ["A sync is already running"], "busy": True}
    try:
        result = _run_sync(provider_key, account_id, push_only, full)
    finally:
        _sync_lock.release()
    _announce(result)
    return result


def _announce(result):
    """Tells open screens what the sync changed (changes.py). Every run can change an account's status, last-synced
    time and notifications; events only when something came in, went out or clashed."""
    topics = ["calendar_accounts", "notifications"]
    if result.get("imported") or result.get("removed") or result.get("pushed") or result.get("conflicts"):
        topics.append("events")
    publish(*topics)
