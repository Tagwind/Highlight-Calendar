"""
Sends email from the app over SMTP, e.g. to tell the parents a reward was redeemed.

Settings (.env):
    SMTP_HOST      the mail server, e.g. smtp.gmail.com. Email is off while this is empty.
    SMTP_PORT      587 (STARTTLS, the default) or 465 (TLS from the start)
    SMTP_USERNAME  the account to sign in as, e.g. the Hermes Gmail address
    SMTP_PASSWORD  its password; for Gmail an app password (needs 2-step verification)
    SMTP_FROM      optional: the From address. Defaults to SMTP_USERNAME.

Who receives reward emails is chosen in the app's Settings (app_settings 'reward_email'), not here.
"""

import logging
import os
import re
import smtplib
import ssl
import threading
from email.message import EmailMessage
from email.utils import formataddr

logger = logging.getLogger(__name__)

TIMEOUT_SECONDS = 20
SENDER_NAME = "Highlight Calendar"


class MailError(Exception):
    """The email could not be sent. The message is meant for people."""


def _settings():
    return {
        "host": os.environ.get("SMTP_HOST", "").strip(),
        "port": os.environ.get("SMTP_PORT", "").strip() or "587",
        "username": os.environ.get("SMTP_USERNAME", "").strip(),
        "password": os.environ.get("SMTP_PASSWORD", ""),
        "sender": os.environ.get("SMTP_FROM", "").strip() or os.environ.get("SMTP_USERNAME", "").strip(),
    }


def is_configured():
    """The server has what it needs to send email."""
    s = _settings()
    return bool(s["host"] and s["sender"])


def _one_line(text):
    """Header text on one line, so a title can't add headers of its own."""
    return re.sub(r"\s+", " ", text).strip()


def send_email(to, subject, text, html=None):
    """Sends one email now. `to` is a list of addresses. Raises MailError."""
    s = _settings()
    if not is_configured():
        raise MailError("Email isn't set up on the server (SMTP_HOST in .env)")
    try:
        port = int(s["port"])
    except ValueError:
        raise MailError("SMTP_PORT must be a number") from None

    message = EmailMessage()
    message["From"] = formataddr((SENDER_NAME, s["sender"]))
    message["To"] = ", ".join(to)
    message["Subject"] = _one_line(subject)
    message.set_content(text)
    if html:
        message.add_alternative(html, subtype="html")

    context = ssl.create_default_context()
    try:
        if port == 465:
            server = smtplib.SMTP_SSL(s["host"], port, timeout=TIMEOUT_SECONDS, context=context)
        else:
            server = smtplib.SMTP(s["host"], port, timeout=TIMEOUT_SECONDS)
        with server:
            if port != 465:
                server.starttls(context=context)
            if s["username"]:
                server.login(s["username"], s["password"])
            server.send_message(message)
    except smtplib.SMTPAuthenticationError:
        raise MailError("The mail server refused the sign-in: check SMTP_USERNAME and SMTP_PASSWORD") from None
    except (smtplib.SMTPException, OSError) as exc:
        raise MailError(f"Could not send the email: {exc}") from None


def send_in_background(to, subject, text, html=None, on_error=None):
    """Sends without making the request wait for the mail server. on_error(message) is called if it fails."""

    def run():
        try:
            send_email(to, subject, text, html)
        except MailError as exc:
            logger.warning("Email %r not sent: %s", subject, exc)
            if on_error:
                try:
                    on_error(str(exc))
                except Exception:  # noqa: BLE001 - reporting the failure must never crash the thread
                    logger.exception("Could not report a failed email")

    thread = threading.Thread(target=run, name="send-email", daemon=True)
    thread.start()
    return thread
