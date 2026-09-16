from .google_calendar import GoogleCalendarProvider

# To add a new provider (e.g. Outlook):
#   1. Write calendar_providers/outlook_calendar.py implementing CalendarProvider
#   2. from .outlook_calendar import OutlookCalendarProvider
#   3. Add "outlook": OutlookCalendarProvider() below
PROVIDERS = {
    "google": GoogleCalendarProvider(),
}


def get_provider(key: str):
    if key not in PROVIDERS:
        raise ValueError(f"Unknown calendar provider: {key}")
    return PROVIDERS[key]