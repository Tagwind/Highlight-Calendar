import os
from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode

import requests

from .base import (
    CalendarProvider, ProviderError, ConflictError, NotFoundError, AlreadyExistsError, PermissionDeniedError,
    AuthExpiredError, UnauthorizedError, RateLimitError, FullSyncRequiredError,
)


# app_settings keys: the Google Cloud OAuth client, saved by the Google setup wizard (blueprints/google_setup.py)
CLIENT_ID_KEY = "google_client_id"
CLIENT_SECRET_KEY = "google_client_secret"  # encrypted with token_crypto, like the sign-ins


def client_settings():
    """(client id, client secret, source) of the Google Cloud OAuth client this server uses: what the setup wizard
    saved (source 'settings'), else GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET in .env ('env'), else ('', '', None).
    Read each time, so a change needs no restart."""
    from db import get_db
    db = get_db()
    try:
        rows = db.execute("SELECT key, value FROM app_settings WHERE key IN (?, ?)",
                          (CLIENT_ID_KEY, CLIENT_SECRET_KEY)).fetchall()
    finally:
        db.close()
    saved = {row["key"]: row["value"] for row in rows if row["value"]}
    if saved.get(CLIENT_ID_KEY) and saved.get(CLIENT_SECRET_KEY):
        from cryptography.fernet import InvalidToken
        from token_crypto import decrypt_token
        try:
            return saved[CLIENT_ID_KEY], decrypt_token(saved[CLIENT_SECRET_KEY]), "settings"
        except InvalidToken:
            pass  # TOKEN_ENCRYPTION_KEY changed: set up again, or .env's is used
    client_id = (os.environ.get("GOOGLE_CLIENT_ID") or "").strip()
    secret = (os.environ.get("GOOGLE_CLIENT_SECRET") or "").strip()
    if client_id and secret:
        return client_id, secret, "env"
    return "", "", None


def _client():
    """(client id, client secret), read when needed so the app still starts without them (Google is then offered
    as something to set up, in Settings > Calendars)."""
    client_id, secret, _ = client_settings()
    if not (client_id and secret):
        raise ProviderError("Google Calendar isn't set up on this calendar yet: set it up in Settings > Calendars")
    return client_id, secret


AUTH_BASE = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"


def redirect_registered(client_id, redirect_uri):
    """Whether the Google client lists redirect_uri: True/False, or None when Google can't be reached. Asked of
    Google's sign-in page, which sends a registered address on to signing in and any other to its error page
    (redirect_uri_mismatch). Only the client ID is sent, which isn't secret. (The token endpoint can't tell: it
    refuses a made-up code before it looks at the redirect address.)"""
    try:
        response = requests.get(AUTH_BASE, params={"client_id": client_id, "redirect_uri": redirect_uri,
                                                   "response_type": "code", "scope": "openid email"},
                                allow_redirects=False, timeout=(10, 20))
    except requests.RequestException:
        return None
    if response.status_code not in (301, 302, 303, 307):
        return None
    return "/signin/oauth/error" not in response.headers.get("location", "")


# calendar.readonly is still needed for calendarList; calendar.events adds create/edit/delete.
SCOPE = ("https://www.googleapis.com/auth/calendar.readonly "
         "https://www.googleapis.com/auth/calendar.events openid email")
WRITE_SCOPES = {
    "https://www.googleapis.com/auth/calendar",
    "https://www.googleapis.com/auth/calendar.events",
}
API = "https://www.googleapis.com/calendar/v3"
# (connect, read) seconds for every call. Without one, a connection that stalls (flaky WiFi on the Pi) never
# returns, and the sync holding the sync lock would block every later sync and every event save.
TIMEOUT = (10, 30)


def _events_url(calendar_id: str, event_id: str | None = None) -> str:
    url = f"{API}/calendars/{requests.utils.quote(calendar_id, safe='')}/events"
    return f"{url}/{requests.utils.quote(event_id, safe='')}" if event_id else url


