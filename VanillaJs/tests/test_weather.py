"""Weather: the forecast is fetched once and cached, a failed refresh falls back to the last reading, bad requests are
refused, and city search passes Open-Meteo's places through. Open-Meteo itself is stubbed out."""
import os
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # VanillaJs
sys.path.insert(0, ROOT)
tmp = tempfile.mkdtemp()
# Set before app.py loads .env, which never overrides what is already set
os.environ["CALENDAR_DB_PATH"] = os.path.join(tmp, "test.db")
os.environ["FLASK_SECRET_KEY"] = "test"
os.environ["HERMES_WEBHOOK_URL"] = ""
from cryptography.fernet import Fernet  # noqa: E402
os.environ.setdefault("TOKEN_ENCRYPTION_KEY", Fernet.generate_key().decode())

import requests  # noqa: E402

import app as appmod  # noqa: E402
import weather  # noqa: E402

c = appmod.app.test_client()

FORECAST = {
    "timezone": "America/Chicago",
    "current": {"temperature_2m": 41.6, "apparent_temperature": 35.2, "weather_code": 3, "is_day": 1,
                "relative_humidity_2m": 70, "wind_speed_10m": 9.1},
    "daily": {
        "time": [f"2026-12-{d}" for d in range(18, 32)],
        "weather_code": [61] * 14,
        "temperature_2m_max": [45.0] * 14,
        "temperature_2m_min": [30.0] * 14,
        "precipitation_probability_max": [80] * 14,
        "precipitation_sum": [0.4] * 14,
        "wind_speed_10m_max": [15.0] * 14,
        "sunrise": ["2026-12-18T07:15"] * 14,
        "sunset": ["2026-12-18T16:23"] * 14,
    },
}


class Reply:
    def __init__(self, body, status=200):
        self.body, self.status_code = body, status

    def raise_for_status(self):
        if self.status_code >= 400:
            raise requests.HTTPError(f"{self.status_code}")

    def json(self):
        return self.body


calls = []
answer = {"reply": Reply(FORECAST)}


def fake_get(url, params=None, timeout=None):
    calls.append((url, params))
    reply = answer["reply"]
    if isinstance(reply, Exception):
        raise reply
    return reply


weather.requests.get = fake_get
CHICAGO = "/api/weather?latitude=41.85&longitude=-87.65&timezone=America/Chicago&units=imperial"

# --- a forecast, then the same one from the cache ------------------------------------------------------------------
r = c.get(CHICAGO)
assert r.status_code == 200, r.get_data(as_text=True)
body = r.get_json()
assert body["units"] == "imperial" and body["current"]["temperature"] == 41.6 and body["current"]["is_day"] is True
assert len(body["daily"]) == 14 and body["daily"][0] == {
    "date": "2026-12-18", "weather_code": 61, "high": 45.0, "low": 30.0, "precipitation_chance": 80,
    "precipitation_sum": 0.4, "wind_speed_max": 15.0, "sunrise": "2026-12-18T07:15", "sunset": "2026-12-18T16:23",
}
assert isinstance(body["fetched_at"], int)
assert len(calls) == 1
url, params = calls[0]
assert url == weather.FORECAST_URL and params["forecast_days"] == 14 and params["temperature_unit"] == "fahrenheit"
assert params["timezone"] == "America/Chicago"

assert c.get(CHICAGO).get_json() == body
assert len(calls) == 1, "a second screen asking within 15 minutes is served from the cache"

# Other units are a separate reading
c.get(CHICAGO.replace("imperial", "metric"))
assert len(calls) == 2 and calls[1][1]["temperature_unit"] == "celsius" and calls[1][1]["wind_speed_unit"] == "kmh"

# --- Open-Meteo down: the last reading while it's recent, then 424 -------------------------------------------------
weather._cache[weather._cache_key(41.85, -87.65, "America/Chicago", "imperial")] = (
    weather._cache[weather._cache_key(41.85, -87.65, "America/Chicago", "imperial")][0] - weather.CACHE_SECONDS - 1,
    body,
)
answer["reply"] = requests.ConnectionError("no network")
r = c.get(CHICAGO)
assert r.status_code == 200 and r.get_json() == body, "a stale reading beats none"
assert len(calls) == 3

weather.clear_cache()
r = c.get(CHICAGO)
assert r.status_code == 424 and "error" in r.get_json()

answer["reply"] = Reply({"error": True, "reason": "bad"}, status=400)
assert c.get(CHICAGO).status_code == 424

answer["reply"] = Reply({"unexpected": "shape"})
assert c.get(CHICAGO).status_code == 424

# --- bad requests --------------------------------------------------------------------------------------------------
calls.clear()
assert c.get("/api/weather").status_code == 400
assert c.get("/api/weather?latitude=91&longitude=0").status_code == 400
assert c.get("/api/weather?latitude=nan&longitude=0").status_code == 400
assert c.get("/api/weather?latitude=1&longitude=2&units=kelvin").status_code == 400
assert calls == [], "refused before asking Open-Meteo"

# --- city search ---------------------------------------------------------------------------------------------------
assert c.get("/api/weather/cities?q=a").get_json() == []
assert calls == [], "too short to search"

answer["reply"] = Reply({"results": [
    {"id": 4887398, "name": "Chicago", "latitude": 41.85, "longitude": -87.65, "admin1": "Illinois",
     "country": "United States", "timezone": "America/Chicago", "population": 2720546},
    {"name": "No coordinates"},
]})
cities = c.get("/api/weather/cities?q=Chicago").get_json()
assert cities == [{"id": 4887398, "name": "Chicago", "admin1": "Illinois", "country": "United States",
                   "latitude": 41.85, "longitude": -87.65, "timezone": "America/Chicago"}], cities
assert calls[-1][0] == weather.GEOCODING_URL and calls[-1][1]["name"] == "Chicago"

answer["reply"] = Reply({"generationtime_ms": 0.5})  # nothing matched
assert c.get("/api/weather/cities?q=Zzzzqx").get_json() == []

answer["reply"] = requests.Timeout("slow")
assert c.get("/api/weather/cities?q=Chicago").status_code == 424

print("ALL PASSED")
