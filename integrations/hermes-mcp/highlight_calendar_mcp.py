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
    HERMES_STATE_DB       Hermes' session store, read for the subject and sender of the email being answered.
                          Default /opt/data/state.db.

Runs on the Python in Hermes' image, which has what it needs (mcp 2, requests, Pillow, pillow-heif).
"""

import base64
import io
import os
import re
import sqlite3
import time
from datetime import datetime
from pathlib import Path
from typing import Literal, Required, TypedDict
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
# Most names a subject may list, and how long each may be (the calendar's own limits, pending_events.py)
MAX_SUBJECT_NAMES = 20
MAX_SUBJECT_NAME_LENGTH = 60
HERMES_STATE_DB = os.environ.get("HERMES_STATE_DB", "/opt/data/state.db")
# How far back to look for the email a text event came from (a turn with a cold model can take minutes)
EMAIL_LOOKBACK_SECONDS = 30 * 60
# Hermes' email plugin starts the message with this line when the email has a subject (not for "Re:" replies)
_SUBJECT_LINE = re.compile(r"\A\[Subject: (.*)\]\n")
# "Re:", "Fwd:", "FW:", repeated ("Fwd: Re: Emma")
_REPLY_PREFIXES = re.compile(r"^(?:(?:re|fwd?)\s*:\s*)+", re.IGNORECASE)

server = MCPServer(
    name="highlight-calendar",
    instructions=(
        "Tools for the household's Highlight calendar. When someone sends a photo, flyer, screenshot or "
        "invitation for an event, call read_events_from_image with the image's path (from '[User sent an image: "
        "...]'). When they describe an event in words, call add_event_for_review once per event (use "
        "calendar_today to work out dates like 'next Friday'). These tools never put anything on the calendar: "
        "events wait in the Highlight app under 'To review' until a person checks them there. Don't make up "
        "details the message doesn't give.\n"
        "Your reply: a short summary of what was added to the review list (each event's title, date, time, place "
        "and who it is for, as the tool reported them), then one line saying they are waiting in the Highlight app "
        "under 'To review'. That is the whole reply. You cannot approve events or put them on the calendar, so "
        "never ask the sender to confirm or approve them, and don't offer to. If the sender asks you to approve, "
        "add or change events on the calendar, say that is done in the Highlight app.\n"
        "Who the events are for comes from the email's subject, which the tools read from the email themselves: "
        "don't ask about it and don't guess it. If the tool's answer says names were taken as typos or weren't "
        "recognised, or that the subject names no profile, say so in the summary.\n"
        "A 'Plan meals' request from the Highlight app names a request number: call get_meal_plan_request with it, "
        "then suggest_meals once with a pick for every empty meal it lists (or report_meal_plan_problem if you "
        "can't). The picks only become suggestions the household keeps or removes in the app."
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
        message = message or f"The Highlight calendar answered {response.status_code}."
        # Meal picks that were refused, each with why (suggest_meals)
        for skipped in (body.get("skipped") or []) if isinstance(body, dict) else []:
            meal = skipped.get("meal") if isinstance(skipped.get("meal"), dict) else {}
            message += f"\n- {meal.get('date')} {meal.get('slot')}: {skipped.get('reason')}"
        raise CalendarError(message)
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


def _subject_names(subject):
    """The names an email subject may list ("Emma, Jack"), for the calendar to match to its profiles. Forwarding
    prefixes are dropped. A subject that can't be a list of names (too many parts, or long ones: a sentence) gives
    none, rather than a request the calendar would refuse."""
    subject = _REPLY_PREFIXES.sub("", " ".join((subject or "").split()))
    parts = [p.strip() for p in subject.split(",") if p.strip()]
    if not parts or len(parts) > MAX_SUBJECT_NAMES or any(len(p) > MAX_SUBJECT_NAME_LENGTH for p in parts):
        return []
    return parts


def _report(heading, answer, subject_names):
    """The saved events, who they are for, names taken as typos, and any that matched no one."""
    names = _profile_names()
    text = heading + "\n" + "\n".join(_describe(e, names) for e in answer["events"])
    if answer.get("corrected_profiles"):
        text += "\nTaken as typos: " + ", ".join(
            f"'{c['typed']}' as {c['profile']}" for c in answer["corrected_profiles"]
        ) + "."
    unknown = answer.get("unknown_profiles") or []
    if unknown and len(unknown) == len(subject_names):
        # Nothing in the subject named anyone: most likely it just describes the email ("Soccer flyer")
        text += "\nThe subject doesn't name a profile, so the events aren't marked for anyone."
    elif unknown:
        known = ", ".join(sorted(names.values(), key=str.casefold)) or "none set up yet"
        text += (
            f"\nThese names in the subject didn't match a profile, so the events aren't for them: "
            f"{', '.join(unknown)}. The profiles are: {known}."
        )
    return text


def _email_being_answered(image_path=None):
    """(subject, sender) of the email Hermes is answering, read from Hermes' own session store, or None when there
    isn't one (a chat message, or the store can't be read).

    The small model can't be trusted to copy these: it has put the subject in `sender` and made one up from the flyer.
    Hermes saves the email's message before it runs any tool, with "[Subject: ...]" as its first line when the email
    has a subject, so the tools read it there. With a photo, the email is the one that photo came in; otherwise it is
    the latest email (one household, so that is the one being answered)."""
    sql = (
        "SELECT m.content, s.display_name, s.chat_id FROM messages m JOIN sessions s ON s.id = m.session_id "
        "WHERE m.role = 'user' AND s.source = 'email' AND "
    )
    if image_path:
        sql += "(instr(m.content, ?) > 0 OR instr(m.content, ?) > 0)"
        args = [str(image_path), str(Path(image_path).resolve())]
    else:
        sql += "m.timestamp > ?"
        args = [time.time() - EMAIL_LOOKBACK_SECONDS]
    try:
        db = sqlite3.connect(f"file:{HERMES_STATE_DB}?mode=ro", uri=True, timeout=5)
        try:
            row = db.execute(sql + " ORDER BY m.id DESC LIMIT 1", args).fetchone()
        finally:
            db.close()
    except sqlite3.Error:
        return None
    if row is None:
        return None
    content, name, address = row
    match = _SUBJECT_LINE.match(content or "")
    return (match.group(1) if match else ""), (name or address or None)


def _who_sent(channel, subject, sender, image_path=None):
    """(subject, sender), from the email itself when there is one; the model's word only when there isn't."""
    found = _email_being_answered(image_path) if channel == "email" or image_path else None
    if found is None:
        return subject, sender
    return found[0], found[1] or sender


def _source(channel, sender, subject_names):
    return {"source": channel, "source_detail": sender or None, "profiles": subject_names}


@server.tool()
def read_events_from_image(
    image_path: str,
    subject: str = "",
    sender: str | None = None,
    channel: Literal["email", "chat"] = "email",
) -> str:
    """Find the events in a photo (a flyer, invitation, ticket, school calendar, screenshot...) and put them on the
    Highlight calendar's "To review" list. Nothing is added to the calendar itself until a person approves it.

    Args:
        image_path: Where the photo is, from "[Image attached at: <path>]" or "[User sent an image: <path>]".
        subject: Leave out: the tool reads the subject from the email itself.
        sender: Leave out for email (the tool reads it from the email). Who sent a chat message.
        channel: How it arrived: "email" or "chat".
    """
    jpeg = _as_jpeg(_checked_path(image_path))
    subject, sender = _who_sent(channel, subject, sender, image_path=image_path)
    names = _subject_names(subject)
    body = {"image": base64.b64encode(jpeg).decode("ascii"), **_source(channel, sender, names)}
    answer = _call("POST", "/api/events/from-image", json=body, timeout=SCAN_TIMEOUT)
    if not answer["events"]:
        return "No events were found in that photo. Nothing was added."
    count = len(answer["events"])
    return _report(f"Found {count} event(s), now waiting in the Highlight app under To review:", answer, names)


@server.tool()
def add_event_for_review(
    title: str,
    date: str,
    start_time: str | None = None,
    end_time: str | None = None,
    end_date: str | None = None,
    location: str | None = None,
    notes: str | None = None,
    subject: str = "",
    sender: str | None = None,
    channel: Literal["email", "chat"] = "email",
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
        subject: Leave out: the tool reads the subject from the email itself.
        sender: Leave out for email (the tool reads it from the email). Who sent a chat message.
        channel: How it arrived: "email" or "chat".
    """
    subject, sender = _who_sent(channel, subject, sender)
    names = _subject_names(subject)
    body = {
        "title": title,
        "date": date,
        "start_time": start_time,
        "end_time": end_time,
        "end_date": end_date,
        "location": location,
        "notes": notes,
        **_source(channel, sender, names),
    }
    answer = _call("POST", "/api/pending-events", json=body)
    return _report("Waiting in the Highlight app under To review:", answer, names)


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


