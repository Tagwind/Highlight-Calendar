from .google_calendar import GoogleCalendarProvider

# Every provider this app knows, by the key stored in calendar_accounts.provider. To add one (e.g. Outlook), write
# calendar_providers/outlook_calendar.py implementing CalendarProvider (see base.py for what it must do) and add an
# instance here. The connect wizard offers every one that is_configured() on this server.
PROVIDERS = {
    "google": GoogleCalendarProvider(),
}


def get_provider(key: str):
    if key not in PROVIDERS:
        raise ValueError(f"Unknown calendar provider: {key}")
    return PROVIDERS[key]


def available_providers():
    """The providers that can be connected on this server, as describe() gives them for the frontend."""
    return [p.describe() for p in PROVIDERS.values() if p.is_configured()]
