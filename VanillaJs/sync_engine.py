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
"""

import json
import logging
import threading
import uuid
from datetime import datetime, timedelta, timezone

from db import get_db
from calendar_providers import get_provider
from calendar_providers.base import (
    ConflictError, NotFoundError, AlreadyExistsError, PermissionDeniedError, ProviderError,
)
from token_crypto import encrypt_token, decrypt_token

logger = logging.getLogger(__name__)

SYNC_LOOKBACK_DAYS = 90  # how far back to import past events
WRITABLE_ROLES = ("owner", "writer")
RECONNECT_MESSAGE = "Write access not granted: reconnect this account to allow editing"

_sync_lock = threading.Lock()


def new_remote_event_id() -> str:
    """Client-chosen id for new events. Lowercase hex satisfies Google's id rules
    (a-v, 0-9, 5-1024 chars) and makes a retried create idempotent."""
    return uuid.uuid4().hex


# ---------------------------------------------------------------------------
# Accounts / calendars
# ---------------------------------------------------------------------------

def sync_calendar_list(db, provider, account_id, access_token):
    for cal in provider.list_calendars(access_token):
        db.execute(
            """INSERT INTO synced_calendars (account_id, calendar_id, summary, color, access_role)
               VALUES (?, ?, ?, ?, ?)
               ON CONFLICT(account_id, calendar_id)
               DO UPDATE SET summary=excluded.summary, color=excluded.color,
                             access_role=excluded.access_role""",
            (account_id, cal["calendar_id"], cal["summary"], cal["color"], cal.get("access_role")),
        )
    db.commit()


def _refresh_roles(db, provider, account_id, access_token):
    """Fill in access_role for calendars imported before roles were tracked. Only updates
    existing rows, so calendars the user removed in the wizard don't come back."""
    for cal in provider.list_calendars(access_token):
        db.execute(
            "UPDATE synced_calendars SET access_role=? WHERE account_id=? AND calendar_id=?",
            (cal.get("access_role"), account_id, cal["calendar_id"]),
        )
    db.commit()


def valid_access_token(db, provider, account_row):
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
    db.execute(
        """UPDATE events SET title=?, description=?, start_time=?, end_time=?, all_day=?,
                  remote_etag=?, remote_updated=?, dirty=0, deleted=0, sync_error=NULL,
                  updated_at=datetime('now') WHERE id=?""",
        (remote["title"], remote.get("description"), remote["start"], remote["end"],
         int(remote.get("all_day", False)), remote.get("etag"), remote.get("updated"), row_id),
    )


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
    siblings = db.execute(
        """SELECT e.id, e.account_id, e.dirty, e.updated_at, e.title, e.description, e.start_time,
                  e.end_time, e.all_day, a.sync_direction
           FROM events e
           JOIN calendar_accounts a ON a.id = e.account_id
           LEFT JOIN synced_calendars sc ON sc.account_id = e.account_id AND sc.calendar_id = e.remote_calendar_id
           WHERE e.group_id=? AND e.id!=? AND e.deleted=0
                 AND (a.sync_direction='two_way' OR (e.dirty=1 AND e.remote_etag IS NULL))
                 AND (sc.access_role IS NULL OR sc.access_role IN ('owner', 'writer'))""",
        (group_id, source_id),
    ).fetchall()
    for sib in siblings:
        if _content_key(sib["title"], sib["description"], sib["start_time"], sib["end_time"],
                        sib["all_day"]) == key:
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
        shared["count"] += 1
        if sib["sync_direction"] == "two_way":
            shared["accounts"].add(sib["account_id"])


def _payload(row):
    return {"title": row["title"], "description": row["description"],
            "start": row["start_time"], "end": row["end_time"], "all_day": bool(row["all_day"])}


def _mark_synced(db, row_id, remote):
    db.execute(
        """UPDATE events SET remote_etag=?, remote_updated=?, dirty=0, sync_error=NULL,
                  updated_at=datetime('now') WHERE id=?""",
        (remote.get("etag"), remote.get("updated"), row_id),
    )


