"""Weather from Open-Meteo (no key or login; data CC BY 4.0, which asks for a visible credit link in the app).

Every screen asks the backend, not Open-Meteo itself, so a wall display and a few phones share one upstream request
per city every CACHE_SECONDS, and backend features (reminders, emails, the AI pipeline) can read the same forecast
with get_forecast().

Answers keep Open-Meteo's WMO weather codes; turning them into words and emoji is left to the frontend.
"""

import threading
import time

import requests

GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search"
FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
TIMEOUT_SECONDS = 10
# Open-Meteo's current conditions come in 15-minute steps, so asking more often gains nothing
CACHE_SECONDS = 15 * 60
# When Open-Meteo can't be reached, a reading this old is still better than nothing
STALE_SECONDS = 6 * 60 * 60
# Open-Meteo gives up to 16
FORECAST_DAYS = 14
UNITS = ("imperial", "metric")

DAILY_FIELDS = (
    "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,"
    "wind_speed_10m_max,sunrise,sunset"
)
CURRENT_FIELDS = "temperature_2m,apparent_temperature,weather_code,is_day,relative_humidity_2m,wind_speed_10m"


class WeatherUnavailable(Exception):
    """Open-Meteo couldn't be reached or answered with an error, and there was no recent reading to fall back on."""


_cache = {}  # key -> (fetched_at monotonic, forecast dict)
_lock = threading.Lock()


def _cache_key(latitude, longitude, timezone, units):
    # About 100 m: the same city chosen twice lands on the same entry
    return (round(latitude, 3), round(longitude, 3), timezone or "auto", units)


def _at(values, i):
    return values[i] if values and i < len(values) else None


def _fetch_forecast(latitude, longitude, timezone, units):
    imperial = units == "imperial"
    params = {
        "latitude": latitude,
        "longitude": longitude,
        "current": CURRENT_FIELDS,
        "daily": DAILY_FIELDS,
        "forecast_days": FORECAST_DAYS,
        # Days are counted in the city's own time zone
        "timezone": timezone or "auto",
        "temperature_unit": "fahrenheit" if imperial else "celsius",
        "wind_speed_unit": "mph" if imperial else "kmh",
        "precipitation_unit": "inch" if imperial else "mm",
    }
    try:
        resp = requests.get(FORECAST_URL, params=params, timeout=TIMEOUT_SECONDS)
        resp.raise_for_status()
        data = resp.json()
        current = data["current"]
        daily = data["daily"]
    except (requests.RequestException, ValueError, KeyError, TypeError) as err:
        raise WeatherUnavailable(f"Weather request failed: {err}") from err

    return {
        "units": units,
        "timezone": data.get("timezone"),
        "current": {
            "temperature": current.get("temperature_2m"),
            "apparent_temperature": current.get("apparent_temperature"),
            "weather_code": current.get("weather_code"),
            "is_day": current.get("is_day") == 1,
            "humidity": current.get("relative_humidity_2m"),
            "wind_speed": current.get("wind_speed_10m"),
        },
        "daily": [
            {
                "date": day,
                "weather_code": _at(daily.get("weather_code"), i),
                "high": _at(daily.get("temperature_2m_max"), i),
                "low": _at(daily.get("temperature_2m_min"), i),
                "precipitation_chance": _at(daily.get("precipitation_probability_max"), i),
                "precipitation_sum": _at(daily.get("precipitation_sum"), i),
                "wind_speed_max": _at(daily.get("wind_speed_10m_max"), i),
                "sunrise": _at(daily.get("sunrise"), i),
                "sunset": _at(daily.get("sunset"), i),
            }
            for i, day in enumerate(daily.get("time") or [])
        ],
    }


def get_forecast(latitude, longitude, timezone=None, units="imperial"):
    """The current weather and FORECAST_DAYS days (today first) for a place, from the cache when it is fresh.

    If Open-Meteo fails, a reading up to STALE_SECONDS old is returned instead; with none, WeatherUnavailable is
    raised. The answer carries "fetched_at" (epoch seconds) so callers can tell how old it is.
    """
    key = _cache_key(latitude, longitude, timezone, units)
    now = time.monotonic()
    with _lock:
        cached = _cache.get(key)
    if cached and now - cached[0] < CACHE_SECONDS:
        return cached[1]

    try:
        forecast = _fetch_forecast(latitude, longitude, timezone, units)
    except WeatherUnavailable:
        if cached and now - cached[0] < STALE_SECONDS:
            return cached[1]
        raise

    forecast["fetched_at"] = int(time.time())
    with _lock:
        # Drop entries nobody has asked for in a while, e.g. a city that was changed
        for old_key in [k for k, (t, _) in _cache.items() if now - t > STALE_SECONDS]:
            del _cache[old_key]
        _cache[key] = (now, forecast)
    return forecast


def search_cities(query, count=8):
    """City autocomplete through Open-Meteo's geocoding: up to `count` places, each with the fields the weather
    settings keep (see blueprints/settings.py's _clean_location)."""
    params = {"name": query, "count": count, "language": "en", "format": "json"}
    try:
        resp = requests.get(GEOCODING_URL, params=params, timeout=TIMEOUT_SECONDS)
        resp.raise_for_status()
        # "results" is missing entirely when nothing matches
        results = resp.json().get("results") or []
    except (requests.RequestException, ValueError, AttributeError) as err:
        raise WeatherUnavailable(f"City search failed: {err}") from err

    return [
        {
            key: r[key]
            for key in ("id", "name", "admin1", "country", "latitude", "longitude", "timezone")
            if r.get(key) is not None
        }
        for r in results
        if isinstance(r, dict) and r.get("name") and r.get("latitude") is not None and r.get("longitude") is not None
    ]


def clear_cache():
    """For tests."""
    with _lock:
        _cache.clear()
