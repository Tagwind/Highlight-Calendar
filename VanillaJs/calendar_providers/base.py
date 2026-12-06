"""
Common interface every calendar provider (Google, Outlook, iCal, ...) implements.

Adding a new provider later means:
  1. Create calendar_providers/<name>.py implementing CalendarProvider below.
  2. Register it in calendar_providers/__init__.py's PROVIDERS dict.
That's it — routes, DB schema, and sync logic are provider-agnostic.
"""

from abc import ABC, abstractmethod


class CalendarProvider(ABC):
    """One instance per provider (e.g. GoogleCalendarProvider()), stateless —
    account-specific data (tokens etc.) is always passed in / returned, never
    stored on self, so a single instance can serve every connected account."""

    #: short unique key stored in the DB, e.g. "google", "outlook"
    key: str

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
        """Returns {"access_token", "expires_in"}."""
        ...

    @abstractmethod
    def list_calendars(self, access_token: str) -> list[dict]:
        """Returns [{"calendar_id", "summary", "color"}, ...]."""
        ...

    @abstractmethod
    def list_events(self, access_token: str, calendar_id: str, time_min: str, time_max: str | None = None) -> list[dict]:
        """Returns [{"event_id", "title", "start", "end"}, ...]."""
        ...

    @abstractmethod
    def revoke_access(self, refresh_token: str) -> bool:
        """Revoke the grant on the provider's side. Returns True on success."""
        ...