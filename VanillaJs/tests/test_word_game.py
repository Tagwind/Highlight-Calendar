"""Daily Word: off until turned on (for the game and for each profile), a different word for each profile each day,
guesses checked and colored on the server, one game per profile per day, the stars chosen in Settings (more for three
guesses or fewer), the three difficulties' word lengths, and the streak."""
import json
import math
import os
import sys
import tempfile
from datetime import date, timedelta

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # VanillaJs
sys.path.insert(0, ROOT)
tmp = tempfile.mkdtemp()
# Set before app.py loads .env, which never overrides what is already set
os.environ["CALENDAR_DB_PATH"] = os.path.join(tmp, "test.db")
os.environ["FLASK_SECRET_KEY"] = "test"
os.environ["HERMES_WEBHOOK_URL"] = ""
from cryptography.fernet import Fernet  # noqa: E402
os.environ.setdefault("TOKEN_ENCRYPTION_KEY", Fernet.generate_key().decode())

import app as appmod  # noqa: E402
import blueprints.word_game as wg  # noqa: E402
from db import get_db  # noqa: E402

c = appmod.app.test_client()
TODAY = date(2026, 12, 18)
wg.calendar_today = lambda: TODAY  # the day the server thinks it is

db = get_db()
emma = db.execute("INSERT INTO profiles (name, color) VALUES ('Emma', '#123456')").lastrowid
jack = db.execute("INSERT INTO profiles (name, color) VALUES ('Jack', '#654321')").lastrowid
mia = db.execute("INSERT INTO profiles (name, color) VALUES ('Mia', '#abcdef')").lastrowid
zoe = db.execute("INSERT INTO profiles (name, color) VALUES ('Zoe', '#fedcba')").lastrowid
db.commit()
db.close()


def stars(pid):
    return next(b for b in c.get("/api/rewards").get_json() if b["profile_id"] == pid)["stars"]


def wrong_words(answer, count):
    """Real words of the answer's length that aren't it."""
    pool = wg._answers({3: "easy", 4: "medium", 5: "hard"}[len(answer)])
    return [w for w in pool if w != answer][:count]


def guess(pid, word):
    return c.post("/api/word-game/guess", json={"profile_id": pid, "guess": word})


# --- the word lists ----------------------------------------------------------------------------------------------
for difficulty, length in (("easy", 3), ("medium", 4), ("hard", 5)):
    answers = wg._answers(difficulty)
    assert all(len(w) == length and w.isalpha() and w.islower() for w in answers), difficulty
    assert len(set(answers)) == len(answers), difficulty
    assert math.gcd(wg.PROFILE_STRIDE, len(answers)) == 1, "two profiles could get the same word"
    assert all(w in wg._allowed(difficulty) for w in answers)

# --- scoring -----------------------------------------------------------------------------------------------------
assert wg.score_guess("crane", "cater") == ["correct", "present", "present", "absent", "present"]
assert wg.score_guess("llama", "apple") == ["present", "absent", "present", "absent", "absent"]
assert wg.score_guess("eerie", "level") == ["present", "correct", "absent", "absent", "absent"]

# --- a different word for each profile, every day, with no repeats for as long as the list lasts ------------------
words_today = [wg.pick_word(TODAY, pid, "hard") for pid in range(1, 200)]
assert len(set(words_today)) == len(words_today)
emma_words = [wg.pick_word(TODAY + timedelta(days=d), emma, "hard") for d in range(len(wg._answers("hard")))]
assert len(set(emma_words)) == len(emma_words)

# --- off on a new install, for the game and for every profile ----------------------------------------------------
s = c.get("/api/settings/word-game").get_json()
assert s["enabled"] is False and all(not p["enabled"] and p["difficulty"] == "hard" for p in s["profiles"]), s
assert (s["stars_quick"], s["stars_pass"], s["win_within"]) == (3, 1, 3), s
assert c.get("/api/word-game/players").get_json() == {"enabled": False, "day": "2026-12-18", "players": []}
assert c.post("/api/word-game/play", json={"profile_id": emma}).status_code == 403

