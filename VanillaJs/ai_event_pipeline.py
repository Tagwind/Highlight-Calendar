"""
Turns a photo (a flyer, invitation, ticket, a page of a calendar...) into draft calendar events, using a vision
model on Ollama. Drafts are only suggestions: nothing is saved here, the user checks each one in the event form.

One call to one model: the image and the prompt go in, and Ollama's `format` (a JSON schema) makes the answer
come back as JSON in the shape below. The answer is then checked field by field, since a model can still put a
bad date in a well-formed string.

Settings, from .env:
    OLLAMA_URL           where Ollama listens. Default http://localhost:11434 (Ollama on this machine).
                         On the Pi, point it at the PC running Ollama, e.g. http://192.168.1.20:11434
    OLLAMA_VISION_MODEL  a model with vision. Default qwen3.5:9b
"""

import base64
import json
import logging
import os
import re
from datetime import date

import requests

logger = logging.getLogger(__name__)

DEFAULT_OLLAMA_URL = "http://localhost:11434"
DEFAULT_MODEL = "qwen3.5:9b"
# 8k fits the image, the prompt and the answer, and keeps a 9B model wholly on an 8GB card (a bigger context spills
# onto the CPU and runs several times slower). Asking for it per request leaves Ollama's own default alone for
# other users of the same server (Hermes needs a long one).
NUM_CTX = 8192
# Loading the model onto the GPU first can take ~30s. Kept under gunicorn's 120s worker timeout (gunicorn.conf.py).
TIMEOUT_SECONDS = 100
# Most events taken from one photo: a month on a wall calendar fits, a runaway answer doesn't
MAX_EVENTS = 60

_TIME = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")

EVENTS_SCHEMA = {
    "type": "object",
    "properties": {
        "events": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "title": {"type": "string"},
                    "date": {"type": "string", "description": "YYYY-MM-DD"},
                    "end_date": {"type": ["string", "null"], "description": "YYYY-MM-DD, only for multi-day events"},
                    "start_time": {"type": ["string", "null"], "description": "HH:MM, 24-hour"},
                    "end_time": {"type": ["string", "null"], "description": "HH:MM, 24-hour"},
                    "location": {"type": ["string", "null"]},
                    "notes": {"type": ["string", "null"]},
                },
                "required": ["title", "date", "end_date", "start_time", "end_time", "location", "notes"],
            },
        }
    },
    "required": ["events"],
}


class AiError(Exception):
    """Something the user should be told. `status` says what went wrong as an HTTP status (502 a bad answer, 503 no
    Ollama, 504 too slow); answer with `http_status`."""

    def __init__(self, message, status):
        super().__init__(message)
        self.status = status

    @property
    def http_status(self):
        """The status to answer with. The app takes 502-504 to mean the calendar server itself can't be reached and
        shows that instead of the message, so those are sent as a 500, which it reports with the message."""
        return 500 if 502 <= self.status <= 504 else self.status


def ollama_url():
    return os.environ.get("OLLAMA_URL", DEFAULT_OLLAMA_URL).rstrip("/")


def vision_model():
    return os.environ.get("OLLAMA_VISION_MODEL", DEFAULT_MODEL)


def _prompt(today):
    return (
        f"Today is {today.isoformat()} ({today.strftime('%A')}).\n"
        "Find every calendar event in this image. It may be a single flyer, poster, invitation or ticket, or a "
        "calendar, schedule or planner page with many events: list every one of them, none skipped.\n"
        "- title: short and clear, the way it would read on a calendar.\n"
        "- date: YYYY-MM-DD. When the year isn't shown, pick the year whose date falls on the weekday shown, if "
        "one is; otherwise the next time that date comes on or after today.\n"
        "- end_date: only when the event runs over several days, else null.\n"
        "- start_time / end_time: 24-hour HH:MM. null when not shown (an all-day event).\n"
        "- location: the venue or address, else null.\n"
        "- notes: other useful details (what to bring, prices, RSVP, contact) in a sentence or two, else null.\n"
        "Only use what the image shows. If there is no event in it, return an empty list."
    )


