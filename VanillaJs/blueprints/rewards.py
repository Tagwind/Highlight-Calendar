"""
Rewards API: things a profile saves its stars up for, and redeeming them.

  * A reward belongs to one profile and costs a number of stars. Making one for several profiles at once is only a
    shortcut: each gets its own row, edited, deleted and redeemed on its own.
  * Stars come from star_ledger (tasks.py adds them). Redeeming a reward adds a negative row for its cost (with
    reward_id set), marks it redeemed, and from then on it can't be edited. Deleting a reward, redeemed or not,
    keeps the stars as they are.
  * Redeeming sends an email to the addresses chosen in Settings (app_settings 'reward_email'), if the server has
    SMTP set up (mailer.py). It is sent in the background; a failure shows in the notification center.

Register with:
    from blueprints.rewards import rewards_bp
    app.register_blueprint(rewards_bp)
"""

import html
import re
from datetime import datetime, timezone

from flask import Blueprint, jsonify, request

from api_utils import json_object
from db import get_db
import mailer

rewards_bp = Blueprint("rewards", __name__)

MAX_TITLE = 100
MAX_EMOJI = 16
MAX_STARS = 9999
EMAIL_KEY = "reward_email"
MAX_EMAILS = 5
EMAIL = re.compile(r"^[^@\s,;<>\"]+@[^@\s,;<>\"]+\.[^@\s,;<>\"]+$")


def _error(message, status=400):
    return jsonify({"error": message}), status


def _now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _balance(db, profile_id):
    return db.execute(
        "SELECT COALESCE(SUM(amount), 0) AS balance FROM star_ledger WHERE profile_id=?", (profile_id,)
    ).fetchone()["balance"]


def _item(row):
    return {
        "id": row["id"],
        "profile_id": row["profile_id"],
        "title": row["title"],
        "emoji": row["emoji"],
        "stars": row["stars"],
        "redeemed_at": row["redeemed_at"],
    }


def _clean_fields(data):
    """The reward's own settings from a request body: (fields, error)."""
    title = data.get("title")
    if not isinstance(title, str) or not title.strip():
        return None, "Enter a name for the reward"
    title = title.strip()
    if len(title) > MAX_TITLE:
        return None, f"The name can be at most {MAX_TITLE} characters"

    emoji = data.get("emoji")
    if emoji in (None, ""):
        emoji = None
    elif not isinstance(emoji, str) or len(emoji.strip()) > MAX_EMOJI:
        return None, "The emoji is too long"
    else:
        emoji = emoji.strip() or None

    stars = data.get("stars")
    if isinstance(stars, bool) or not isinstance(stars, int) or not 1 <= stars <= MAX_STARS:
        return None, f"Stars must be a whole number from 1 to {MAX_STARS}"
    return {"title": title, "emoji": emoji, "stars": stars}, None


# ---------------------------------------------------------------------------
# Who gets the email
# ---------------------------------------------------------------------------

def _clean_emails(raw):
    """A comma-separated list of addresses: (list, error). Empty means no email is sent."""
    if not isinstance(raw, str):
        return None, "email must be text"
    addresses = [a.strip() for a in re.split(r"[,;]", raw) if a.strip()]
    if len(addresses) > MAX_EMAILS:
        return None, f"At most {MAX_EMAILS} email addresses"
    for address in addresses:
        if len(address) > 254 or not EMAIL.match(address):
            return None, f"“{address}” doesn't look like an email address"
    return list(dict.fromkeys(addresses)), None


def read_reward_emails(db):
    row = db.execute("SELECT value FROM app_settings WHERE key=?", (EMAIL_KEY,)).fetchone()
    addresses, problem = _clean_emails(row["value"] if row else "")
    return [] if problem else addresses


def _reward_settings(db):
    return {"email": ", ".join(read_reward_emails(db)), "email_ready": mailer.is_configured()}


@rewards_bp.route("/api/settings/rewards")
def get_reward_settings():
    """email: who is told when a reward is redeemed. email_ready: the server can send email (SMTP in .env)."""
    db = get_db()
    try:
        return jsonify(_reward_settings(db))
    finally:
        db.close()