def push_pending(db, provider, access_token, account, shared=None):
    """Send every dirty row of `account` to the provider.
    Returns {"pushed": int, "conflicts": [...], "errors": [...]}."""
    result = {"pushed": 0, "conflicts": [], "errors": []}
    if shared is None:
        shared = {"count": 0, "accounts": set()}

    rows = db.execute(
        """SELECT e.* FROM events e
           JOIN synced_calendars sc ON sc.account_id = e.account_id AND sc.calendar_id = e.remote_calendar_id
           WHERE e.account_id=? AND e.dirty=1 AND sc.sync_enabled=1
                 AND sc.access_role IN ('owner', 'writer')
           ORDER BY e.id""",
        (account["id"],),
    ).fetchall()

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
        except PermissionDeniedError as e:
            # Every remaining row would fail the same way — stop and tell the user why.
            msg = RECONNECT_MESSAGE if "insufficient" in str(e).lower() else str(e)
            db.execute("UPDATE events SET sync_error=? WHERE id=?", (msg, row["id"]))
            result["errors"].append(f"{account['email']}: {msg}")
            db.commit()
            break
        except Exception as e:  # leave dirty=1 so the next run retries
            logger.warning("Push failed for event %s: %s", row["id"], e)
            db.execute("UPDATE events SET sync_error=? WHERE id=?", (str(e), row["id"]))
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

def _pull_calendar(db, provider, access_token, account, cal, time_min, time_max, shared=None):
    if shared is None:
        shared = {"count": 0, "accounts": set()}
    events = provider.list_events(access_token, cal["calendar_id"], time_min, time_max)

    seen = set()
    for ev in events:
        if ev.get("cancelled"):
            continue
        seen.add(ev["event_id"])
        before = db.execute(
            """SELECT id, group_id, dirty, deleted, title, description, start_time, end_time, all_day
               FROM events WHERE account_id=? AND remote_calendar_id=? AND remote_event_id=?""",
            (account["id"], cal["calendar_id"], ev["event_id"]),
        ).fetchone()
        # WHERE events.dirty = 0: never clobber a local edit that hasn't been pushed yet.
        db.execute(
            """INSERT INTO events
                   (title, description, start_time, end_time, all_day, source, account_id,
                    remote_calendar_id, remote_event_id, color, remote_etag, remote_updated)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(account_id, remote_calendar_id, remote_event_id)
               DO UPDATE SET title=excluded.title, description=excluded.description,
                             start_time=excluded.start_time, end_time=excluded.end_time,
                             all_day=excluded.all_day, remote_etag=excluded.remote_etag,
                             remote_updated=excluded.remote_updated, updated_at=datetime('now')
               WHERE events.dirty = 0""",
            (ev["title"], ev.get("description"), ev["start"], ev["end"], int(ev.get("all_day", False)),
             account["provider"], account["id"], cal["calendar_id"], ev["event_id"], cal["color"],
             ev.get("etag"), ev.get("updated")),
        )
        # A copy of a grouped event changed at the provider: share it with the other copies
        if before and before["group_id"] and not before["dirty"] and not before["deleted"]:
            was = _content_key(before["title"], before["description"], before["start_time"],
                               before["end_time"], before["all_day"])
            now = _content_key(ev["title"], ev.get("description"), ev["start"], ev["end"], ev.get("all_day"))
            if was != now:
                _propagate_to_siblings(db, before["id"], before["group_id"], ev, shared)

    # Events deleted remotely just stop appearing. Remove local copies that start well inside
    # the synced window (a day of margin at each edge) and weren't returned. Skip rows with
    # pending local changes, and rows touched in the last 2 minutes (just pushed).
    lo = (datetime.fromisoformat(time_min) + timedelta(days=1)).isoformat()
    hi = (datetime.fromisoformat(time_max) - timedelta(days=1)).isoformat()
    stale = db.execute(
        """SELECT id, remote_event_id, series_id, occurrence FROM events
           WHERE account_id=? AND remote_calendar_id=? AND remote_event_id IS NOT NULL
                 AND dirty=0 AND datetime(start_time) BETWEEN datetime(?) AND datetime(?)
                 AND datetime(updated_at) < datetime('now', '-2 minutes')""",
        (account["id"], cal["calendar_id"], lo, hi),
    ).fetchall()
    gone = [r for r in stale if r["remote_event_id"] not in seen]
    for r in gone:
        db.execute("DELETE FROM events WHERE id=?", (r["id"],))
        if r["series_id"]:
            # An occurrence of a repeating event made here was deleted at the provider. Without this, extending
            # the series would see it missing, make it again and push it straight back.
            skip_occurrence(db, r["series_id"], r["occurrence"])
    return len(seen), len(gone)