def _iso_date(value):
    try:
        return date.fromisoformat(value).isoformat() if isinstance(value, str) else None
    except ValueError:
        return None


def _time(value):
    if not isinstance(value, str):
        return None
    value = value.strip()
    if re.fullmatch(r"\d:\d\d", value):
        value = "0" + value
    return value if _TIME.match(value) else None


def _text(value, limit):
    if not isinstance(value, str):
        return None
    value = " ".join(value.split())
    return value[:limit] or None


def clean_events(raw):
    """The model's answer as a list of drafts. Entries without a title or a real date are dropped, a bad time
    becomes null (all-day), and an end that is not after the start is left off."""
    items = raw.get("events") if isinstance(raw, dict) else None
    if not isinstance(items, list):
        raise AiError("The AI's answer wasn't in the expected shape. Try again.", 502)
    drafts = []
    for item in items[:MAX_EVENTS]:
        if not isinstance(item, dict):
            continue
        title = _text(item.get("title"), 200)
        day = _iso_date(item.get("date"))
        if not title or not day:
            continue
        end_day = _iso_date(item.get("end_date"))
        if end_day and end_day <= day:
            end_day = None
        start = _time(item.get("start_time"))
        end = _time(item.get("end_time")) if start else None
        if end and not end_day and end <= start:
            end = None
        drafts.append({
            "title": title,
            "date": day,
            "end_date": end_day,
            "start_time": start,
            "end_time": end,
            "location": _text(item.get("location"), 300),
            "notes": _text(item.get("notes"), 1000),
        })
    return drafts


def ask_ollama(prompt, schema, image_bytes=None, *, what="the photo"):
    """The model's answer to one prompt (with an optional JPEG or PNG image), as the JSON object `schema` describes.
    `what` names what it was reading, for the messages. Raises AiError for anything the user should see.
    Shared with recipe_import.py."""
    url = f"{ollama_url()}/api/chat"
    message = {"role": "user", "content": prompt}
    if image_bytes is not None:
        message["images"] = [base64.b64encode(image_bytes).decode("ascii")]
    payload = {
        "model": vision_model(),
        "stream": False,
        "think": False,  # reasoning first makes it several times slower, and reading a flyer doesn't need it
        "format": schema,
        "options": {"num_ctx": NUM_CTX, "temperature": 0},
        "messages": [message],
    }
    try:
        response = requests.post(url, json=payload, timeout=TIMEOUT_SECONDS)
    except requests.ConnectionError:
        logger.warning("Ollama unreachable at %s", url)
        raise AiError(f"Couldn't reach Ollama at {ollama_url()}. Check that the computer running it is on "
                      "and its container is started.", 503)
    except requests.Timeout:
        raise AiError(f"The AI took too long to read {what}. Try again: the first try after a break is "
                      "slower while the model loads.", 504)
    if response.status_code == 404:
        raise AiError(f"Ollama doesn't have the model {vision_model()}. Pull it with "
                      f"'ollama pull {vision_model()}', or set OLLAMA_VISION_MODEL.", 503)
    if not response.ok:
        logger.warning("Ollama answered %s: %s", response.status_code, response.text[:500])
        raise AiError(f"The AI couldn't read {what}. The details are in the server's log.", 502)
    try:
        return json.loads(response.json()["message"]["content"])
    except (ValueError, KeyError, TypeError):
        logger.warning("Ollama's answer wasn't JSON: %s", response.text[:500])
        raise AiError("The AI's answer couldn't be read. Try again.", 502)


def extract_events(image_bytes, today=None):
    """Draft events found in a JPEG or PNG image. Raises AiError for anything the user should see."""
    today = today or date.today()
    return clean_events(ask_ollama(_prompt(today), EVENTS_SCHEMA, image_bytes))