# Google answers 403 for these, but they mean "slow down", not "not allowed"
RATE_LIMIT_REASONS = {"rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded", "dailyLimitExceeded"}
# 410 for these means the updatedMin of an incremental pull is too old, not that the calendar is gone
FULL_SYNC_REASONS = {"updatedMinTooLongAgo", "fullSyncRequired"}
# An incremental pull asks for changes since its cursor minus this, so a change saved at Google just as the last
# pull ran, or a clock here that is a little off, isn't missed. Changes seen twice are skipped by their etag.
CHANGES_OVERLAP = timedelta(minutes=5)


def _raise_for(resp):
    """Map Google error responses onto the provider-agnostic exceptions."""
    if resp.status_code < 400:
        return
    try:
        body = resp.json()
    except ValueError:
        body = None
    error = body.get("error") if isinstance(body, dict) else None
    error = error if isinstance(error, dict) else {}
    message = error.get("message") or f"HTTP {resp.status_code}"
    reasons = {e.get("reason") for e in error.get("errors", []) if isinstance(e, dict)}
    if resp.status_code == 429 or (resp.status_code == 403 and reasons & RATE_LIMIT_REASONS):
        retry_after = resp.headers.get("Retry-After")
        raise RateLimitError(message, int(retry_after) if retry_after and retry_after.isdigit() else None)
    if resp.status_code == 410 and reasons & FULL_SYNC_REASONS:
        raise FullSyncRequiredError(message)
    exc = {412: ConflictError, 404: NotFoundError, 410: NotFoundError, 409: AlreadyExistsError,
           403: PermissionDeniedError, 401: UnauthorizedError}.get(resp.status_code, ProviderError)
    raise exc(message)


def _earliest_popup(reminders) -> int | None:
    """The popup reminder that goes off first (this app keeps one per event). Email ones don't count."""
    popups = [r.get("minutes") for r in reminders or []
              if isinstance(r, dict) and r.get("method") == "popup" and isinstance(r.get("minutes"), int)]
    return max(popups) if popups else None


_UNKNOWN = object()


def _reminder_of(ev: dict, default_reminders):
    """The event's reminder, in minutes: its own, or for one that follows its calendar's defaults (as events made
    in Google do unless their reminder is changed), the calendar's default. _UNKNOWN when it follows the defaults
    but they weren't given (a single event fetched on its own). An all-day event on the defaults has none here:
    Google keeps separate defaults for all-day events ("the day before at 5pm") and its API doesn't give them;
    defaultReminders are the timed events' ones."""
    reminders = ev.get("reminders") or {}
    if reminders.get("useDefault", True):
        if "date" in (ev.get("start") or {}):
            return None
        return _UNKNOWN if default_reminders is None else _earliest_popup(default_reminders)
    return _earliest_popup(reminders.get("overrides"))


def _normalize(ev: dict, default_reminders=None) -> dict:
    """`default_reminders`: the calendar's, as an event list gives them. Without them an event on the defaults
    reports no reminder_minutes at all, so the one kept here is left as it is."""
    start, end = ev.get("start", {}), ev.get("end", {})
    normalized = {
        "event_id": ev["id"],
        "title": ev.get("summary", "(no title)"),
        "description": ev.get("description"),
        "start": start.get("dateTime") or start.get("date"),
        "end": end.get("dateTime") or end.get("date"),
        "all_day": "dateTime" not in start,
        "etag": ev.get("etag"),
        "updated": ev.get("updated"),
        "cancelled": ev.get("status") == "cancelled",
    }
    reminder = _reminder_of(ev, default_reminders)
    if reminder is not _UNKNOWN:
        normalized["reminder_minutes"] = reminder
    return normalized


def _to_google_body(event: dict) -> dict:
    """Local event -> Google body. All-day events use `date` with an exclusive end,
    the same convention they're stored in locally (it came from Google)."""
    if event.get("all_day"):
        start, end = {"date": event["start"][:10]}, {"date": event["end"][:10]}
    else:
        start, end = {"dateTime": event["start"]}, {"dateTime": event["end"]}
    body = {"summary": event["title"], "description": event.get("description") or "", "start": start, "end": end}
    # Only when the event has had a reminder here: otherwise Google's are left as they are (a new event then gets
    # its calendar's default reminder, which the next pull brings in)
    if event.get("reminder_minutes") is not None:
        body["reminders"] = {"useDefault": False,
                             "overrides": [{"method": "popup", "minutes": int(event["reminder_minutes"])}]}
    elif event.get("clear_reminders"):
        body["reminders"] = {"useDefault": False, "overrides": []}
    return body


