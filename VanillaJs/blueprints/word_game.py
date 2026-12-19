"""
Daily Word API: a word-guessing game, played by one profile at a time.

  * Off until turned on in Settings (app_settings 'word_game_enabled'), and then only for the profiles it is turned on
    for (profile_settings 'word_game_enabled'). Each profile plays at its own difficulty (profile_settings
    'word_game_difficulty'): easy (3-letter words), medium (4-letter) or hard (5-letter, the default).
  * Each profile gets its own word each day, so nobody can hand anyone else the answer. The word is picked here and
    never sent to the screen until the game is over; guesses are checked and colored here too.
  * One game per profile per day (word_games is unique on day and profile). A game can be left and picked up again,
    on any screen; once won or lost it is over until tomorrow. "Today" is the calendar's time zone's. A game keeps the
    difficulty it was started at.
  * Solving it gives stars (a 'word_game' star_ledger row): the "quick" amount for WIN_WITHIN guesses or fewer, the
    "pass" amount for more. Both are chosen in Settings (app_settings 'word_game_stars_quick', 'word_game_stars_pass';
    0 gives none). Losing gives none.

Register with:
    from blueprints.word_game import word_game_bp
    app.register_blueprint(word_game_bp)
"""

import json
import os
from datetime import date, datetime, timedelta, timezone
from functools import lru_cache

from flask import Blueprint, jsonify

from api_utils import json_object
from blueprints.pending_events import calendar_today
from db import get_db

word_game_bp = Blueprint("word_game", __name__)

MAX_GUESSES = 6
WIN_WITHIN = 3  # solved in this many guesses or fewer earns the "quick" stars
DEFAULT_STARS = {"quick": 3, "pass": 1}
MAX_STARS = 20  # the most either star setting can be
STARS_KEYS = {"quick": "word_game_stars_quick", "pass": "word_game_stars_pass"}  # app_settings
ENABLED_KEY = "word_game_enabled"  # app_settings: the game as a whole; profile_settings: for that profile
DIFFICULTY_KEY = "word_game_difficulty"  # profile_settings
# Each difficulty's answers, and the dictionary's words that may be guessed (the answers are allowed too)
DIFFICULTIES = {
    "easy": ("easy_answers.txt", "guesses3.txt"),
    "medium": ("medium_answers.txt", "guesses4.txt"),
    "hard": ("hard_answers.txt", "guesses5.txt"),
}
DEFAULT_DIFFICULTY = "hard"
FIRST_DAY = date(2026, 1, 1)  # day 0 of every profile's path through the word list
# Each profile starts at a different place in the list (profile id × this), so on any one day no two profiles have
# the same word. It must share no factor with the lists' lengths, or two profiles could meet; 97 is prime.
PROFILE_STRIDE = 97

WORD_LISTS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "word_lists")


@lru_cache(maxsize=None)
def _words(name):
    """A word list from word_lists/, one lowercase word a line, in file order."""
    with open(os.path.join(WORD_LISTS, name), encoding="utf-8") as f:
        return tuple(w for w in (line.strip().lower() for line in f) if w)


def _answers(difficulty):
    return _words(DIFFICULTIES[difficulty][0])


@lru_cache(maxsize=None)
def _allowed(difficulty):
    """Every word that may be guessed at a difficulty: the dictionary's words of its length, and its answers."""
    return frozenset(_words(DIFFICULTIES[difficulty][1])) | frozenset(_answers(difficulty))


def pick_word(day, profile_id, difficulty):
    """The profile's word for `day`: the next one along its own path through the list each day."""
    answers = _answers(difficulty)
    return answers[((day - FIRST_DAY).days + profile_id * PROFILE_STRIDE) % len(answers)]


def score_guess(guess, answer):
    """Each letter of guess: 'correct' (right spot), 'present' (in the word, elsewhere) or 'absent'. A repeated letter
    only counts as often as the answer has it, exact matches first."""
    states = ["absent"] * len(guess)
    left = {}
    for i, (g, a) in enumerate(zip(guess, answer)):
        if g == a:
            states[i] = "correct"
        else:
            left[a] = left.get(a, 0) + 1
    for i, g in enumerate(guess):
        if states[i] != "correct" and left.get(g):
            states[i] = "present"
            left[g] -= 1
    return states


def _error(message, status=400):
    return jsonify({"error": message}), status


def _now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _set_app_setting(db, key, value):
    db.execute(
        "INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        (key, value),
    )


# ── Settings ─────────────────────────────────────────────────────────────────────────────────────────────────────

def _game_on(db):
    row = db.execute("SELECT value FROM app_settings WHERE key=?", (ENABLED_KEY,)).fetchone()
    return bool(row) and row["value"] == "1"


def _stars(db):
    """{"quick": n, "pass": n}: the stars for solving it in WIN_WITHIN guesses or fewer, and for solving it later."""
    stars = dict(DEFAULT_STARS)
    rows = db.execute(
        "SELECT key, value FROM app_settings WHERE key IN (?, ?)", (STARS_KEYS["quick"], STARS_KEYS["pass"])
    )
    for r in rows:
        name = next(n for n, k in STARS_KEYS.items() if k == r["key"])
        if r["value"].isdigit() and int(r["value"]) <= MAX_STARS:
            stars[name] = int(r["value"])
    return stars


