"""Small helpers shared by the API blueprints."""

from flask import abort, request


def json_object():
    """The request's JSON body as a dict. An empty body counts as {}; anything else that isn't a JSON object is
    refused with a 400 (sent as {"error": ...} by app.py's error handler)."""
    if not request.get_data(cache=True):
        return {}
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        abort(400, description="Expected a JSON object")
    return data