r = c.patch("/api/settings/word-game", json={"enabled": True})
assert r.status_code == 200 and r.get_json()["enabled"] is True
# On, but no one has it yet
assert c.get("/api/word-game/players").get_json()["players"] == []
r = c.post("/api/word-game/play", json={"profile_id": emma})
assert r.status_code == 403 and "Emma" in r.get_json()["error"], r.get_json()

r = c.patch(
    "/api/settings/word-game",
    json={"profiles": [{"profile_id": emma, "enabled": True},
                       {"profile_id": jack, "enabled": True, "difficulty": "medium"},
                       {"profile_id": mia, "enabled": True, "difficulty": "easy"}]},
)
assert r.status_code == 200, r.get_json()
flags = {p["profile_id"]: p for p in r.get_json()["profiles"]}
assert flags[jack] == {"profile_id": jack, "enabled": True, "difficulty": "medium"}
assert flags[emma]["difficulty"] == "hard" and flags[zoe]["enabled"] is False
for bad in ({"enabled": "yes"}, {"profiles": {"1": True}}, {"profiles": [{"enabled": True}]},
            {"profiles": [{"profile_id": emma, "difficulty": "expert"}]}, {"stars_quick": -1}, {"stars_pass": 21},
            {"stars_quick": True}, {"stars_pass": "2"}):
    assert c.patch("/api/settings/word-game", json=bad).status_code == 400, bad
assert c.patch("/api/settings/word-game", json={"profiles": [{"profile_id": 999, "enabled": True}]}).status_code == 404

players = c.get("/api/word-game/players").get_json()["players"]
assert players == [
    {"profile_id": emma, "difficulty": "hard", "status": None},
    {"profile_id": jack, "difficulty": "medium", "status": None},
    {"profile_id": mia, "difficulty": "easy", "status": None},
], players

# --- playing: the word stays on the server until the game is over ------------------------------------------------
r = c.post("/api/word-game/play", json={"profile_id": emma})
assert r.status_code == 200, r.get_json()
game = r.get_json()
assert game["length"] == 5 and game["rows"] == [] and game["status"] == "playing" and game["answer"] is None, game
emma_word = wg.pick_word(TODAY, emma, "hard")
assert emma_word not in json.dumps(game)
assert c.post("/api/word-game/play", json={"profile_id": emma}).get_json()["rows"] == []  # picked back up, not new

# Not a word, or the wrong length: refused, and no try used
assert guess(emma, "zzzzz").get_json()["error"] == "Not in the word list"
assert guess(emma, "cat").status_code == 400
assert guess(jack, emma_word).status_code == 409  # Jack hasn't started
assert len(c.post("/api/word-game/play", json={"profile_id": emma}).get_json()["rows"]) == 0

# Solved on the third guess: stars, and the word shown
first, second = wrong_words(emma_word, 2)
assert guess(emma, first).get_json()["rows"][0] == {"guess": first, "states": wg.score_guess(first, emma_word)}
guess(emma, second)
game = guess(emma, emma_word).get_json()
assert game["status"] == "won" and game["stars"] == 3 and game["answer"] == emma_word and game["streak"] == 1, game
assert stars(emma) == 3
# Over for today: no more guesses, and opening it again shows how it went
assert guess(emma, emma_word).status_code == 409
again = c.post("/api/word-game/play", json={"profile_id": emma}).get_json()
assert again["status"] == "won" and len(again["rows"]) == 3 and again["answer"] == emma_word
assert stars(emma) == 3

# --- medium: four-letter words; solved in four guesses gives the "pass" stars -------------------------------------
game = c.post("/api/word-game/play", json={"profile_id": jack}).get_json()
assert game["difficulty"] == "medium" and game["length"] == 4, game
jack_word = wg.pick_word(TODAY, jack, "medium")
for w in wrong_words(jack_word, 3):
    guess(jack, w)
