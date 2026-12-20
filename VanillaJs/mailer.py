"""
Sends email from the app by handing it to Hermes, e.g. to tell the parents a reward was redeemed.

Hermes already has the household's email account. A webhook route on Hermes with --deliver-only emails whatever it
is sent, without running the model: this app POSTs {"to": address, "message": text}, signed with the route's
secret, and Hermes sends `message` to `to` from its own address. Setup: docs/SETUP_NOTES.md, section 5.

Settings (.env):
    HERMES_WEBHOOK_URL     the route, e.g. http://localhost:8644/webhooks/highlight-email (Flask on the same PC as
                           Docker); on the Pi, the PC's address, e.g. http://192.168.1.20:8644/webhooks/highlight-email
    HERMES_WEBHOOK_SECRET  the route's secret (hermes webhook subscribe --secret ...)

Hermes picks the subject itself ("Re: Hermes Agent", or the subject of that person's last email to Hermes) and sends
plain text, so the message starts with a line that says what it is. Who receives reward emails is chosen in the
app's Settings (app_settings 'reward_email').
"""

import hashlib
import hmac
import json
import logging
import os
import threading
import time
import uuid

import requests

logger = logging.getLogger(__name__)

TIMEOUT_SECONDS = 30


class MailError(Exception):
    """The email could not be sent. The message is meant for people."""


def _settings():
    return os.environ.get("HERMES_WEBHOOK_URL", "").strip(), os.environ.get("HERMES_WEBHOOK_SECRET", "").strip()


def is_configured():
    """The app knows where Hermes' email route is."""
    url, secret = _settings()
    return bool(url and secret)


def signed_post(url, secret, payload):
    """POSTs JSON to a Hermes webhook route with its generic V2 signature: hex HMAC-SHA256 of "<unix seconds>.<body>".
    Also used for routes that run the model (meal_plans.py)."""
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    timestamp = str(int(time.time()))
    signature = hmac.new(secret.encode("utf-8"), timestamp.encode() + b"." + body, hashlib.sha256).hexdigest()
    return requests.post(
        url,
        data=body,
        headers={
            "Content-Type": "application/json",
            "X-Webhook-Timestamp": timestamp,
            "X-Webhook-Signature-V2": signature,
            # Hermes ignores a repeat of the same id, so a retry can't send twice
            "X-Request-ID": uuid.uuid4().hex,
        },
        timeout=TIMEOUT_SECONDS,
    )


def send_email(to, text):
    """Has Hermes email `text` to each address in `to`, now. Raises MailError naming what went wrong."""
    url, secret = _settings()
    if not is_configured():
        raise MailError("Email isn't set up: HERMES_WEBHOOK_URL and HERMES_WEBHOOK_SECRET in the app's .env")
    for address in to:
        try:
            answer = signed_post(url, secret, {"to": address, "message": text})
        except requests.RequestException:
            raise MailError(f"Couldn't reach Hermes at {url}. Is it running, with webhooks on?") from None
        if answer.status_code in (401, 403, 404):
            # Hermes answers a bad signature with 404 too, so it never says which routes exist
            raise MailError("Hermes refused the request: check HERMES_WEBHOOK_URL and HERMES_WEBHOOK_SECRET")
        if answer.status_code >= 400:
            # 502 is Hermes' email account refusing to send; the detail is only in Hermes' log
            raise MailError(f"Hermes couldn't send the email to {address} ({answer.status_code}): see its log")


def send_in_background(to, text, on_error=None):
    """Sends without making the request wait for Hermes. on_error(message) is called if it fails."""

    def run():
        try:
            send_email(to, text)
        except MailError as exc:
            logger.warning("Email not sent: %s", exc)
            if on_error:
                try:
                    on_error(str(exc))
                except Exception:  # noqa: BLE001 - reporting the failure must never crash the thread
                    logger.exception("Could not report a failed email")

    thread = threading.Thread(target=run, name="send-email", daemon=True)
    thread.start()
    return thread
