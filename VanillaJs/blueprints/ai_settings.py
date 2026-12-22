"""Settings > AI & email: where Ollama and Hermes are (ai_services.py), and checking that they answer.

    GET   /api/settings/ai              what is in use, where each value came from, and whether each secret is set
    PATCH /api/settings/ai              {ollama_url?, ollama_model?, ai_speed? (fast|slow), hermes_url?,
                                         hermes_email_secret?, hermes_meal_plan_secret?}; "" clears one (back to
                                         .env, or the default)
    POST  /api/settings/ai/test-ollama  {url?, model?}: is Ollama there, and does it have the model?
    POST  /api/settings/ai/test-hermes  {url?}: is Hermes' webhook listener there?
    POST  /api/settings/ai/test-email   {to}: has Hermes email a test to that address, with the saved secret
    GET   /api/settings/ai/setup-script    the script that sets up the AI computer (integrations/hermes-setup)
    GET   /api/settings/ai/calendar-tools  Hermes' tools for the calendar (integrations/hermes-mcp), which the script
                                           fetches, so the AI computer needs no copy of the repository
The tests check the address given (not saved yet, as the setup wizard does before saving), or the one in use.
They answer 200 with {ok, message}: a failed check is an answer, not an error.
"""
import logging
import os

import requests
from flask import Blueprint, jsonify, send_file

import ai_services
import mailer
from api_utils import json_object
from blueprints.rewards import EMAIL

logger = logging.getLogger(__name__)
ai_settings_bp = Blueprint("ai_settings", __name__)

TEST_TIMEOUT_SECONDS = 5
# Posted to by the Hermes check: a route that doesn't exist, so nothing runs. Hermes answers 404, which shows its
# listener is up. (It answers a wrong secret with 404 too, so a secret can't be checked without sending something:
# Settings has "Send a test email" for that.)
HERMES_PROBE_ROUTE = "highlight-connection-check"

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SETUP_SCRIPT = os.path.join(REPO, "integrations", "hermes-setup", "setup_hermes.py")
CALENDAR_TOOLS = os.path.join(REPO, "integrations", "hermes-mcp", "highlight_calendar_mcp.py")


def _python_file(path, name):
    """A file from the repository, as a download. Both are public (they're on GitHub), so they need no sign-in."""
    if not os.path.isfile(path):
        return jsonify({"error": f"{name} isn't on this calendar: update it from Settings > System"}), 404
    return send_file(path, mimetype="text/x-python", as_attachment=True, download_name=name, max_age=0)


@ai_settings_bp.route("/api/settings/ai/setup-script")
def setup_script():
    return _python_file(SETUP_SCRIPT, "setup_ai.py")


@ai_settings_bp.route("/api/settings/ai/calendar-tools")
def calendar_tools():
    return _python_file(CALENDAR_TOOLS, "highlight_calendar_mcp.py")


@ai_settings_bp.route("/api/settings/ai")
def get_ai_settings():
    return jsonify(ai_services.summary())


@ai_settings_bp.route("/api/settings/ai", methods=["PATCH"])
def update_ai_settings():
    data = json_object()
    allowed = {ai_services.OLLAMA_URL, ai_services.OLLAMA_MODEL, ai_services.HERMES_URL, ai_services.AI_SPEED,
               *ai_services.SECRETS}
    changes = {k: v for k, v in data.items() if k in allowed}
    if any(v is not None and not isinstance(v, str) for v in changes.values()):
        return jsonify({"error": "Each setting must be text"}), 400
    try:
        ai_services.save(changes)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    return jsonify(ai_services.summary())


def _address(data, key, current, what):
    raw = data.get("url")
    if raw is None or raw == "":
        return current
    if not isinstance(raw, str):
        raise ValueError(f"{what} must be text")
    return ai_services.clean_url(raw, what)


@ai_settings_bp.route("/api/settings/ai/test-ollama", methods=["POST"])
def test_ollama():
    data = json_object()
    try:
        url = _address(data, "url", ai_services.ollama_url(), "The Ollama address")
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    model = data.get("model") if isinstance(data.get("model"), str) and data.get("model").strip() else None
    model = (model or ai_services.ollama_model()).strip()
    try:
        answer = requests.get(f"{url}/api/tags", timeout=TEST_TIMEOUT_SECONDS)
        answer.raise_for_status()
        names = [m.get("name", "") for m in answer.json().get("models", [])]
    except requests.RequestException:
        return jsonify({"ok": False, "message": f"Couldn't reach Ollama at {url}. Is that computer on, and is "
                                                "Ollama running and allowed through its firewall?"})
    except ValueError:
        return jsonify({"ok": False, "message": f"Something answered at {url}, but it isn't Ollama."})
    # "qwen3.5:9b" and "llava" (meaning llava:latest) both count
    wanted = {model, f"{model}:latest"} if ":" not in model else {model}
    if not wanted & set(names):
        listed = ", ".join(names[:8]) or "none"
        return jsonify({"ok": False, "models": names,
                        "message": f"Ollama is there, but it doesn't have {model}. Get it on that computer with "
                                   f"`ollama pull {model}` (it has: {listed})."})
    return jsonify({"ok": True, "models": names, "message": f"Ollama is there and has {model}."})


@ai_settings_bp.route("/api/settings/ai/test-hermes", methods=["POST"])
def test_hermes():
    data = json_object()
    try:
        url = _address(data, "url", ai_services.hermes_url(), "Hermes' address")
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    if not url:
        return jsonify({"ok": False, "message": "Add Hermes' address first, e.g. http://192.168.1.20:8644"})
    try:
        answer = requests.post(f"{url}/webhooks/{HERMES_PROBE_ROUTE}", json={}, timeout=TEST_TIMEOUT_SECONDS)
    except requests.RequestException:
        return jsonify({"ok": False, "message": f"Couldn't reach Hermes at {url}. Is the computer with Hermes on? "
                                                "Running the AI setup script on it again fixes most problems."})
    if answer.status_code in (404, 401, 403, 405):
        return jsonify({"ok": True, "message": f"Hermes' webhook listener answers at {url}. Use \"Send a test "
                                               "email\" to check the email secret."})
    return jsonify({"ok": False, "message": f"Something answered at {url} ({answer.status_code}), but it doesn't "
                                            "look like Hermes' webhook listener."})


@ai_settings_bp.route("/api/settings/ai/test-email", methods=["POST"])
def test_email():
    """Checks the whole email setup: the address, the secret, and Hermes' own Gmail login. Hermes answers a wrong
    secret like a missing route, so the only way to check a secret is to send something."""
    to = json_object().get("to")
    to = to.strip() if isinstance(to, str) else ""
    if len(to) > 254 or not EMAIL.match(to):
        return jsonify({"ok": False, "message": "Enter the email address to send the test to"})
    try:
        mailer.send_email(
            [to],
            "✅ Highlight Calendar test email\n\n"
            "This is a test from your Highlight Calendar, sent by Hermes. Email from the calendar is set up.",
        )
    except mailer.MailError as exc:
        return jsonify({"ok": False, "message": str(exc)})
    return jsonify({"ok": True, "message": f"Hermes took the email for {to}. It should arrive within a minute: "
                                           "if it doesn't, check the spam folder, then docker logs hermes."})
