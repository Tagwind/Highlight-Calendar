"""The weather the header and the week glance show, fetched and cached by weather.py.

GET /api/weather?latitude=..&longitude=..&timezone=..&units=imperial|metric
    The current weather and 14 days. The place comes with the request rather than from the saved settings, so a
    screen that has just picked a new city doesn't race its own save.
GET /api/weather/cities?q=..
    City autocomplete for Settings.

When Open-Meteo can't be reached either answers 424 with {"error": ...}: a 5xx would be reported to the user as
the calendar server failing, and the header just keeps its last reading instead.
"""

import math

from flask import Blueprint, jsonify, request

import weather

weather_bp = Blueprint("weather", __name__)

MIN_QUERY_LETTERS = 2


def _coordinate(name, limit):
    try:
        value = float(request.args.get(name, ""))
    except ValueError:
        return None
    return value if math.isfinite(value) and -limit <= value <= limit else None


@weather_bp.route("/api/weather")
def get_weather():
    latitude = _coordinate("latitude", 90)
    longitude = _coordinate("longitude", 180)
    if latitude is None or longitude is None:
        return jsonify({"error": "latitude and longitude are required"}), 400
    units = request.args.get("units", "imperial")
    if units not in weather.UNITS:
        return jsonify({"error": "units must be 'imperial' or 'metric'"}), 400
    timezone = (request.args.get("timezone") or "").strip()[:100] or None

    try:
        return jsonify(weather.get_forecast(latitude, longitude, timezone, units))
    except weather.WeatherUnavailable:
        return jsonify({"error": "Couldn't reach the weather service"}), 424


@weather_bp.route("/api/weather/cities")
def search_cities():
    query = (request.args.get("q") or "").strip()[:100]
    if len(query) < MIN_QUERY_LETTERS:
        return jsonify([])
    try:
        return jsonify(weather.search_cities(query))
    except weather.WeatherUnavailable:
        return jsonify({"error": "Couldn't reach the city search"}), 424