def _profile_flags(db):
    """{profile_id: {"enabled": bool, "difficulty": str}} for every profile; off, and hard, unless set otherwise."""
    flags = {
        r["id"]: {"enabled": False, "difficulty": DEFAULT_DIFFICULTY}
        for r in db.execute("SELECT id FROM profiles ORDER BY id")
    }
    for r in db.execute(
        "SELECT profile_id, key, value FROM profile_settings WHERE key IN (?, ?)", (ENABLED_KEY, DIFFICULTY_KEY)
    ):
        if r["profile_id"] not in flags:
            continue
        value = json.loads(r["value"])
        if r["key"] == ENABLED_KEY:
            flags[r["profile_id"]]["enabled"] = value is True
        elif value in DIFFICULTIES:
            flags[r["profile_id"]]["difficulty"] = value
    return flags


def _settings(db):
    stars = _stars(db)
    return {
        "enabled": _game_on(db),
        "stars_quick": stars["quick"],
        "stars_pass": stars["pass"],
        "win_within": WIN_WITHIN,
        "profiles": [{"profile_id": pid, **f} for pid, f in _profile_flags(db).items()],
    }


@word_game_bp.route("/api/settings/word-game")
def get_settings():
    """Whether the game is on, the stars it gives, and for each profile whether it plays and at what difficulty."""
    db = get_db()
    try:
        return jsonify(_settings(db))
    finally:
        db.close()


@word_game_bp.route("/api/settings/word-game", methods=["PATCH"])
def update_settings():
    """Changes what is given, any part left out staying as it is:
        {"enabled": bool, "stars_quick": 0-20, "stars_pass": 0-20,
         "profiles": [{"profile_id": 1, "enabled": bool, "difficulty": "easy" | "medium" | "hard"}]}
    Answers every setting afterwards."""
    data = json_object()
    enabled = data.get("enabled")
    if "enabled" in data and not isinstance(enabled, bool):
        return _error("enabled must be true or false")
    for name in ("quick", "pass"):
        value = data.get(f"stars_{name}")
        if f"stars_{name}" in data and (
            isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= MAX_STARS
        ):
            return _error(f"stars_{name} must be a whole number from 0 to {MAX_STARS}")
    changes = data.get("profiles", [])
    if not isinstance(changes, list) or not all(isinstance(c, dict) for c in changes):
        return _error("profiles must be a list of objects")
    for change in changes:
        pid = change.get("profile_id")
        if isinstance(pid, bool) or not isinstance(pid, int):
            return _error("Each profile needs a profile_id")
        if "enabled" in change and not isinstance(change["enabled"], bool):
            return _error("enabled must be true or false")
        if "difficulty" in change and change["difficulty"] not in DIFFICULTIES:
            return _error("difficulty must be easy, medium or hard")

    db = get_db()
    try:
        known = {r["id"] for r in db.execute("SELECT id FROM profiles")}
        if any(c["profile_id"] not in known for c in changes):
            return _error("One of the profiles no longer exists", 404)
        if "enabled" in data:
            _set_app_setting(db, ENABLED_KEY, "1" if enabled else "0")
        for name, key in STARS_KEYS.items():
            if f"stars_{name}" in data:
                _set_app_setting(db, key, str(data[f"stars_{name}"]))
        for change in changes:
            for field, key in (("enabled", ENABLED_KEY), ("difficulty", DIFFICULTY_KEY)):
                if field in change:
                    db.execute(
                        "INSERT INTO profile_settings (profile_id, key, value) VALUES (?, ?, ?) "
                        "ON CONFLICT(profile_id, key) DO UPDATE SET value=excluded.value",
                        (change["profile_id"], key, json.dumps(change[field])),
                    )
        db.commit()
        return jsonify(_settings(db))
    finally:
        db.close()


# ── Playing ──────────────────────────────────────────────────────────────────────────────────────────────────────

def _streak(db, profile_id, today):
    """Days won in a row up to today: counted from today when today's game is won, from yesterday while today's is
    still to play, and none once today's is lost."""
    days = {
        r["day"]: r["status"]
        for r in db.execute(
            "SELECT day, status FROM word_games WHERE profile_id=? AND day<=?", (profile_id, today.isoformat())
        )
    }
    status = days.get(today.isoformat())
    if status == "lost":
        return 0
    day = today if status == "won" else today - timedelta(days=1)
    streak = 0
    while days.get(day.isoformat()) == "won":
        streak += 1
        day -= timedelta(days=1)
    return streak


