"""
Common interface every calendar provider (Google, Outlook, CalDAV, a subscription link, ...) implements.

Adding a provider:
  1. Create calendar_providers/<name>.py with a subclass of CalendarProvider (below).
  2. Register an instance in calendar_providers/__init__.py's PROVIDERS dict.
Routes, the database and the sync engine work only through this interface, and the connect wizard builds itself
from describe(), so nothing else needs to change.

How an account signs in (auth_type):
  * "oauth": the person is sent to the provider (get_auth_url) and comes back with a code (exchange_code). The
    access and refresh tokens are stored encrypted; refresh_access_token renews the access token.
  * "form": the person fills in form_fields (e.g. server, username, app password) in the wizard; connect() checks
    them and returns the credentials to keep (stored encrypted).

`auth` in the methods below is what a call to the provider needs: the access token (a str) for an OAuth account,
the credentials dict that connect() returned for a form one.

The normalized shapes every method takes and returns:

  Calendar (list_calendars):
    calendar_id  str, required   the provider's id for the calendar, stable over time, and the same for one
                                 calendar seen through two accounts (one shared with both): calendars with the
                                 same provider and id are treated as one, synced through one account only
    summary      str | None      its name
    color        str | None      "#rrggbb"
    access_role  str | None      "owner" | "writer" | "reader" | "freeBusyReader"; None = unknown

  Event (list_events, list_changes, get_event, and returned by every write):
    event_id     str, required   the provider's id, unique within the calendar. One occurrence of a repeating event
                                 is one event with its own id: providers expand repeats themselves.
    title        str             "(no title)" when it has none
    description  str | None
    start, end   str, required   all-day: "YYYY-MM-DD", end exclusive (a one-day event ends the next day).
                                 timed: ISO 8601 with an offset ("2026-12-16T09:00:00-06:00" or "...Z").
    all_day      bool
    etag         str | None      changes whenever the event does; None if the provider has no such thing
                                 (each pull then rewrites the row)
    updated      str | None      ISO 8601 time it was last changed at the provider (for conflicts)
    cancelled    bool            deleted at the provider (list_changes reports deletions this way)
    reminder_minutes  int | None  optional: the event's popup reminder, in minutes before the start (the earliest if
                                 it has several). For an event that follows its calendar's default reminders, the
                                 calendar's default. None when it has none. Leave the key out when the provider
                                 doesn't report reminders, or can't tell (defaults not known): the reminder kept
                                 here is then left as it is.

  Event to write (create_event, update_event): {"title", "description", "start", "end", "all_day"}, in the formats
  above, plus:
    reminder_minutes  int | None   a reminder (a popup/alert where the provider has a choice) this many minutes
                                   before the start, replacing the event's others. None: leave its reminders alone.
    clear_reminders   bool         with reminder_minutes None: the reminder was turned off here, so take every
                                   reminder off the event (not back to the calendar's defaults, which would only
                                   bring the reminder back with the next pull).
  A provider without reminders ignores both.

Errors: every method that calls the provider raises the exceptions below rather than a provider's own, so the
sync engine handles every provider the same way.
"""

from abc import ABC, abstractmethod


class ProviderError(RuntimeError):
    """Any failed provider API call."""


class ConflictError(ProviderError):
    """The remote copy changed since we last saw it (HTTP 412 on an If-Match write)."""


class NotFoundError(ProviderError):
    """The remote event/calendar no longer exists (404/410)."""


class AlreadyExistsError(ProviderError):
    """An event with the client-chosen id already exists remotely (409)."""


class PermissionDeniedError(ProviderError):
    """Not allowed to write: missing scope or read-only calendar (403)."""


class AuthExpiredError(ProviderError):
    """The account's sign-in is gone for good: the refresh token was revoked or expired, or a form account's
    password was changed. Only reconnecting the account fixes it, so the sync stops trying until then."""


class UnauthorizedError(ProviderError):
    """An API call was refused for its access token (401). Usually the token was revoked; the next sync gets a new
    one, and if that is refused too the provider raises AuthExpiredError."""


class RateLimitError(ProviderError):
    """Too many requests (429, or a quota error). `retry_after` is the seconds to wait, when the provider says."""

    def __init__(self, message, retry_after=None):
        super().__init__(message)
        self.retry_after = retry_after


class FullSyncRequiredError(ProviderError):
    """list_changes can't use this cursor any more (too old, or reset by the provider): list every event instead."""


class InvalidCredentialsError(ProviderError):
    """connect() was given details that don't work. The message is shown in the wizard, so it should say what to
    fix ("Wrong username or app password")."""


