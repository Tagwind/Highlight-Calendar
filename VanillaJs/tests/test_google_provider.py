"""Google provider: request building and error mapping, with requests faked (no network)."""
import os
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # VanillaJs
sys.path.insert(0, ROOT)
os.environ.pop("GOOGLE_CLIENT_ID", None)
os.environ.pop("GOOGLE_CLIENT_SECRET", None)
# The client can be saved in Settings too (blueprints/google_setup.py): an empty database has none
os.environ["CALENDAR_DB_PATH"] = os.path.join(tempfile.mkdtemp(), "test.db")
import db as dbmod  # noqa: E402
dbmod.init_db()

from calendar_providers import google_calendar as g  # noqa: E402  (imports without the env vars now)
from calendar_providers.base import FullSyncRequiredError, NotFoundError, ProviderError  # noqa: E402

p = g.GoogleCalendarProvider()
assert not p.is_configured()
try:
    p.get_auth_url("http://x", "s")
    raise AssertionError
except ProviderError as exc:
    assert "Settings > Calendars" in str(exc)
os.environ["GOOGLE_CLIENT_ID"], os.environ["GOOGLE_CLIENT_SECRET"] = "id", "secret"
assert p.is_configured()


class Resp:
    def __init__(self, status, body, headers=None):
        self.status_code, self._body, self.headers = status, body, headers or {}

    def json(self):
        if isinstance(self._body, Exception):
            raise self._body
        return self._body


calls = []
queue = []


def fake_get(url, headers=None, params=None, timeout=None):
    calls.append((url, dict(params or {})))
    return queue.pop(0)


g.requests.get = fake_get
item = {"id": "a", "summary": "A", "start": {"dateTime": "2026-12-20T09:00:00-06:00"},
        "end": {"dateTime": "2026-12-20T10:00:00-06:00"}, "etag": "1", "updated": "2026-12-16T00:00:00Z"}

# Full listing: no updatedMin; returns a cursor
queue[:] = [Resp(200, {"items": [item], "nextPageToken": "p2"}), Resp(200, {"items": []})]
events, cursor = p.list_changes("tok", "family#x@group.calendar.google.com", None, "2026-09-01T00:00:00Z",
                                "2027-12-01T00:00:00Z")
assert len(events) == 1 and cursor.endswith("Z")
assert calls[0][0].endswith("/calendars/family%23x%40group.calendar.google.com/events"), calls[0][0]
assert "updatedMin" not in calls[0][1] and calls[1][1]["pageToken"] == "p2"

# Changes since the cursor: updatedMin 5 minutes before it, deleted events included and normalized
calls.clear()
queue[:] = [Resp(200, {"items": [{"id": "gone", "status": "cancelled"}]})]
events, _ = p.list_changes("tok", "c", "2026-12-16T10:00:00Z", "2026-09-01T00:00:00Z")
assert calls[0][1]["updatedMin"] == "2026-12-16T09:55:00Z" and calls[0][1]["showDeleted"] == "true", calls
assert events[0]["event_id"] == "gone" and events[0]["cancelled"] is True

# A cursor Google won't take: 410 with its reason, or any 410/404 for a cursor -> full sync needed
gone = {"error": {"code": 410, "message": "Gone", "errors": [{"reason": "updatedMinTooLongAgo"}]}}
queue[:] = [Resp(410, gone)]
try:
    p.list_changes("tok", "c", "2026-01-01T00:00:00Z", "2026-09-01T00:00:00Z")
    raise AssertionError
except FullSyncRequiredError:
    pass
# Without a cursor, a missing calendar is still NotFoundError (the sync marks it missing)
queue[:] = [Resp(404, {"error": {"code": 404, "message": "Not Found"}})]
try:
    p.list_changes("tok", "c", None, "2026-09-01T00:00:00Z")
    raise AssertionError
except NotFoundError:
    pass

# exchange_code: a refused code is a ProviderError with Google's reason, not a KeyError
g.requests.post = lambda *a, **k: Resp(400, {"error": "invalid_grant", "error_description": "Bad Request"})
try:
    p.exchange_code("code", "http://x")
    raise AssertionError
except ProviderError as exc:
    assert "Bad Request" in str(exc)
g.requests.post = lambda *a, **k: Resp(200, {"access_token": "t", "expires_in": 3600, "refresh_token": "r",
                                             "scope": "s"})
queue[:] = [Resp(200, {"email": "a@b.c"})]
assert p.exchange_code("code", "http://x")["email"] == "a@b.c"
assert p.describe() == {"key": "google", "label": "Google Calendar", "icon": "google", "auth_type": "oauth",
                        "supports_write": True, "fields": []}
print("ALL PASSED")