# ---------------------------------------------------------------------------
# Entry points
# ---------------------------------------------------------------------------

def _run_sync(provider_key=None, account_id=None, push_only=False):
    """
    Core sync logic, usable from a Flask route or the scheduler (no request context).
    Returns {"imported", "pushed", "removed", "conflicts", "errors"}.
    """
    db = get_db()
    try:
        return _sync_accounts(db, provider_key, account_id, push_only)
    finally:
        db.close()


def _sync_accounts(db, provider_key, account_id, push_only):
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
    time_min = (datetime.now(timezone.utc) - timedelta(days=SYNC_LOOKBACK_DAYS)).isoformat()
    time_max = (datetime.now(timezone.utc) + timedelta(days=366)).isoformat()

    for account in accounts:
        provider = get_provider(account["provider"])
        try:
            access_token = valid_access_token(db, provider, account)
        except Exception as e:  # refused, timed out, offline, unreadable answer: skip this account only
            logger.warning("Sync: token refresh failed for %s: %s", account["email"], e)
            out["errors"].append(str(e))
            continue
        tokens[account["id"]] = access_token

        if account["sync_direction"] == "two_way" and provider.supports_write:
            try:
                unknown_role = db.execute(
                    "SELECT 1 FROM synced_calendars WHERE account_id=? AND sync_enabled=1 "
                    "AND access_role IS NULL", (account["id"],)).fetchone()
                if unknown_role:
                    _refresh_roles(db, provider, account["id"], access_token)
                pushed = push_pending(db, provider, access_token, account, shared)
                out["pushed"] += pushed["pushed"]
                out["conflicts"] += pushed["conflicts"]
                out["errors"] += pushed["errors"]
            except Exception as e:
                logger.warning("Sync: push failed for %s: %s", account["email"], e)
                out["errors"].append(f"{account['email']}: {e}")

        if push_only:
            continue

        calendars = db.execute(
            "SELECT * FROM synced_calendars WHERE account_id=? AND sync_enabled=1", (account["id"],)
        ).fetchall()
        for cal in calendars:
            try:
                n, removed = _pull_calendar(db, provider, access_token, account, cal, time_min, time_max, shared)
                out["imported"] += n
                out["removed"] += removed
                db.commit()
            except Exception as e:
                db.rollback()
                logger.warning("Sync: fetching events failed for calendar %s: %s", cal["calendar_id"], e)
                out["errors"].append(f"{cal['calendar_id']}: {e}")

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
            logger.warning("Sync: pushing shared changes failed for %s: %s", account["email"], e)
            out["errors"].append(f"{account['email']}: {e}")
    out["shared"] = shared["count"]

    logger.info("Sync complete: %(imported)d pulled, %(pushed)d pushed, %(removed)d removed, "
                "%(n)d errors", {**out, "n": len(out["errors"])})
    return out


def run_sync(provider_key=None, account_id=None, push_only=False, wait=False):
    """Serialised by a lock so the scheduler and a manual/edit-triggered sync never overlap
    (an overlap could push the same new event twice). `wait=True` blocks up to 20s for the lock."""
    if not _sync_lock.acquire(blocking=wait, timeout=20 if wait else -1):
        return {"imported": 0, "pushed": 0, "removed": 0, "conflicts": [],
                "errors": ["A sync is already running"], "busy": True}
    try:
        return _run_sync(provider_key, account_id, push_only)
    finally:
        _sync_lock.release()