# --- Plan with AI (the app's meals screen; blueprints/meal_plans.py) ---------------------------------------------

class MealPick(TypedDict, total=False):
    date: Required[str]
    slot: Required[Literal["breakfast", "lunch", "dinner", "snack"]]
    recipe_id: int
    title: str
    notes: str


@server.tool()
def get_meal_plan_request(plan_id: int) -> str:
    """What a "Plan meals" request from the Highlight app asks for: the empty meals to fill, the rules, the recipe
    box to choose from, and what was eaten lately. Call this first, then suggest_meals once with every pick.

    Args:
        plan_id: The request's number, from the message.
    """
    plan = _call("GET", f"/api/meal-plans/{plan_id}")
    if plan["status"] != "sent":
        return f"Request {plan_id} isn't waiting any more ({plan['status']}). Do nothing more."
    c = plan["criteria"]
    lines = [f"Meal plan request {plan_id}.", "", "Fill each of these empty meals with one pick:"]
    lines += [f"- {cell['weekday']} {cell['date']}, {cell['slot']}" for cell in plan["open_cells"]]
    lines += ["", "Rules:"]
    if c["recipes_only"]:
        lines.append("- Use only recipes from the recipe box below: give each pick its recipe_id.")
    else:
        lines.append("- Prefer recipes from the recipe box (give recipe_id). You may also suggest a dish that isn't "
                     "in it: give its title instead, a short dish name like 'Chicken stir-fry'.")
    if c["avoid_repeats"]:
        lines.append("- Don't use a recipe twice, and don't use one eaten in the recent meals below.")
    lines.append("- Match the meal: breakfast recipes for breakfast, and so on. Recipes with no section fit any.")
    if c.get("notes"):
        lines.append(f"- What the household asked for: {c['notes']}")
    lines += ["", "Recipe box (id: title [section], total time):"]
    if plan["recipes"]:
        for r in plan["recipes"]:
            line = f"- {r['id']}: {r['title']}"
            if r["category"]:
                line += f" [{r['category']}]"
            if r["minutes"]:
                line += f", {r['minutes']} min"
            lines.append(line)
    else:
        lines.append("- (empty)")
    if plan["recent_meals"]:
        lines += ["", "Recent and planned meals:"]
        lines += [f"- {m['date']} {m['slot']}: {m['title']}" for m in plan["recent_meals"]]
    return "\n".join(lines)