class GoogleCalendarProvider(CalendarProvider):
    key = "google"
    label = "Google Calendar"
    icon = "google"
    auth_type = "oauth"

    def is_configured(self) -> bool:
        return client_settings()[2] is not None

    def get_auth_url(self, redirect_uri: str, state: str) -> str:
        client_id, _ = _client()
        params = {
            "client_id": client_id,
            "redirect_uri": redirect_uri,
            "response_type": "code",
            "scope": SCOPE,
            "access_type": "offline",
            "prompt": "consent select_account",  # always show the account chooser, and ensure a refresh_token on repeat connects
            "include_granted_scopes": "true",
            "state": state,
        }
        return f"{AUTH_BASE}?{urlencode(params)}"

    def redirect_registered(self, redirect_uri: str) -> bool | None:
        client_id, _, _ = client_settings()
        return redirect_registered(client_id, redirect_uri) if client_id else False

    def exchange_code(self, code: str, redirect_uri: str) -> dict:
        client_id, secret = _client()
        token_resp = requests.post(TOKEN_URL, data={
            "client_id": client_id,
            "client_secret": secret,
            "code": code,
            "grant_type": "authorization_code",
            "redirect_uri": redirect_uri,
        }, timeout=TIMEOUT)
        try:
            resp = token_resp.json()
        except ValueError:
            resp = {}
        if "access_token" not in resp:
            raise ProviderError(f"Google didn't accept the sign-in: "
                                f"{resp.get('error_description') or resp.get('error') or token_resp.status_code}")

        info_resp = requests.get(
            "https://www.googleapis.com/oauth2/v3/userinfo",
            headers={"Authorization": f"Bearer {resp['access_token']}"},
            timeout=TIMEOUT,
        )
        _raise_for(info_resp)
        userinfo = info_resp.json()
        if not userinfo.get("email"):
            raise ProviderError("Google didn't say which account signed in")

        return {
            "access_token": resp["access_token"],
            "refresh_token": resp.get("refresh_token"),
            "expires_in": resp["expires_in"],
            "email": userinfo["email"],
            "scopes": resp.get("scope"),
        }

    def refresh_access_token(self, refresh_token: str) -> dict:
        client_id, secret = _client()
        resp = requests.post(TOKEN_URL, data={
            "client_id": client_id,
            "client_secret": secret,
            "refresh_token": refresh_token,
            "grant_type": "refresh_token",
        }, timeout=TIMEOUT)
        try:
            body = resp.json()
        except ValueError:
            raise ProviderError(f"Google token refresh failed: HTTP {resp.status_code}")
        if "access_token" not in body:
            # invalid_grant: revoked, expired (7 days for an app still in "testing"), or the password changed
            if body.get("error") == "invalid_grant":
                raise AuthExpiredError("Google no longer accepts this account's sign-in")
            raise ProviderError(f"Google token refresh failed: {body.get('error_description') or body.get('error')}")
        refreshed = {"access_token": body["access_token"], "expires_in": body["expires_in"]}
        if body.get("refresh_token"):
            refreshed["refresh_token"] = body["refresh_token"]
        return refreshed

    def list_calendars(self, access_token: str) -> list[dict]:
        # Every page, and hidden calendars too: one left out would be taken as deleted
        params = {"showHidden": "true", "maxResults": 250}
        calendars = []
        while True:
            resp = requests.get(f"{API}/users/me/calendarList", headers=self._headers(access_token),
                                params=params, timeout=TIMEOUT)
            _raise_for(resp)
            data = resp.json()
            calendars += [
                {"calendar_id": c["id"], "summary": c.get("summary"), "color": c.get("backgroundColor"),
                 "access_role": c.get("accessRole")}
                for c in data.get("items", [])
            ]
            if not data.get("nextPageToken"):
                return calendars
            params["pageToken"] = data["nextPageToken"]

    def list_events(self, access_token: str, calendar_id: str, time_min: str, time_max: str | None = None) -> list[dict]:
        return self._list(access_token, calendar_id, time_min, time_max, {})

    # Incremental pulls use updatedMin rather than Google's sync tokens: a sync token can't be combined with the
    # time window this app syncs (timeMin/timeMax), and updatedMin can. The cursor is the time the pull started.
    supports_changes = True

    def list_changes(self, access_token, calendar_id, cursor, time_min, time_max=None):
        started = datetime.now(timezone.utc)
        extra = {}
        if cursor:
            since = datetime.fromisoformat(cursor.replace("Z", "+00:00")) - CHANGES_OVERLAP
            # showDeleted: deleted events come back too (status "cancelled"), so they can be removed here
            extra = {"updatedMin": since.strftime("%Y-%m-%dT%H:%M:%SZ"), "showDeleted": "true"}
        try:
            events = self._list(access_token, calendar_id, time_min, time_max, extra)
        except NotFoundError:
            if cursor:  # a 410 for a cursor too old to use; a calendar that is gone shows up in the full list
                raise FullSyncRequiredError("Google can't list changes that far back")
            raise
        return events, started.strftime("%Y-%m-%dT%H:%M:%SZ")

    def _list(self, access_token, calendar_id, time_min, time_max, extra):
        params = {"singleEvents": "true", "orderBy": "startTime", "timeMin": time_min, "maxResults": 250, **extra}
        if time_max:
            params["timeMax"] = time_max

        events = []
        while True:
            resp = requests.get(_events_url(calendar_id), headers=self._headers(access_token), params=params,
                                timeout=TIMEOUT)
            _raise_for(resp)  # surface API problems instead of silently syncing nothing
            data = resp.json()
            # The calendar's default reminders, for the events that follow them. Left out when it has none.
            defaults = data.get("defaultReminders") or []
            events.extend(_normalize(ev, defaults) for ev in data.get("items", []))
            page = data.get("nextPageToken")
            if not page:
                break
            params["pageToken"] = page
        return events

    # ------------------------------------------------------------------
    # Writes
    # ------------------------------------------------------------------
    supports_write = True

    def has_write_scope(self, scopes):
        if not scopes:
            return None
        return bool(WRITE_SCOPES & set(scopes.split()))

    def _headers(self, access_token):
        return {"Authorization": f"Bearer {access_token}"}

    def create_event(self, access_token, calendar_id, event_id, event):
        body = {**_to_google_body(event), "id": event_id}
        resp = requests.post(_events_url(calendar_id), headers=self._headers(access_token),
                             json=body, timeout=TIMEOUT)
        _raise_for(resp)
        return _normalize(resp.json())

    def update_event(self, access_token, calendar_id, event_id, event, etag=None):
        headers = self._headers(access_token)
        if etag:
            headers["If-Match"] = etag
        # PATCH only touches the fields we send, so attendees, conferencing, recurrence links etc. set elsewhere
        # are left alone. Reminders too, unless this app set one (see _to_google_body).
        resp = requests.patch(_events_url(calendar_id, event_id), headers=headers,
                              json=_to_google_body(event), timeout=TIMEOUT)
        _raise_for(resp)
        return _normalize(resp.json())

    def get_event(self, access_token, calendar_id, event_id):
        resp = requests.get(_events_url(calendar_id, event_id),
                            headers=self._headers(access_token), timeout=TIMEOUT)
        _raise_for(resp)
        return _normalize(resp.json())

    def delete_event(self, access_token, calendar_id, event_id):
        resp = requests.delete(_events_url(calendar_id, event_id),
                               headers=self._headers(access_token), timeout=TIMEOUT)
        if resp.status_code in (404, 410):  # already gone
            return
        _raise_for(resp)

    def revoke_access(self, refresh_token) -> bool:
        resp = requests.post(
            "https://oauth2.googleapis.com/revoke",
            params={"token": refresh_token},
            timeout=TIMEOUT,
        )
        return resp.status_code == 200