game = guess(jack, jack_word).get_json()
assert game["status"] == "won" and game["stars"] == 1 and game["streak"] == 1, game
assert stars(jack) == 1

# --- the stars are whatever Settings says when the game is won -----------------------------------------------------
r = c.patch(
    "/api/settings/word-game",
    json={"stars_quick": 5, "stars_pass": 0, "profiles": [{"profile_id": zoe, "enabled": True}]},
)
assert r.status_code == 200 and (r.get_json()["stars_quick"], r.get_json()["stars_pass"]) == (5, 0), r.get_json()
game = c.post("/api/word-game/play", json={"profile_id": zoe}).get_json()
assert (game["stars_quick"], game["stars_pass"]) == (5, 0), game
game = guess(zoe, wg.pick_word(TODAY, zoe, "hard")).get_json()
assert game["stars"] == 5 and stars(zoe) == 5, game
assert stars(emma) == 3  # what was given before stays as it was

# --- easy: three-letter words; six misses: lost, with the word shown, and no stars ---------------------------------
game = c.post("/api/word-game/play", json={"profile_id": mia}).get_json()
assert game["difficulty"] == "easy" and game["length"] == 3, game
mia_word = wg.pick_word(TODAY, mia, "easy")
for w in wrong_words(mia_word, 6):
    game = guess(mia, w).get_json()
assert game["status"] == "lost" and game["answer"] == mia_word and game["stars"] == 0 and game["streak"] == 0, game

statuses = {p["profile_id"]: p["status"] for p in c.get("/api/word-game/players").get_json()["players"]}
assert statuses == {emma: "won", jack: "won", mia: "lost", zoe: "won"}, statuses

# --- a new difficulty starts with tomorrow's game: today's keeps the one it was started at -------------------------
c.patch("/api/settings/word-game", json={"profiles": [{"profile_id": jack, "difficulty": "easy"}]})
assert c.post("/api/word-game/play", json={"profile_id": jack}).get_json()["difficulty"] == "medium"

# --- the streak: days won in a row, from yesterday while today is still to play ----------------------------------
db = get_db()
for days_ago, status in ((1, "won"), (2, "won"), (3, "lost"), (4, "won")):
    db.execute(
        "INSERT INTO word_games (day, profile_id, answer, status) VALUES (?, ?, 'xxxxx', ?)",
        ((TODAY - timedelta(days=days_ago)).isoformat(), emma, status),
    )
db.commit()
db.close()
assert c.post("/api/word-game/play", json={"profile_id": emma}).get_json()["streak"] == 3  # today + 2 before
wg.calendar_today = lambda: TODAY + timedelta(days=1)  # tomorrow, not played yet
game = c.post("/api/word-game/play", json={"profile_id": emma}).get_json()
assert game["streak"] == 3 and game["status"] == "playing" and game["rows"] == [], game
assert wg.pick_word(TODAY + timedelta(days=1), emma, "hard") != emma_word

# --- turned off: nobody can play, mid-game or not ----------------------------------------------------------------
c.patch("/api/settings/word-game", json={"profiles": [{"profile_id": emma, "enabled": False}]})
assert guess(emma, "about").status_code == 403
assert emma not in [p["profile_id"] for p in c.get("/api/word-game/players").get_json()["players"]]
c.patch("/api/settings/word-game", json={"enabled": False})
assert c.post("/api/word-game/play", json={"profile_id": mia}).status_code == 403

# --- a deleted profile's games go with it ------------------------------------------------------------------------
db = get_db()
db.execute("DELETE FROM profiles WHERE id=?", (mia,))
db.commit()
assert db.execute("SELECT COUNT(*) AS n FROM word_games WHERE profile_id=?", (mia,)).fetchone()["n"] == 0
db.close()

print("ALL PASSED")