@server.tool()
def suggest_meals(plan_id: int, meals: list[MealPick], note: str | None = None) -> str:
    """Answer a "Plan meals" request: put your picks on the Highlight meal plan as suggestions, for the household to
    keep or remove. Call once, with every pick. Picks that break the request's rules are skipped and the reply says
    why; if none could be added, fix them and call again.

    Args:
        plan_id: The request's number.
        meals: One per empty meal: date (YYYY-MM-DD) and slot as get_meal_plan_request listed them, and recipe_id
            (a recipe from the box) or title (a new dish, only when allowed). notes: optional, a few words.
        note: Optional, one short sentence about the plan as a whole, shown in the app.
    """
    try:
        answer = _call("POST", f"/api/meal-plans/{plan_id}/suggestions", json={"meals": meals, "note": note})
    except CalendarError as exc:
        raise CalendarError(f"{exc} Check the picks against get_meal_plan_request and try again.") from None
    text = f"Added {len(answer['added'])} suggested meal(s) to the Highlight meal plan."
    if answer["skipped"]:
        text += "\nSkipped:\n" + "\n".join(
            f"- {s['meal'].get('date')} {s['meal'].get('slot')}: {s['reason']}" for s in answer["skipped"]
        )
    return text + "\nThe request is answered. Your reply isn't shown to anyone: keep it to one line."


@server.tool()
def report_meal_plan_problem(plan_id: int, message: str) -> str:
    """Say a "Plan meals" request can't be planned (e.g. no recipe fits), instead of suggest_meals. The message is
    shown in the Highlight app.

    Args:
        plan_id: The request's number.
        message: One short sentence saying why, for the household.
    """
    _call("POST", f"/api/meal-plans/{plan_id}/problem", json={"message": message})
    return "Reported. The request is closed."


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
