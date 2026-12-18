"""
Holidays the major-events countdown knows about, and the date each falls on in a given year.

Each holiday has a key (saved in major_events.holiday), a name, an emoji and a rule:
  ("fixed", month, day)            the same date every year, e.g. July 4
  ("nth", month, weekday, n)       the nth weekday of the month (Monday = 0); n = -1 is the last one
  ("easter",)                      Western (Gregorian) Easter Sunday

US_HOLIDAYS is the set a new calendar starts with. More sets (other countries, a pick list in the first-time setup
wizard) can be added beside it; keys must stay unique across all of them.
"""

import calendar
from datetime import date, timedelta

WEEKDAYS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")
ORDINALS = {1: "1st", 2: "2nd", 3: "3rd", 4: "4th", 5: "5th", -1: "Last"}

# key: (name, emoji, rule)
US_HOLIDAYS = {
    "new_years_day": ("New Year's Day", "🎆", ("fixed", 1, 1)),
    "mlk_day": ("Martin Luther King Jr. Day", "✊", ("nth", 1, 0, 3)),
    "valentines_day": ("Valentine's Day", "💝", ("fixed", 2, 14)),
    "presidents_day": ("Presidents' Day", "🇺🇸", ("nth", 2, 0, 3)),
    "st_patricks_day": ("St. Patrick's Day", "☘️", ("fixed", 3, 17)),
    "easter": ("Easter", "🐣", ("easter",)),
    "mothers_day": ("Mother's Day", "💐", ("nth", 5, 6, 2)),
    "memorial_day": ("Memorial Day", "🇺🇸", ("nth", 5, 0, -1)),
    "fathers_day": ("Father's Day", "👔", ("nth", 6, 6, 3)),
    "juneteenth": ("Juneteenth", "✊🏿", ("fixed", 6, 19)),
    "independence_day": ("Independence Day", "🎇", ("fixed", 7, 4)),
    "labor_day": ("Labor Day", "🛠️", ("nth", 9, 0, 1)),
    "halloween": ("Halloween", "🎃", ("fixed", 10, 31)),
    "veterans_day": ("Veterans Day", "🎖️", ("fixed", 11, 11)),
    "thanksgiving": ("Thanksgiving", "🦃", ("nth", 11, 3, 4)),
    "christmas_eve": ("Christmas Eve", "🎄", ("fixed", 12, 24)),
    "christmas": ("Christmas", "🎁", ("fixed", 12, 25)),
    "new_years_eve": ("New Year's Eve", "🥂", ("fixed", 12, 31)),
}

# Every holiday by key, from every set
HOLIDAYS = {**US_HOLIDAYS}


def easter(year):
    """Western Easter Sunday (the anonymous Gregorian algorithm)."""
    a = year % 19
    b, c = divmod(year, 100)
    d, e = divmod(b, 4)
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i, k = divmod(c, 4)
    l = (32 + 2 * e + 2 * i - h - k) % 7  # noqa: E741
    m = (a + 11 * h + 22 * l) // 451
    month, day = divmod(h + l - 7 * m + 114, 31)
    return date(year, month, day + 1)


def nth_weekday(year, month, weekday, n):
    """The nth `weekday` (Monday = 0) of the month; n = -1 is the last."""
    if n == -1:
        last = date(year, month, calendar.monthrange(year, month)[1])
        return last - timedelta(days=(last.weekday() - weekday) % 7)
    first = date(year, month, 1)
    return first + timedelta(days=(weekday - first.weekday()) % 7 + 7 * (n - 1))


def date_in(rule, year):
    kind = rule[0]
    if kind == "fixed":
        return date(year, rule[1], rule[2])
    if kind == "nth":
        return nth_weekday(year, rule[1], rule[2], rule[3])
    if kind == "easter":
        return easter(year)
    raise ValueError(f"Unknown holiday rule {rule!r}")


def describe(rule):
    """When the holiday falls, in words: "4th Thursday of November", "December 25", "Easter Sunday"."""
    kind = rule[0]
    if kind == "fixed":
        return f"{calendar.month_name[rule[1]]} {rule[2]}"
    if kind == "nth":
        return f"{ORDINALS[rule[3]]} {WEEKDAYS[rule[2]]} of {calendar.month_name[rule[1]]}"
    return "Easter Sunday"


def same_day_in(year, month, day):
    """month/day in another year; Feb 29 falls on Feb 28 in a year without one."""
    if month == 2 and day == 29 and not calendar.isleap(year):
        return date(year, 2, 28)
    return date(year, month, day)


def next_yearly(today, date_for_year):
    """The first date on or after today that date_for_year(year) gives, this year or next."""
    for year in (today.year, today.year + 1):
        d = date_for_year(year)
        if d >= today:
            return d
    return None