@rewards_bp.route("/api/settings/rewards", methods=["PATCH"])
def update_reward_settings():
    data = json_object()
    db = get_db()
    try:
        if "email" in data:
            addresses, problem = _clean_emails(data["email"])
            if problem:
                return _error(problem)
            db.execute(
                "INSERT INTO app_settings (key, value) VALUES (?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                (EMAIL_KEY, ", ".join(addresses)),
            )
            db.commit()
        return jsonify(_reward_settings(db))
    finally:
        db.close()


@rewards_bp.route("/api/settings/rewards/test-email", methods=["POST"])
def send_test_email():
    """Sends a test email to the saved addresses now, so the setup can be checked. The error says what went wrong."""
    db = get_db()
    try:
        to = read_reward_emails(db)
    finally:
        db.close()
    if not to:
        return _error("Enter an email address first")
    try:
        mailer.send_email(
            to,
            "Highlight Calendar test email",
            "This is a test from your Highlight Calendar. Reward emails will arrive like this one.",
        )
    except mailer.MailError as exc:
        # Not a 5xx: the app reads 502-504 as "the server is down"
        return _error(str(exc), 400)
    return jsonify({"ok": True})


def _redeemed_email(profile_name, reward, balance):
    emoji = f"{reward['emoji']} " if reward["emoji"] else ""
    subject = f"🎉 {profile_name} redeemed {emoji}{reward['title']}"
    spent = f"{reward['stars']} star{'s' if reward['stars'] != 1 else ''}"
    left = f"{balance} star{'s' if balance != 1 else ''}"
    text = (
        f"{profile_name} just redeemed a reward on the Highlight Calendar!\n\n"
        f"  {emoji}{reward['title']}\n"
        f"  Cost: {spent}\n"
        f"  Stars left: {left}\n\n"
        "Time to make it happen. 🌟\n"
    )
    e = html.escape
    page = f"""<div style="font-family:system-ui,sans-serif;max-width:480px;margin:auto;text-align:center">
  <div style="font-size:56px;line-height:1.2">{e(reward['emoji'] or '🎁')}</div>
  <h2 style="margin:8px 0">{e(profile_name)} redeemed a reward!</h2>
  <p style="font-size:20px;font-weight:600;margin:8px 0">{e(reward['title'])}</p>
  <p style="color:#666;margin:4px 0">Cost: ⭐ {e(spent)} &middot; Stars left: ⭐ {e(left)}</p>
  <p style="margin-top:20px">Time to make it happen. 🌟</p>
</div>"""
    return subject, text, page


def _report_failed_email(reward_title):
    def report(message):
        from blueprints.notifications import send_notification

        send_notification(f"Reward email not sent: {reward_title}", message, drop_off_minutes=0)

    return report


# ---------------------------------------------------------------------------
# The rewards screen: one entry per profile
# ---------------------------------------------------------------------------

@rewards_bp.route("/api/rewards")
def list_rewards():
    """Every profile's stars and rewards: ones still to save up for (cheapest first), then redeemed ones (newest
    first)."""
    db = get_db()
    try:
        profiles = [r["id"] for r in db.execute("SELECT id FROM profiles ORDER BY id")]
        stars = {
            r["profile_id"]: r["balance"]
            for r in db.execute("SELECT profile_id, SUM(amount) AS balance FROM star_ledger GROUP BY profile_id")
        }
        by_profile = {}
        for r in db.execute(
            "SELECT * FROM rewards ORDER BY redeemed_at IS NOT NULL, "
            "CASE WHEN redeemed_at IS NULL THEN stars END, redeemed_at DESC, id"
        ):
            by_profile.setdefault(r["profile_id"], []).append(_item(r))
        return jsonify([
            {"profile_id": pid, "stars": stars.get(pid) or 0, "rewards": by_profile.get(pid, [])}
            for pid in profiles
        ])
    finally:
        db.close()