class CalendarProvider(ABC):
    """One instance per provider (e.g. GoogleCalendarProvider()), stateless: account-specific data (tokens,
    credentials) is always passed in or returned, never stored on self, so one instance serves every account."""

    #: short unique key stored in the database, e.g. "google", "outlook"
    key: str
    #: name shown to people, e.g. "Google Calendar"
    label: str = ""
    #: icon name for the wizard's button (the frontend's icon set); "" = a generic calendar icon
    icon: str = ""
    #: "oauth" or "form" (see the module docstring)
    auth_type: str = "oauth"
    #: for "form": what the wizard asks for, [{"name", "label", "type": "text" | "password" | "url", "help"?}]
    form_fields: tuple[dict, ...] = ()

    def is_configured(self) -> bool:
        """False when the server lacks what the provider needs (e.g. OAuth client id and secret in .env): it is then
        left out of the wizard, and accounts already connected with it fail with a clear error."""
        return True

    def describe(self) -> dict:
        """What the frontend needs to offer this provider (GET /api/calendar-accounts/providers)."""
        return {
            "key": self.key,
            "label": self.label or self.key,
            "icon": self.icon,
            "auth_type": self.auth_type,
            "supports_write": self.supports_write,
            "fields": list(self.form_fields) if self.auth_type == "form" else [],
        }

    # ------------------------------------------------------------------
    # Signing in: OAuth providers implement these three...
    # ------------------------------------------------------------------
    def get_auth_url(self, redirect_uri: str, state: str) -> str:
        """The URL to send the person to, to grant access. `state` must be passed through to the callback, where it
        is checked (CSRF protection)."""
        raise NotImplementedError

    def exchange_code(self, code: str, redirect_uri: str) -> dict:
        """Exchange the callback's code for tokens: {"access_token", "refresh_token" (None if the provider didn't
        send one), "expires_in" (seconds), "email" (the account's name), "scopes" (granted, space-separated, or
        None)}. Raises ProviderError when the provider refuses."""
        raise NotImplementedError

    def redirect_registered(self, redirect_uri: str) -> bool | None:
        """Whether the provider will send people back to redirect_uri (it's registered for this app): True/False,
        or None when that can't be found out. Used to pick between redirect addresses before signing in."""
        return None

    def refresh_access_token(self, refresh_token: str) -> dict:
        """Returns {"access_token", "expires_in"}, plus "refresh_token" when the provider replaces the refresh token
        on every refresh (Microsoft does): the new one is then saved in place of the old.
        Raises AuthExpiredError when the refresh token is refused for good, ProviderError for anything else."""
        raise NotImplementedError

    # ------------------------------------------------------------------
    # ...form providers implement this one
    # ------------------------------------------------------------------
    def connect(self, fields: dict) -> dict:
        """Check what was filled in (`fields`, keyed by form_fields' names) against the provider. Returns
        {"account_name", "credentials": dict to store (encrypted) and pass back as `auth`}. Raises
        InvalidCredentialsError when they don't work."""
        raise NotImplementedError

    def revoke_access(self, credential) -> bool:
        """Revoke the grant at the provider, when the account is disconnected: `credential` is the refresh token
        for OAuth, the credentials dict for a form account. Returns True if it was revoked. Optional."""
        return False

    # ------------------------------------------------------------------
    # Reading
    # ------------------------------------------------------------------
    @abstractmethod
    def list_calendars(self, auth) -> list[dict]:
        """Every calendar in the account, hidden ones included, as normalized calendars. It must be complete or
        raise: a calendar missing from it is taken as deleted at the provider."""
        ...

    @abstractmethod
    def list_events(self, auth, calendar_id: str, time_min: str, time_max: str | None = None) -> list[dict]:
        """Every event of the calendar that overlaps time_min..time_max (ISO 8601, UTC), as normalized events.
        It must be complete: an event missing from it is taken as deleted. Raises NotFoundError when the
        calendar no longer exists."""
        ...

    #: True when list_changes is implemented. Without it every sync lists every event (list_events).
    supports_changes: bool = False

    def list_changes(self, auth, calendar_id: str, cursor: str | None, time_min: str,
                     time_max: str | None = None) -> tuple[list[dict], str]:
        """Incremental pull. With cursor None: like list_events. With a cursor from an earlier call: only the events
        in the window that changed since then, deleted ones included with cancelled=True. Either way also returns
        the cursor for the next call (opaque to the caller: a sync token, a timestamp, ...).
        Raises FullSyncRequiredError when the cursor can't be used any more."""
        raise NotImplementedError

    # ------------------------------------------------------------------
    # Write support (optional). Providers that can't write leave these as-is and keep supports_write False;
    # two-way sync is then not offered for them.
    # ------------------------------------------------------------------
    supports_write: bool = False

    def has_write_scope(self, scopes: str | None) -> bool | None:
        """True/False if the granted `scopes` string allows writing, None if unknown."""
        return None

    def create_event(self, auth, calendar_id: str, event_id: str, event: dict) -> dict:
        """Create an event using the client-chosen `event_id` (makes retries idempotent). Returns it normalized.
        Raises AlreadyExistsError if that id is already taken."""
        raise NotImplementedError

    def update_event(self, auth, calendar_id: str, event_id: str, event: dict, etag: str | None = None) -> dict:
        """Change an event, leaving fields this app doesn't own (attendees, ...) alone, and its reminders unless
        the payload says otherwise (see the module docstring). With `etag`,
        raises ConflictError if the remote copy changed. Raises NotFoundError if it no longer exists."""
        raise NotImplementedError

    def get_event(self, auth, calendar_id: str, event_id: str) -> dict:
        """Fetch one event, normalized (including "updated"). Used to compare edit times when a push conflicts.
        Providers that don't implement it keep the old behaviour of the local edit winning."""
        raise NotImplementedError

    def delete_event(self, auth, calendar_id: str, event_id: str) -> None:
        """Delete an event. An already-missing event counts as success."""
        raise NotImplementedError
