"""
MCP server that lets Hermes (the AI assistant) hand events it finds to the Highlight calendar.

Hermes starts it itself (stdio) inside its own container, so it can read the photos Hermes receives by email or chat:
Hermes saves those under /opt/data and tells the model "[User sent an image: <path>]".

Every tool here only puts events on the "To review" list (pending_events in the app). Nothing goes on the calendar
until a person checks it in the app, so a mistaken read or a hostile email can at worst add something to dismiss.

Settings (environment, set in Hermes' config.yaml under mcp_servers.highlight-calendar.env):
    HIGHLIGHT_URL         the calendar app. Default http://host.docker.internal:5000 (Flask on the same PC as
                          Docker); on the Pi use its address, e.g. http://192.168.1.144:5000
    HIGHLIGHT_IMAGE_DIRS  folders photos may be read from, comma-separated. Default: Hermes' image caches.

Runs on the Python in Hermes' image, which has what it needs (mcp 2, requests, Pillow, pillow-heif).
"""

import base64
import io
import os
from datetime import datetime
from pathlib import Path
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import requests
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from PIL import Image, ImageOps, UnidentifiedImageError

try:  # iPhone photos (HEIC)
    import pillow_heif

    pillow_heif.register_heif_opener()
except ImportError:
    pass

HIGHLIGHT_URL = os.environ.get("HIGHLIGHT_URL", "http://host.docker.internal:5000").rstrip("/")
IMAGE_DIRS = [
    Path(p.strip()).resolve()
    for p in os.environ.get("HIGHLIGHT_IMAGE_DIRS", "/opt/data/cache,/opt/data/image_cache").split(",")
    if p.strip()
]
MAX_FILE_BYTES = 30 * 1024 * 1024
# The app reads photos at this size: smaller is faster, and text still reads well
MAX_SIDE = 1280
# The app waits up to 100s for the AI (the model may have to load first)
SCAN_TIMEOUT = 115
API_TIMEOUT = 15

server = MCPServer(
    name="highlight-calendar",
    instructions=(
        "Tools for the household's Highlight calendar. When someone sends a photo, flyer, screenshot or "
        "invitation for an event, call read_events_from_image with the image's path (from '[User sent an image: "
        "...]'). When they describe an event in words, call add_event_for_review once per event (use "
        "calendar_today to work out dates like 'next Friday'). These tools never put anything on the calendar: "
        "events wait in the Highlight app under 'To review' until a person checks them. Afterwards, tell the "
        "sender what was found and that it is waiting for review. Don't make up details the message doesn't give.\n"
        "Profiles: an email's subject may list who the events are for, as names separated by commas (e.g. "
        "'Emma, Jack'). Pass those names as `profiles`, exactly as written. The calendar matches them to its "
        "profiles, forgiving small typos; if a tool says it took a name as a typo of a profile's, or that some names "
        "weren't recognised, tell the sender. A subject that isn't "
        "a list of names (e.g. 'Soccer flyer') is not profiles."
    ),
)


class CalendarError(ToolError):
    """Something to tell the user (and the model), worded for them. A ToolError's message reaches the model; any
    other exception becomes a bare "Error executing tool"."""


def _call(method, path, *, timeout=API_TIMEOUT, **kwargs):
    url = f"{HIGHLIGHT_URL}{path}"
    try:
        response = requests.request(method, url, timeout=timeout, **kwargs)
    except requests.ConnectionError:
        raise CalendarError(f"Can't reach the Highlight calendar at {HIGHLIGHT_URL}. Is it running?")
    except requests.Timeout:
        raise CalendarError("The Highlight calendar took too long to answer. Try again in a minute.")
    try:
        body = response.json()
    except ValueError:
        body = None
    if not response.ok:
        message = body.get("error") if isinstance(body, dict) else None
        raise CalendarError(message or f"The Highlight calendar answered {response.status_code}.")
    return body


def _checked_path(image_path):
    """The photo's real path, if it is one Hermes received. Anything else is refused, so the model can't be talked
    into sending other files from the container."""
    try:
        path = Path(image_path).expanduser().resolve(strict=True)
    except (OSError, RuntimeError):
        raise CalendarError(f"There's no file at {image_path}.")
    if not any(path.is_relative_to(d) for d in IMAGE_DIRS):
        raise CalendarError("Only photos that were sent to you can be read.")
    if not path.is_file():
        raise CalendarError(f"{image_path} isn't a file.")
    if path.stat().st_size > MAX_FILE_BYTES:
        raise CalendarError("That photo is too large.")
    return path


def _as_jpeg(path):
    """The photo as a JPEG at most MAX_SIDE pixels on its long side, turned the way the camera held it."""
    try:
        with Image.open(path) as img:
            img = ImageOps.exif_transpose(img)
            img.thumbnail((MAX_SIDE, MAX_SIDE))
            if img.mode != "RGB":
                # Transparent parts become white rather than black
                rgba = img.convert("RGBA")
                img = Image.new("RGB", rgba.size, "white")
                img.paste(rgba, mask=rgba.getchannel("A"))
            out = io.BytesIO()
            img.save(out, "JPEG", quality=85)
            return out.getvalue()
    except (UnidentifiedImageError, OSError):
        raise CalendarError("That file isn't a picture that can be read.")


def _profile_names():
    """Profile id -> name. Best effort: only used to word replies."""
    try:
        return {p["id"]: p["name"] for p in _call("GET", "/api/profiles")}
    except CalendarError:
        return {}


