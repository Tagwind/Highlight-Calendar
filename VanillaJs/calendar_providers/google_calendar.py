import os
import requests
from urllib.parse import urlencode

from .base import (
    CalendarProvider, ProviderError, ConflictError, NotFoundError, AlreadyExistsError, PermissionDeniedError,
    AuthExpiredError, UnauthorizedError, RateLimitError,
)

GOOGLE_CLIENT_ID = os.environ["GOOGLE_CLIENT_ID"]
GOOGLE_CLIENT_SECRET = os.environ["GOOGLE_CLIENT_SECRET"]

AUTH_BASE = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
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
    exc = {412: ConflictError, 404: NotFoundError, 410: NotFoundError, 409: AlreadyExistsError,
           403: PermissionDeniedError, 401: UnauthorizedError}.get(resp.status_code, ProviderError)
    raise exc(message)


def _normalize(ev: dict) -> dict:
    start, end = ev.get("start", {}), ev.get("end", {})
    return {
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


def _to_google_body(event: dict) -> dict:
    """Local event -> Google body. All-day events use `date` with an exclusive end,
    the same convention they're stored in locally (it came from Google)."""
    if event.get("all_day"):
        start, end = {"date": event["start"][:10]}, {"date": event["end"][:10]}
    else:
        start, end = {"dateTime": event["start"]}, {"dateTime": event["end"]}
    return {"summary": event["title"], "description": event.get("description") or "",
            "start": start, "end": end}


class GoogleCalendarProvider(CalendarProvider):
    key = "google"
    label = "Google Calendar"

    def get_auth_url(self, redirect_uri: str, state: str) -> str:
        params = {
            "client_id": GOOGLE_CLIENT_ID,
            "redirect_uri": redirect_uri,
            "response_type": "code",
            "scope": SCOPE,
            "access_type": "offline",
            "prompt": "consent select_account",  # always show the account chooser, and ensure a refresh_token on repeat connects
            "include_granted_scopes": "true",
            "state": state,
        }
        return f"{AUTH_BASE}?{urlencode(params)}"

    def exchange_code(self, code: str, redirect_uri: str) -> dict:
        resp = requests.post(TOKEN_URL, data={
            "client_id": GOOGLE_CLIENT_ID,
            "client_secret": GOOGLE_CLIENT_SECRET,
            "code": code,
            "grant_type": "authorization_code",
            "redirect_uri": redirect_uri,
        }, timeout=TIMEOUT).json()

        userinfo = requests.get(
            "https://www.googleapis.com/oauth2/v3/userinfo",
            headers={"Authorization": f"Bearer {resp['access_token']}"},
            timeout=TIMEOUT,
        ).json()

        return {
            "access_token": resp["access_token"],
            "refresh_token": resp.get("refresh_token"),
            "expires_in": resp["expires_in"],
            "email": userinfo["email"],
            "scopes": resp.get("scope"),
        }

    def refresh_access_token(self, refresh_token: str) -> dict:
        resp = requests.post(TOKEN_URL, data={
            "client_id": GOOGLE_CLIENT_ID,
            "client_secret": GOOGLE_CLIENT_SECRET,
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
        url = f"https://www.googleapis.com/calendar/v3/calendars/{requests.utils.quote(calendar_id)}/events"
        params = {"singleEvents": "true", "orderBy": "startTime", "timeMin": time_min, "maxResults": 250}
        if time_max:
            params["timeMax"] = time_max

        events = []
        while True:
            resp = requests.get(url, headers={"Authorization": f"Bearer {access_token}"}, params=params,
                                timeout=TIMEOUT)
            _raise_for(resp)  # surface API problems instead of silently syncing nothing
            data = resp.json()
            events.extend(_normalize(ev) for ev in data.get("items", []))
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
        # PATCH only touches the fields we send, so attendees, reminders, conferencing,
        # recurrence links etc. set elsewhere are left alone.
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

    def revoke_access(self, refresh_token: str) -> bool:
        resp = requests.post(
            "https://oauth2.googleapis.com/revoke",
            params={"token": refresh_token},
            timeout=TIMEOUT,
        )
        return resp.status_code == 200