def _game(db, row, today):
    """What the screen is told about a game. The word only once it is over."""
    guesses = json.loads(row["guesses"])
    over = row["status"] != "playing"
    stars = _stars(db)
    return {
        "profile_id": row["profile_id"],
        "day": row["day"],
        "difficulty": row["difficulty"],
        "length": len(row["answer"]),
        "max_guesses": MAX_GUESSES,
        "rows": [{"guess": g, "states": score_guess(g, row["answer"])} for g in guesses],
        "status": row["status"],
        "stars": row["stars"],
        "answer": row["answer"] if over else None,
        "streak": _streak(db, row["profile_id"], today),
        "win_within": WIN_WITHIN,
        "stars_quick": stars["quick"],
        "stars_pass": stars["pass"],
    }


def _player_problem(db, profile_id):
    """Why profile_id can't play now, as an error response, or None when it can."""
    if not _game_on(db):
        return _error("The Daily Word is turned off", 403)
    row = db.execute("SELECT name FROM profiles WHERE id=?", (profile_id,)).fetchone()
    if row is None:
        return _error("Profile not found", 404)
    if not _profile_flags(db)[profile_id]["enabled"]:
        return _error(f"The Daily Word isn't turned on for {row['name']}", 403)
    return None


def _profile_id(data):
    pid = data.get("profile_id")
    return None if isinstance(pid, bool) or not isinstance(pid, int) else pid


@word_game_bp.route("/api/word-game/players")
def get_players():
    """Who can play today, and how far each has got: status is null before they start, then playing, won or lost."""
    today = calendar_today()
    db = get_db()
    try:
        if not _game_on(db):
            return jsonify({"enabled": False, "day": today.isoformat(), "players": []})
        played = {
            r["profile_id"]: r["status"]
            for r in db.execute("SELECT profile_id, status FROM word_games WHERE day=?", (today.isoformat(),))
        }
        players = [
            {"profile_id": pid, "difficulty": f["difficulty"], "status": played.get(pid)}
            for pid, f in _profile_flags(db).items()
            if f["enabled"]
        ]
        return jsonify({"enabled": True, "day": today.isoformat(), "players": players})
    finally:
        db.close()


@word_game_bp.route("/api/word-game/play", methods=["POST"])
def play():
    """Starts profile_id's game for today at its difficulty, or picks it back up (also once it is over, to see how it
    went)."""
    pid = _profile_id(json_object())
    if pid is None:
        return _error("Choose a profile")
    today = calendar_today()
    db = get_db()
    try:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT * FROM word_games WHERE day=? AND profile_id=?", (today.isoformat(), pid)).fetchone()
        if row is None:
            problem = _player_problem(db, pid)
            if problem:
                db.rollback()
                return problem
            difficulty = _profile_flags(db)[pid]["difficulty"]
            db.execute(
                "INSERT INTO word_games (day, profile_id, difficulty, answer) VALUES (?, ?, ?, ?)",
                (today.isoformat(), pid, difficulty, pick_word(today, pid, difficulty)),
            )
            row = db.execute(
                "SELECT * FROM word_games WHERE day=? AND profile_id=?", (today.isoformat(), pid)
            ).fetchone()
        db.commit()
        return jsonify(_game(db, row, today))
    finally:
        db.close()


@word_game_bp.route("/api/word-game/guess", methods=["POST"])
def guess():
    """Adds a guess to profile_id's game today. A guess that isn't a word, or isn't the right length, is refused (and
    doesn't use up a try). The winning guess gives the stars."""
    data = json_object()
    pid = _profile_id(data)
    if pid is None:
        return _error("Choose a profile")
    word = data.get("guess")
    if not isinstance(word, str):
        return _error("guess must be a word")
    word = word.strip().lower()
    today = calendar_today()

    db = get_db()
    try:
        # Takes the write lock now, so a guess sent twice can't both count
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT * FROM word_games WHERE day=? AND profile_id=?", (today.isoformat(), pid)).fetchone()
        if row is None:
            db.rollback()
            return _error("Start today's game first", 409)
        if row["status"] != "playing":
            db.rollback()
            return _error("Today's game is over. Come back tomorrow!", 409)
        problem = _player_problem(db, pid)
        if problem:
            db.rollback()
            return problem
        answer = row["answer"]
        if len(word) != len(answer) or not word.isalpha():
            db.rollback()
            return _error(f"Guess a {len(answer)}-letter word")
        if word not in _allowed(row["difficulty"]):
            db.rollback()
            return _error("Not in the word list")

        guesses = json.loads(row["guesses"]) + [word]
        status, stars, finished = "playing", 0, None
        if word == answer:
            status, finished = "won", _now()
            stars = _stars(db)["quick" if len(guesses) <= WIN_WITHIN else "pass"]
        elif len(guesses) >= MAX_GUESSES:
            status, finished = "lost", _now()
        db.execute(
            "UPDATE word_games SET guesses=?, status=?, stars=?, finished_at=? WHERE id=?",
            (json.dumps(guesses), status, stars, finished, row["id"]),
        )
        if stars:
            db.execute("INSERT INTO star_ledger (profile_id, amount, reason) VALUES (?, ?, 'word_game')", (pid, stars))
        db.commit()
        row = db.execute("SELECT * FROM word_games WHERE id=?", (row["id"],)).fetchone()
        return jsonify(_game(db, row, today))
    finally:
        db.close()
