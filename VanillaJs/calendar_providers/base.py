"""
Common interface every calendar provider (Google, Outlook, iCal, ...) implements.

Adding a new provider later means:
  1. Create calendar_providers/<name>.py implementing CalendarProvider below.
  2. Register it in calendar_providers/__init__.py's PROVIDERS dict.
That's it — routes, DB schema, and sync logic are provider-agnostic.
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
    """The account's sign-in is gone for good: the refresh token was revoked or expired. Only reconnecting the
    account fixes it, so the sync stops trying until then."""


class UnauthorizedError(ProviderError):
    """An API call was refused for its access token (401). Usually the token was revoked; the next sync gets a new
    one, and if that is refused too the provider raises AuthExpiredError."""


class RateLimitError(ProviderError):
    """Too many requests (429, or a quota error). `retry_after` is the seconds to wait, when the provider says."""

    def __init__(self, message, retry_after=None):
        super().__init__(message)
        self.retry_after = retry_after


class CalendarProvider(ABC):
    """One instance per provider (e.g. GoogleCalendarProvider()), stateless —
    account-specific data (tokens etc.) is always passed in / returned, never
    stored on self, so a single instance can serve every connected account."""

    #: short unique key stored in the DB, e.g. "google", "outlook"
    key: str
    #: name shown to people, e.g. "Google Calendar"
    label: str = ""

    @abstractmethod
    def get_auth_url(self, redirect_uri: str, state: str) -> str:
        """Build the URL to send the user to in order to grant access.
        `state` must be embedded and later matched against on callback (CSRF protection)."""
        ...

    @abstractmethod
    def exchange_code(self, code: str, redirect_uri: str) -> dict:
        """Exchange an auth code for tokens.
        Returns {"access_token", "refresh_token", "expires_in", "email"}.
        """
        ...

    @abstractmethod
    def refresh_access_token(self, refresh_token: str) -> dict:
        """Returns {"access_token", "expires_in"}, plus "refresh_token" when the provider replaces the refresh token
        on every refresh (Microsoft does): the new one is then saved in place of the old.
        Raises AuthExpiredError when the refresh token is refused for good, ProviderError for anything else."""
        ...

    @abstractmethod
    def list_calendars(self, access_token: str) -> list[dict]:
        """Returns [{"calendar_id", "summary", "color", "access_role"}, ...]: every calendar in the account, hidden ones
        included. It must be complete or raise: a calendar missing from it is taken as deleted at the provider."""
        ...

    @abstractmethod
    def list_events(self, access_token: str, calendar_id: str, time_min: str, time_max: str | None = None) -> list[dict]:
        """Returns [{"event_id", "title", "description", "start", "end", "all_day",
        "etag", "updated"}, ...]. Raises NotFoundError when the calendar no longer exists.

        Every method that calls the provider raises the errors above (UnauthorizedError, RateLimitError, ...) rather
        than a provider's own, so the sync can handle every provider the same way."""
        ...

    @abstractmethod
    def revoke_access(self, refresh_token: str) -> bool:
        """Revoke the grant on the provider's side. Returns True on success."""
        ...

    # ------------------------------------------------------------------
    # Write support (optional). Providers that can't write leave these as-is
    # and keep supports_write False; two-way sync then skips them.
    # An `event` dict is {"title", "description", "start", "end", "all_day"}; every
    # method returns the remote event in list_events() shape (event_id, etag, updated, ...).
    # ------------------------------------------------------------------
    supports_write: bool = False

    def has_write_scope(self, scopes: str | None) -> bool | None:
        """True/False if the granted `scopes` string allows writing, None if unknown."""
        return None

    def create_event(self, access_token: str, calendar_id: str, event_id: str, event: dict) -> dict:
        """Create an event using the client-chosen `event_id` (makes retries idempotent).
        Raises AlreadyExistsError if that id is already taken."""
        raise NotImplementedError

    def update_event(self, access_token: str, calendar_id: str, event_id: str, event: dict,
                     etag: str | None = None) -> dict:
        """Patch an event. With `etag`, raises ConflictError if the remote copy changed.
        Raises NotFoundError if it no longer exists."""
        raise NotImplementedError

    def get_event(self, access_token: str, calendar_id: str, event_id: str) -> dict:
        """Fetch one event in the same normalized shape as list_events (including "updated").
        Used to compare edit times when a push conflicts. Providers that don't implement it
        keep the old behaviour of the local edit winning."""
        raise NotImplementedError

    def delete_event(self, access_token: str, calendar_id: str, event_id: str) -> None:
        """Delete an event. An already-missing event counts as success."""
        raise NotImplementedError