def _describe(event, names=None):
    """One line per event, for the model to pass on."""
    when = event["date"]
    if event.get("end_date"):
        when += f" to {event['end_date']}"
    if event.get("start_time"):
        when += f" {event['start_time']}"
        if event.get("end_time"):
            when += f"-{event['end_time']}"
    else:
        when += " (all day)"
    line = f"- {event['title']}: {when}"
    if event.get("location"):
        line += f", at {event['location']}"
    if event.get("profile_ids") and names is not None:
        line += f" (for {', '.join(names.get(i, '?') for i in event['profile_ids'])})"
    return line


def _report(heading, answer):
    """The saved events, who they are for, names taken as typos, and any that matched no one."""
    names = _profile_names()
    text = heading + "\n" + "\n".join(_describe(e, names) for e in answer["events"])
    if answer.get("corrected_profiles"):
        text += "\nTaken as typos: " + ", ".join(
            f"'{c['typed']}' as {c['profile']}" for c in answer["corrected_profiles"]
        ) + "."
    if answer.get("unknown_profiles"):
        known = ", ".join(sorted(names.values(), key=str.casefold)) or "none set up yet"
        text += (
            f"\nThese names didn't match a profile, so the events aren't for them: "
            f"{', '.join(answer['unknown_profiles'])}. The profiles are: {known}."
        )
    return text


def _source(channel, sender, profiles):
    return {"source": channel, "source_detail": sender or None, "profiles": profiles or []}


@server.tool()
def read_events_from_image(
    image_path: str,
    sender: str | None = None,
    channel: Literal["email", "chat"] = "email",
    profiles: list[str] | str | None = None,
) -> str:
    """Find the events in a photo (a flyer, invitation, ticket, school calendar, screenshot...) and put them on the
    Highlight calendar's "To review" list. Nothing is added to the calendar itself until a person approves it.

    Args:
        image_path: Where the photo is, from "[User sent an image: <path>]".
        sender: Who sent it, e.g. "Sam <sam@example.com>". Shown next to the events in the app.
        channel: How it arrived: "email" or "chat".
        profiles: Who the events are for: the names listed in the email's subject, e.g. ["Emma", "Jack"] (a comma-separated string also works).
    """
    jpeg = _as_jpeg(_checked_path(image_path))
    body = {"image": base64.b64encode(jpeg).decode("ascii"), **_source(channel, sender, profiles)}
    answer = _call("POST", "/api/events/from-image", json=body, timeout=SCAN_TIMEOUT)
    if not answer["events"]:
        return "No events were found in that photo. Nothing was added."
    count = len(answer["events"])
    return _report(f"Found {count} event(s), now waiting in the Highlight app under To review:", answer)


@server.tool()
def add_event_for_review(
    title: str,
    date: str,
    start_time: str | None = None,
    end_time: str | None = None,
    end_date: str | None = None,
    location: str | None = None,
    notes: str | None = None,
    sender: str | None = None,
    channel: Literal["email", "chat"] = "email",
    profiles: list[str] | str | None = None,
) -> str:
    """Put one event described in a message on the Highlight calendar's "To review" list. Nothing is added to the
    calendar itself until a person approves it. Call once per event.

    Args:
        title: Short, as it should read on the calendar, e.g. "Dinner at Joe's".
        date: The day it is on, as YYYY-MM-DD. Use calendar_today for "tomorrow", "next Friday" and the like.
        start_time: 24-hour HH:MM. Leave out for an all-day event.
        end_time: 24-hour HH:MM, if known.
        end_date: YYYY-MM-DD, only for an event over several days.
        location: Where it is, if given.
        notes: Other useful details from the message, in a sentence or two.
        sender: Who sent it, e.g. "Sam <sam@example.com>".
        channel: How it arrived: "email" or "chat".
        profiles: Who the event is for: the names listed in the email's subject, e.g. ["Emma", "Jack"] (a comma-separated string also works).
    """
    body = {
        "title": title,
        "date": date,
        "start_time": start_time,
        "end_time": end_time,
        "end_date": end_date,
        "location": location,
        "notes": notes,
        **_source(channel, sender, profiles),
    }
    return _report("Waiting in the Highlight app under To review:", _call("POST", "/api/pending-events", json=body))


@server.tool()
def list_events_for_review() -> str:
    """The events waiting on the Highlight calendar's "To review" list, newest first."""
    events = _call("GET", "/api/pending-events")
    if not events:
        return "Nothing is waiting for review."
    names = _profile_names()
    return f"{len(events)} event(s) waiting for review:\n" + "\n".join(_describe(e, names) for e in events)


@server.tool()
def list_profiles() -> str:
    """The household's profiles (the people events can be for), by name."""
    names = sorted(_profile_names().values(), key=str.casefold)
    return "Profiles: " + ", ".join(names) if names else "No profiles are set up yet."


@server.tool()
def calendar_today() -> str:
    """Today's date and weekday where the calendar is, for working out dates like "next Friday"."""
    zone_name = (_call("GET", "/api/settings/time") or {}).get("time_zone") or ""
    try:
        now = datetime.now(ZoneInfo(zone_name)) if zone_name else datetime.now()
    except (ZoneInfoNotFoundError, ValueError):
        now = datetime.now()
    return f"Today is {now:%A}, {now:%Y-%m-%d}" + (f" ({zone_name})" if zone_name else "")


if __name__ == "__main__":
    server.run()  # stdio: Hermes starts it and talks to it over stdin/stdout
