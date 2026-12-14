"""
Repeat rules for events made in the calendar: build and read the rule text, and list the dates it covers.

The rule text follows RFC 5545 (RRULE) for the parts the event form offers: a frequency, an interval,
weekdays for weekly rules, and an end (never, on a date, or after a number of times). The one difference is
that UNTIL is kept as the local calendar date it is meant for (YYYYMMDD) rather than a UTC time.

Nothing here knows about providers or the database, so any provider can use it.
"""

from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

FREQS = ("daily", "weekly", "monthly", "yearly")
WEEKDAYS = ("MO", "TU", "WE", "TH", "FR", "SA", "SU")
MAX_INTERVAL = 99
MAX_COUNT = 1000
# Stops a rule that can never produce another date (a day that doesn't exist) from looping forever
MAX_PERIODS = 20000


class RuleError(ValueError):
    """The repeat settings aren't valid. The message is meant for the user."""


def zone(name):
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError, TypeError, KeyError):
        raise RuleError("Unknown time zone for the repeat")


def build_rule(spec, start_date):
    """Checks the repeat settings the form sends and returns (rule text, normalized spec).
    spec: {freq, interval?, weekdays?, ends?: {type: never|on|after, date?, count?}}"""
    if not isinstance(spec, dict):
        raise RuleError("recurrence must be an object")
    freq = spec.get("freq")
    if freq not in FREQS:
        raise RuleError("Choose how often the event repeats")
    interval = spec.get("interval", 1)
    if isinstance(interval, bool) or not isinstance(interval, int) or not 1 <= interval <= MAX_INTERVAL:
        raise RuleError(f"The repeat interval must be a whole number from 1 to {MAX_INTERVAL}")

    weekdays = None
    if freq == "weekly":
        raw = spec.get("weekdays") or [WEEKDAYS[start_date.weekday()]]
        if not isinstance(raw, list) or not raw or any(d not in WEEKDAYS for d in raw):
            raise RuleError("Choose at least one day of the week")
        weekdays = sorted(set(raw), key=WEEKDAYS.index)

    ends = spec.get("ends") or {"type": "never"}
    kind = ends.get("type") if isinstance(ends, dict) else None
    norm_ends = {"type": "never"}
    if kind == "after":
        count = ends.get("count")
        if isinstance(count, bool) or not isinstance(count, int) or not 1 <= count <= MAX_COUNT:
            raise RuleError(f"The number of times must be a whole number from 1 to {MAX_COUNT}")
        norm_ends = {"type": "after", "count": count}
    elif kind == "on":
        try:
            until = date.fromisoformat(str(ends.get("date"))[:10])
        except ValueError:
            raise RuleError("Choose the date the repeat ends")
        if until < start_date:
            raise RuleError("The repeat can't end before the event starts")
        norm_ends = {"type": "on", "date": until.isoformat()}
    elif kind not in (None, "never"):
        raise RuleError("Choose when the repeat ends")

    normalized = {"freq": freq, "interval": interval, "ends": norm_ends}
    if weekdays:
        normalized["weekdays"] = weekdays
    return rule_text(normalized), normalized


def rule_text(spec):
    """The rule text for settings that have already been checked."""
    parts = [f"FREQ={spec['freq'].upper()}", f"INTERVAL={spec['interval']}"]
    if spec.get("weekdays"):
        parts.append("BYDAY=" + ",".join(spec["weekdays"]))
    ends = spec["ends"]
    if ends["type"] == "after":
        parts.append(f"COUNT={ends['count']}")
    elif ends["type"] == "on":
        parts.append("UNTIL=" + ends["date"].replace("-", ""))
    return ";".join(parts)


def parse_rule(rule):
    """The settings a rule text stands for, in the shape build_rule takes."""
    fields = dict(p.split("=", 1) for p in rule.split(";") if "=" in p)
    spec = {"freq": fields["FREQ"].lower(), "interval": int(fields.get("INTERVAL", 1)), "ends": {"type": "never"}}
    if "BYDAY" in fields:
        spec["weekdays"] = fields["BYDAY"].split(",")
    if "COUNT" in fields:
        spec["ends"] = {"type": "after", "count": int(fields["COUNT"])}
    elif "UNTIL" in fields:
        u = fields["UNTIL"]
        spec["ends"] = {"type": "on", "date": f"{u[:4]}-{u[4:6]}-{u[6:8]}"}
    return spec


def end_before(rule, day):
    """The rule cut short so its last occurrence is before `day`. Used for 'this and following'."""
    spec = parse_rule(rule)
    spec["ends"] = {"type": "on", "date": (day - timedelta(days=1)).isoformat()}
    return rule_text(spec)


def _dates(spec, start):
    """Every date the rule covers, in order, from its start."""
    freq, interval = spec["freq"], spec["interval"]
    if freq == "daily":
        for k in range(MAX_PERIODS):
            yield start + timedelta(days=k * interval)
    elif freq == "weekly":
        days = sorted(WEEKDAYS.index(d) for d in spec["weekdays"])
        monday = start - timedelta(days=start.weekday())
        for k in range(MAX_PERIODS):
            week = monday + timedelta(weeks=k * interval)
            for d in days:
                day = week + timedelta(days=d)
                if day >= start:
                    yield day
    elif freq == "monthly":
        for k in range(MAX_PERIODS):
            months = start.month - 1 + k * interval
            year, month = start.year + months // 12, months % 12 + 1
            if year > 9999:
                return
            try:
                yield date(year, month, start.day)
            except ValueError:
                continue  # a month without that day (the 31st) is skipped
    else:
        for k in range(MAX_PERIODS):
            year = start.year + k * interval
            if year > 9999:
                return
            try:
                yield date(year, start.month, start.day)
            except ValueError:
                continue  # Feb 29 in a year that has none


def occurrences(rule, first_start, all_day, until_date):
    """The occurrences of a rule up to and including `until_date`, in order.
    first_start is a naive local datetime (timed events) or a date (all-day). Yields the same kind.
    A rule with a count counts from the first occurrence, whatever has been deleted since."""
    spec = parse_rule(rule)
    start = first_start if all_day else first_start.date()
    tod = None if all_day else first_start.time()
    ends = spec["ends"]
    stop = date.fromisoformat(ends["date"]) if ends["type"] == "on" else None
    count = ends.get("count") if ends["type"] == "after" else None
    emitted = 0
    for day in _dates(spec, start):
        if (stop and day > stop) or day > until_date or (count is not None and emitted >= count):
            return
        emitted += 1
        yield day if all_day else datetime.combine(day, tod)


def key_of(occurrence):
    """A stable text key for an occurrence: its local date. A series has one occurrence a day at most, and
    keying on the date alone means changing the time of day doesn't change which occurrence is which."""
    return (occurrence.date() if isinstance(occurrence, datetime) else occurrence).isoformat()


def key_date(key):
    return date.fromisoformat(key[:10])


def to_utc(local_naive, tz):
    """A naive local datetime in `tz` as an aware UTC one."""
    return local_naive.replace(tzinfo=tz).astimezone(timezone.utc)


def utc_text(moment):
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")


def times_for(occurrence, all_day, duration, tz):
    """(start, end) text for one occurrence, in the form events are stored: UTC for timed events, dates with an
    exclusive end for all-day ones. `duration` is minutes, or days for an all-day event."""
    if all_day:
        return occurrence.isoformat(), (occurrence + timedelta(days=duration)).isoformat()
    start = to_utc(occurrence, tz)
    return utc_text(start), utc_text(start + timedelta(minutes=duration))


def today_in(tz):
    return datetime.now(tz).date()
