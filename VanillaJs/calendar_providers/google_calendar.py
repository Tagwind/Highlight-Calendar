import os
import requests
from urllib.parse import urlencode

from .base import CalendarProvider

GOOGLE_CLIENT_ID = os.environ["GOOGLE_CLIENT_ID"]
GOOGLE_CLIENT_SECRET = os.environ["GOOGLE_CLIENT_SECRET"]

AUTH_BASE = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
SCOPE = "https://www.googleapis.com/auth/calendar.readonly openid email"


class GoogleCalendarProvider(CalendarProvider):
    key = "google"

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
        }).json()

        userinfo = requests.get(
            "https://www.googleapis.com/oauth2/v3/userinfo",
            headers={"Authorization": f"Bearer {resp['access_token']}"},
        ).json()

        return {
            "access_token": resp["access_token"],
            "refresh_token": resp.get("refresh_token"),
            "expires_in": resp["expires_in"],
            "email": userinfo["email"],
        }

    def refresh_access_token(self, refresh_token: str) -> dict:
        resp = requests.post(TOKEN_URL, data={
            "client_id": GOOGLE_CLIENT_ID,
            "client_secret": GOOGLE_CLIENT_SECRET,
            "refresh_token": refresh_token,
            "grant_type": "refresh_token",
        }).json()
        if "access_token" not in resp:
            raise RuntimeError(f"Google token refresh failed: {resp}")
        return {"access_token": resp["access_token"], "expires_in": resp["expires_in"]}

    def list_calendars(self, access_token: str) -> list[dict]:
        resp = requests.get(
            "https://www.googleapis.com/calendar/v3/users/me/calendarList",
            headers={"Authorization": f"Bearer {access_token}"},
        ).json()
        return [
            {"calendar_id": c["id"], "summary": c.get("summary"), "color": c.get("backgroundColor")}
            for c in resp.get("items", [])
        ]

    def list_events(self, access_token: str, calendar_id: str, time_min: str, time_max: str | None = None) -> list[dict]:
        url = f"https://www.googleapis.com/calendar/v3/calendars/{requests.utils.quote(calendar_id)}/events"
        params = {"singleEvents": "true", "orderBy": "startTime", "timeMin": time_min, "maxResults": 250}
        if time_max:
            params["timeMax"] = time_max

        events = []
        while True:
            resp = requests.get(url, headers={"Authorization": f"Bearer {access_token}"}, params=params)
            data = resp.json()
            if resp.status_code != 200:
                # surface API problems instead of silently syncing nothing
                raise RuntimeError(data.get("error", {}).get("message", f"HTTP {resp.status_code}"))
            for ev in data.get("items", []):
                start = ev.get("start", {}).get("dateTime") or ev.get("start", {}).get("date")
                end = ev.get("end", {}).get("dateTime") or ev.get("end", {}).get("date")
                events.append({
                    "event_id": ev["id"],
                    "title": ev.get("summary", "(no title)"),
                    "start": start,
                    "end": end,
                    "all_day": "dateTime" not in ev.get("start", {}),
                })
            page = data.get("nextPageToken")
            if not page:
                break
            params["pageToken"] = page
        return events

    def revoke_access(self, refresh_token: str) -> bool:
        resp = requests.post(
            "https://oauth2.googleapis.com/revoke",
            params={"token": refresh_token},
        )
        return resp.status_code == 200