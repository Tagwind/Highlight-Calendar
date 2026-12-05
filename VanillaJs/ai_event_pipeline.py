"""
Two-stage local pipeline that turns a photo into a draft calendar event.

Stage 1 (vision):   llava:7b   reads the image, describes any event info
Stage 2 (structure): llama3.2:3b  turns that description into strict JSON

Models are loaded/unloaded sequentially (keep_alive: 0) so only one is
resident in RAM at a time -- keeps this workable on an 8GB Pi 5.

Requires Ollama running locally with both models pulled:
    ollama pull llava:7b
    ollama pull llama3.2:3b
"""

import base64
import json
from datetime import date
from pathlib import Path
from typing import Optional

import requests

OLLAMA_URL = "http://localhost:11434/api/generate"
VISION_MODEL = "llava:7b"
TEXT_MODEL = "llama3.2:3b"

EVENT_SCHEMA_KEYS = ["title", "date", "start_time", "end_time", "location", "notes"]

VISION_PROMPT = (
    "Look at this image and extract any information relevant to calendar "
    "events: dates, times, event names/titles, locations or venues, and any "
    "other relevant notes (e.g. 'bring ID', 'RSVP required'). This could be "
    "a flyer, poster, ticket, invitation, whiteboard, or handwritten note -- "
    "or it could be a calendar or schedule grid showing MANY separate "
    "events across different days/times (a wall calendar, a printed "
    "schedule, a planner page, a monthly grid, etc.).\n\n"
    "If this is a calendar/schedule with multiple entries, go cell by cell "
    "or row by row and describe EVERY individual event you can see, "
    "including which day/date each one is on -- do not summarize or skip "
    "any. If it's a single flyer/poster for one event, just describe that "
    "one event. Describe exactly what text and event details you see for "
    "each entry. If you're unsure about a date or time for a given entry, "
    "say so explicitly rather than guessing, but still list the entry."
)


def _ollama_generate(model: str, prompt: str, image_b64: Optional[str] = None) -> str:
    payload = {
        "model": model,
        "prompt": prompt,
        "stream": False,
        "keep_alive": 0,  # unload immediately after this call frees RAM for the next model
    }
    if image_b64:
        payload["images"] = [image_b64]

    response = requests.post(OLLAMA_URL, json=payload, timeout=120)
    response.raise_for_status()
    return response.json()["response"]


def describe_image(image_path: Path) -> str:
    image_b64 = base64.b64encode(image_path.read_bytes()).decode("utf-8")
    return _ollama_generate(VISION_MODEL, VISION_PROMPT, image_b64=image_b64)


def structure_events(description: str, reference_date: Optional[date] = None) -> list[dict]:
    """
    Turns the vision description into a LIST of events. Works for both a
    single-event flyer (list of length 1) and a multi-event calendar/
    schedule photo (list of many).
    """
    reference_date = reference_date or date.today()

    structuring_prompt = f"""Today's date is {reference_date.isoformat()} ({reference_date.strftime('%A')}).

Given this description of an image, extract EVERY distinct calendar event
mentioned -- there may be just one (a flyer/poster) or many (a calendar
grid, weekly schedule, or planner page). Respond with ONLY a JSON object --
no preamble, no markdown fences, no explanation. Use this exact schema:

{{
  "events": [
    {{
      "title": "string",
      "date": "YYYY-MM-DD",
      "start_time": "HH:MM or null",
      "end_time": "HH:MM or null",
      "location": "string or null",
      "notes": "string or null"
    }}
  ]
}}

Rules:
- Include one object per distinct event. Do not merge separate events
  together, and do not drop any that were mentioned.
- Resolve relative/partial dates (e.g. "this Saturday", "the 14th" with no
  month) against today's date above and against the month/year context in
  the description if given.
- If a field genuinely cannot be determined for a given event, use null --
  do not invent values.
- If the description only contains one event, still return it inside the
  "events" array as a single-item list.

Image description:
{description}

JSON:"""

    raw = _ollama_generate(TEXT_MODEL, structuring_prompt)
    return _parse_events_response(raw)


def _parse_events_response(raw: str) -> list[dict]:
    cleaned = raw.strip().strip("`")
    if cleaned.lower().startswith("json"):
        cleaned = cleaned[4:].strip()

    try:
        parsed = json.loads(cleaned)
    except json.JSONDecodeError:
        # Model occasionally wraps JSON in prose despite instructions --
        # fall back to grabbing the first {...} block.
        start, end = cleaned.find("{"), cleaned.rfind("}")
        if start == -1 or end == -1:
            raise ValueError(f"Could not parse JSON from model output: {raw!r}")
        parsed = json.loads(cleaned[start : end + 1])

    events = parsed.get("events", [])
    if not isinstance(events, list):
        raise ValueError(f"Expected 'events' to be a list, got: {events!r}")

    normalized = []
    for event in events:
        for key in EVENT_SCHEMA_KEYS:
            event.setdefault(key, None)
        normalized.append({k: event[k] for k in EVENT_SCHEMA_KEYS})

    return normalized


def extract_events_from_image(image_path: Path, reference_date: Optional[date] = None) -> list[dict]:
    """
    Full pipeline: image -> vision description -> list of structured
    event JSON objects. Handles both a single flyer and a multi-event
    calendar/schedule photo -- the length of the returned list depends
    on what's actually in the image.
    """
    description = describe_image(image_path)
    events = structure_events(description, reference_date=reference_date)
    for event in events:
        event["_source_description"] = description  # shared context for the confirm-card UI / debugging
    return events