@rewards_bp.route("/api/rewards", methods=["POST"])
def create_rewards():
    """One reward for each of profile_ids. They aren't linked: each is changed on its own afterwards."""
    data = json_object()
    fields, problem = _clean_fields(data)
    if problem:
        return _error(problem)
    ids = data.get("profile_ids")
    if not isinstance(ids, list) or not ids or not all(isinstance(i, int) and not isinstance(i, bool) for i in ids):
        return _error("Choose at least one profile")
    ids = list(dict.fromkeys(ids))

    db = get_db()
    try:
        marks = ",".join("?" * len(ids))
        found = {r["id"] for r in db.execute(f"SELECT id FROM profiles WHERE id IN ({marks})", ids)}
        if len(found) != len(ids):
            return _error("One of the profiles no longer exists", 404)
        created = [
            db.execute(
                "INSERT INTO rewards (profile_id, title, emoji, stars) VALUES (?, ?, ?, ?)",
                (pid, fields["title"], fields["emoji"], fields["stars"]),
            ).lastrowid
            for pid in ids
        ]
        db.commit()
        return jsonify({"ids": created}), 201
    finally:
        db.close()


@rewards_bp.route("/api/rewards/<int:reward_id>")
def get_reward(reward_id):
    db = get_db()
    try:
        row = db.execute("SELECT * FROM rewards WHERE id=?", (reward_id,)).fetchone()
        if row is None:
            return _error("Reward not found", 404)
        return jsonify(_item(row))
    finally:
        db.close()


@rewards_bp.route("/api/rewards/<int:reward_id>", methods=["PUT"])
def update_reward(reward_id):
    """Changes the name, emoji and cost of a reward that hasn't been redeemed."""
    data = json_object()
    fields, problem = _clean_fields(data)
    if problem:
        return _error(problem)
    db = get_db()
    try:
        row = db.execute("SELECT redeemed_at FROM rewards WHERE id=?", (reward_id,)).fetchone()
        if row is None:
            return _error("Reward not found", 404)
        if row["redeemed_at"]:
            return _error("A redeemed reward can't be changed", 409)
        db.execute(
            "UPDATE rewards SET title=?, emoji=?, stars=? WHERE id=?",
            (fields["title"], fields["emoji"], fields["stars"], reward_id),
        )
        db.commit()
        return jsonify({"ok": True})
    finally:
        db.close()


@rewards_bp.route("/api/rewards/<int:reward_id>", methods=["DELETE"])
def delete_reward(reward_id):
    """Deletes a reward. Stars already spent on it stay spent."""
    db = get_db()
    try:
        cur = db.execute("DELETE FROM rewards WHERE id=?", (reward_id,))
        db.commit()
        if not cur.rowcount:
            return _error("Reward not found", 404)
        return jsonify({"ok": True})
    finally:
        db.close()


@rewards_bp.route("/api/rewards/<int:reward_id>/redeem", methods=["POST"])
def redeem_reward(reward_id):
    """Spends the reward's stars and marks it redeemed, then emails the addresses in Settings (in the background).
    Refused when the profile hasn't enough stars, or it was already redeemed (a double tap spends nothing more)."""
    db = get_db()
    try:
        # Takes the write lock now, so two taps at once can't both spend
        db.execute("BEGIN IMMEDIATE")
        row = db.execute(
            "SELECT r.*, p.name AS profile_name FROM rewards r JOIN profiles p ON p.id = r.profile_id WHERE r.id=?",
            (reward_id,),
        ).fetchone()
        if row is None:
            db.rollback()
            return _error("Reward not found", 404)
        if row["redeemed_at"]:
            db.rollback()
            return _error("This reward was already redeemed", 409)
        balance = _balance(db, row["profile_id"])
        if balance < row["stars"]:
            db.rollback()
            return _error(f"{row['profile_name']} needs {row['stars'] - balance} more stars for this reward", 409)

        redeemed_at = _now()
        db.execute("UPDATE rewards SET redeemed_at=? WHERE id=?", (redeemed_at, reward_id))
        db.execute(
            "INSERT INTO star_ledger (profile_id, amount, reason, reward_id) VALUES (?, ?, 'reward', ?)",
            (row["profile_id"], -row["stars"], reward_id),
        )
        db.commit()
        left = balance - row["stars"]

        to = read_reward_emails(db)
        emailed = bool(to) and mailer.is_configured()
        if emailed:
            subject, text, page = _redeemed_email(row["profile_name"], row, left)
            mailer.send_in_background(to, subject, text, page, on_error=_report_failed_email(row["title"]))
        return jsonify({"ok": True, "stars": left, "redeemed_at": redeemed_at, "emailed": emailed})
    finally:
        db.close()
