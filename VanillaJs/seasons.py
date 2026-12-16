"""
The seasons the honey do list sorts its chores into, and which one a day falls in.

Each season starts on a month and day (MM-DD) chosen in Settings and lasts until the next one starts, so the four
of them cover the whole year. They are kept in app_settings as JSON: {"spring": "03-01", "summer": "06-01", ...}.

Nothing here knows about Flask; the tasks and settings blueprints both use it.
"""

import json
import re
from datetime import date

SEASONS = ("spring", "summer", "fall", "winter")
# Meteorological seasons (northern hemisphere): easy to remember, and they line up with the months
DEFAULT_SEASON_STARTS = {"spring": "03-01", "summer": "06-01", "fall": "09-01", "winter": "12-01"}
SETTINGS_KEY = "honey_do_seasons"
MONTH_DAY = re.compile(r"^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$")


def valid_month_day(text):
    """Is this an MM-DD that exists every year? (Feb 29 doesn't, so it is refused.)"""
    if not isinstance(text, str) or not MONTH_DAY.match(text):
        return False
    try:
        date(2001, int(text[:2]), int(text[3:]))
    except ValueError:
        return False
    return True


def clean_starts(raw):
    """The four season starts from a request body: (starts, error). Every season needs its own MM-DD."""
    if not isinstance(raw, dict) or set(raw) != set(SEASONS):
        return None, "seasons must give a start for spring, summer, fall and winter"
    if not all(valid_month_day(raw[s]) for s in SEASONS):
        return None, "Each season must start on a real day of the year (MM-DD, not Feb 29)"
    if len({raw[s] for s in SEASONS}) != len(SEASONS):
        return None, "Two seasons can't start on the same day"
    return {s: raw[s] for s in SEASONS}, None


def read_starts(db):
    """The saved season starts, or the defaults when none are saved (or what is saved is no longer valid)."""
    row = db.execute("SELECT value FROM app_settings WHERE key=?", (SETTINGS_KEY,)).fetchone()
    if row:
        try:
            starts, problem = clean_starts(json.loads(row["value"]))
        except ValueError:
            starts, problem = None, "unreadable"
        if not problem:
            return starts
    return dict(DEFAULT_SEASON_STARTS)


def _start_in(year, month_day):
    return date(year, int(month_day[:2]), int(month_day[3:]))


def window(day, starts):
    """The season `day` falls in: (season, first day, first day of the next season). The end is exclusive, and the
    window can cross New Year (winter usually does)."""
    edges = sorted(
        (_start_in(year, starts[s]), s) for year in (day.year - 1, day.year, day.year + 1) for s in SEASONS
    )
    for (begin, season), (end, _) in zip(edges, edges[1:]):
        if begin <= day < end:
            return season, begin, end
    raise AssertionError("the seasons always cover the whole year")
